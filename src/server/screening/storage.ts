import "server-only";

import { Redis } from "@upstash/redis";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { kisConfig } from "@/server/kis/config";
import { getSupabaseAdmin } from "@/lib/supabase/client";

/**
 * 오버나이트 스크리닝 결과 일별 영속 저장소.
 *
 * Supabase 우선, Redis(Upstash) 보조, 미구성 시 in-memory Map → tmpdir 파일로 단계적 폴백한다.
 * (기존 3단 구조에 Supabase 최우선 영구 저장 추가)
 */

export type ScreeningClassification = "normal" | "aggressive" | "exclude" | "excludedNotice";

export interface ScreeningResultItem {
  symbol: string;
  name: string;
  classification: ScreeningClassification;
  entryClose: number;
  reasons: string[];
  // 스크리닝 시점 전일대비 등락률(%). 10/22 이전 저장분과 분석 보류 항목은 없다
  changeRate?: number | null;
  // 스크리닝 시점 계산 지표 (분석용 숫자 컬럼). 미측정 항목은 null/undefined.
  tailRatio?: number | null;
  volumeRatio?: number | null;
  turnoverRate?: number | null;
  freshnessCount?: number | null;
  // 퀀트 진입 조건 지표
  // 진입 조건 근거는 비공개 문서 참조. 현행 조건은 quant-signal.ts
  rsi14?: number | null;
  quantSignal?: boolean | null;
  // 진입 유형 태그(2026-11-23, 35, 마이그레이션 020). 판정에 쓰지 않는다. 그 전 저장분은 null
  entryPattern?: string | null;
  patternDetail?: unknown | null;
  // 백테스트 확정값 (다음 거래일 시가/종가 및 수익률). 한 번 채워지면 불변.
  nextOpen?: number | null;
  nextClose?: number | null;
  openReturn?: number | null;
  closeReturn?: number | null;
  trend?: string | null;
}

/** 백테스트가 확정한 다음 거래일 성과 필드 (한 번 채워지면 덮어쓰지 않음). */
export interface ScreeningBacktestFields {
  nextOpen: number;
  nextClose: number;
  openReturn: number;
  closeReturn: number;
  trend: string;
}

export interface ScreeningResultRecord {
  date: string; // YYYYMMDD (KST)
  reduceWeight: boolean;
  kosdaqValue: number;
  items: ScreeningResultItem[];
}

declare global {
  var __screening_result_cache__: Map<string, string> | undefined;
}
const memoryCache =
  globalThis.__screening_result_cache__ ?? (globalThis.__screening_result_cache__ = new Map());

let redisInstance: Redis | null = null;
function getRedis(): Redis | null {
  if (!kisConfig.upstashUrl || !kisConfig.upstashToken) return null;
  if (!redisInstance) {
    redisInstance = new Redis({ url: kisConfig.upstashUrl, token: kisConfig.upstashToken });
  }
  return redisInstance;
}

function screeningKey(date: string): string {
  return `screening:result:${date}`;
}

function fallbackFilePath(date: string): string {
  return path.join(os.tmpdir(), `stockker_screening_result_${date}.json`);
}

// 소급 검증 용도이므로 넉넉히 보존 (약 400일)
const RESULT_TTL_SECONDS = 400 * 24 * 60 * 60;

// supabaseSaved: 이 함수는 Supabase 실패를 삼키고 보조 저장소로 넘어가므로, 호출자가 DB 저장 성공을 알 길은 이 값뿐이다
export async function saveScreeningResult(record: ScreeningResultRecord): Promise<{ supabaseSaved: boolean }> {
  const key = screeningKey(record.date);
  const payload = JSON.stringify(record);
  let supabaseSaved = false;

  // 1. Supabase 영구 저장 시도
  try {
    const supabase = getSupabaseAdmin();
    if (supabase) {
      // 마스터 레코드 Upsert
      const { error: recordErr } = await supabase
        .from("overnight_screening_records")
        .upsert({
          date: record.date,
          reduce_weight: record.reduceWeight,
          kosdaq_value: record.kosdaqValue,
        });

      if (recordErr) throw recordErr;

      // 상세 종목 리스트 Upsert (기존 일자 항목이 존재할 수 있으므로 먼저 삭제 후 재삽입)
      if (record.items.length > 0) {
        await supabase
          .from("overnight_screening_items")
          .delete()
          .eq("date", record.date);

        // [고아 궤적 데이터 정리]
        // 스크리닝 재실행 시, 이전엔 포함됐지만 이번엔 탈락한 종목의 궤적이 
        // stock_trajectory에 영원히 남는 이슈 방지
        const validSymbols = new Set(record.items.map((i) => i.symbol));
        const { data: existingTraj } = await supabase
          .from("stock_trajectory")
          .select("symbol")
          .eq("discovery_date", record.date);
        
        if (existingTraj) {
          const orphanSymbols = [...new Set(existingTraj.map((r: any) => r.symbol))]
            .filter(s => !validSymbols.has(s));
            
          if (orphanSymbols.length > 0) {
            await supabase
              .from("stock_trajectory")
              .delete()
              .eq("discovery_date", record.date)
              .in("symbol", orphanSymbols);
          }
        }

        const itemsToInsert = record.items.map((item) => ({
          date: record.date,
          symbol: item.symbol,
          name: item.name,
          classification: item.classification,
          entry_close: item.entryClose,
          reasons: item.reasons,
          change_rate: item.changeRate ?? null,
          tail_ratio: item.tailRatio ?? null,
          volume_ratio: item.volumeRatio ?? null,
          turnover_rate: item.turnoverRate ?? null,
          freshness_count: item.freshnessCount ?? null,
          rsi14: item.rsi14 ?? null,
          quant_signal: item.quantSignal ?? false,
          next_open: item.nextOpen ?? null,
          next_close: item.nextClose ?? null,
          open_return: item.openReturn ?? null,
          close_return: item.closeReturn ?? null,
          trend: item.trend ?? null,
          entry_pattern: item.entryPattern ?? null,
          pattern_detail: item.patternDetail ?? null,
        }));

        let { error: itemsErr } = await supabase
          .from("overnight_screening_items")
          .insert(itemsToInsert);

        // 마이그레이션 020 적용 전이면 새 컬럼이 없다. 위에서 그날 행을 이미 지웠으므로
        // 실패로 끝내면 그날 저장분이 사라진다 → 새 컬럼만 빼고 다시 넣는다.
        if (itemsErr && isMissingPatternColumnError(itemsErr)) {
          console.warn("[Screening Storage] entry_pattern/pattern_detail 컬럼 없음(020 미적용) — 두 컬럼 없이 다시 저장");
          const withoutPattern = itemsToInsert.map((row) => {
            const copy: Partial<typeof row> = { ...row };
            delete copy.entry_pattern;
            delete copy.pattern_detail;
            return copy;
          });
          ({ error: itemsErr } = await supabase.from("overnight_screening_items").insert(withoutPattern));
        }

        if (itemsErr) throw itemsErr;
      }
      supabaseSaved = true;
      console.log(`[Screening Storage] Successfully saved screening for date ${record.date} to Supabase`);
    }
  } catch (e) {
    console.error("[Screening Storage] Supabase save failed, falling back to cache/file:", (e as Error)?.message || e);
  }

  // 2. Redis 백업 저장 시도
  try {
    const redis = getRedis();
    if (redis) {
      await redis.set(key, payload, { ex: RESULT_TTL_SECONDS });
      return { supabaseSaved };
    }
  } catch (e) {
    console.error("[Screening Storage] Redis save failed, falling back:", (e as Error)?.message || e);
  }

  // 3. In-memory & 로컬 임시 파일 저장 시도 (최종 폴백)
  memoryCache.set(key, payload);
  try {
    const fp = fallbackFilePath(record.date);
    fs.writeFileSync(fp, payload, { encoding: "utf-8", mode: 0o600 });
    fs.chmodSync(fp, 0o600);
  } catch {
    // ignore
  }
  return { supabaseSaved };
}

/** 그날 Supabase에 이미 저장된 스크리닝 항목 수와 저장 시각. 없으면 null. */
export interface ScreeningSavedInfo {
  itemCount: number;
  savedAt: string;
}

/**
 * 첫 저장 보호(2026-11-05)의 판정 입력. 조회 실패는 삼키지 않고 던진다 — 호출자가 "저장 없음"으로
 * 착각해 덮어쓰면 안 되기 때문이다. Supabase 미구성이면 보호할 대상이 없어 null이다.
 */
export async function getScreeningSavedInfo(date: string): Promise<ScreeningSavedInfo | null> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return null;
  const { data, error, count } = await supabase
    .from("overnight_screening_items")
    .select("created_at", { count: "exact" })
    .eq("date", date)
    .order("created_at", { ascending: false })
    .limit(1);
  if (error) throw error;
  if (!count || !data?.[0]) return null;
  return { itemCount: count, savedAt: data[0].created_at };
}

/**
 * force 덮어쓰기 직전 기록(2026-11-05). saveScreeningResult가 지울 그날 항목과, 영향받는 궤적 그룹 전체를
 * 남긴다. dev 서버 콘솔은 파일로 남지 않아 ~/stockker-logs 에 파일로도 쓴다. 읽기에 실패하면 던져서
 * 기록 없는 덮어쓰기를 막는다. 파일 쓰기 실패는 콘솔 기록이 남으므로 막지 않는다(Vercel 등 쓰기 불가 환경).
 */
export async function logForceOverwrite(date: string, nextSymbols: string[]): Promise<void> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return;
  const [items, trajectory] = await Promise.all([
    supabase.from("overnight_screening_items").select("*").eq("date", date),
    supabase.from("stock_trajectory").select("*").eq("discovery_date", date),
  ]);
  if (items.error) throw items.error;
  if (trajectory.error) throw trajectory.error;

  const next = new Set(nextSymbols);
  const symbols = [...new Set((trajectory.data || []).map((r: { symbol: string }) => r.symbol))];
  const summary = {
    date,
    items: (items.data || []).map((r: { symbol: string; classification: string; created_at: string }) => ({
      symbol: r.symbol,
      classification: r.classification,
      createdAt: r.created_at,
    })),
    trajectoryGroups: symbols,
    trajectoryGroupsToDelete: symbols.filter((symbol) => !next.has(symbol)),
  };
  console.log(`[Screening Storage] FORCE OVERWRITE ${JSON.stringify(summary)}`);

  try {
    const dir = path.join(os.homedir(), "stockker-logs");
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[-:.]/g, "").slice(0, 15);
    fs.writeFileSync(
      path.join(dir, `force-overwrite-${date}-${stamp}.json`),
      JSON.stringify({ ...summary, itemRows: items.data, trajectoryRows: trajectory.data }, null, 2)
    );
  } catch (e) {
    console.error("[Screening Storage] Force overwrite log file failed:", (e as Error)?.message || e);
  }
}

export async function deleteScreeningResult(date: string): Promise<void> {
  const key = screeningKey(date);

  // 1. Supabase 삭제 시도
  try {
    const supabase = getSupabaseAdmin();
    if (supabase) {
      await supabase
        .from("overnight_screening_records")
        .delete()
        .eq("date", date);
    }
  } catch (e) {
    console.error("[Screening Storage] Supabase del failed:", (e as Error)?.message || e);
  }

  // 2. Redis 삭제 시도
  try {
    const redis = getRedis();
    if (redis) await redis.del(key);
  } catch (e) {
    console.error("[Screening Storage] Redis del failed:", (e as Error)?.message || e);
  }

  // 3. In-memory & 로컬 임시 파일 삭제 시도
  memoryCache.delete(key);
  try {
    const fp = fallbackFilePath(date);
    if (fs.existsSync(fp)) fs.unlinkSync(fp);
  } catch { /* ignore */ }
}

/** 마이그레이션 020(entry_pattern·pattern_detail) 적용 전 Supabase 가 내는 "컬럼 없음" 오류인지. */
export function isMissingPatternColumnError(err: unknown): boolean {
  const e = err as { code?: string; message?: string } | null;
  if (!e) return false;
  const msg = String(e.message || "");
  const mentions = msg.includes("entry_pattern") || msg.includes("pattern_detail");
  return mentions && (e.code === "PGRST204" || e.code === "42703" || /column|schema cache/i.test(msg));
}

function screeningRecordSelect(withPattern: boolean): string {
  return `
          date,
          reduce_weight,
          kosdaq_value,
          items:overnight_screening_items(
            symbol,
            name,
            classification,
            entry_close,
            reasons,
            change_rate,
            tail_ratio,
            volume_ratio,
            turnover_rate,
            freshness_count,
            rsi14,
            quant_signal,
            next_open,
            next_close,
            open_return,
            close_return,
            trend${withPattern ? ",\n            entry_pattern,\n            pattern_detail" : ""}
          )
        `;
}

export async function getScreeningResult(date: string): Promise<ScreeningResultRecord | null> {
  const key = screeningKey(date);

  // 1. Supabase 조회 시도
  try {
    const supabase = getSupabaseAdmin();
    if (supabase) {
      const fetchRecord = (withPattern: boolean) =>
        supabase.from("overnight_screening_records").select(screeningRecordSelect(withPattern)).eq("date", date).maybeSingle();
      let { data: recordRaw, error: recordErr } = await fetchRecord(true);
      // 020 적용 전이면 새 컬럼 없이 다시 읽는다
      if (recordErr && isMissingPatternColumnError(recordErr)) {
        ({ data: recordRaw, error: recordErr } = await fetchRecord(false));
      }
      if (recordErr) throw recordErr;

      // select 문자열을 함수로 만들면 supabase-js 가 행 타입을 추론하지 못한다
      const recordData = recordRaw as any;
      if (recordData) {
        const toNum = (v: any): number | null => (v === null || v === undefined ? null : Number(v));
        const items = ((recordData.items || []) as any[]).map((i) => ({
          symbol: i.symbol,
          name: i.name,
          classification: i.classification as ScreeningClassification,
          entryClose: Number(i.entry_close || 0),
          reasons: i.reasons || [],
          changeRate: toNum(i.change_rate),
          tailRatio: toNum(i.tail_ratio),
          volumeRatio: toNum(i.volume_ratio),
          turnoverRate: toNum(i.turnover_rate),
          freshnessCount: toNum(i.freshness_count),
          rsi14: toNum(i.rsi14),
          quantSignal: i.quant_signal === true,
          nextOpen: toNum(i.next_open),
          nextClose: toNum(i.next_close),
          openReturn: toNum(i.open_return),
          closeReturn: toNum(i.close_return),
          trend: i.trend ?? null,
          entryPattern: i.entry_pattern ?? null,
          patternDetail: i.pattern_detail ?? null,
        }));

        return {
          date: recordData.date,
          reduceWeight: recordData.reduce_weight,
          kosdaqValue: Number(recordData.kosdaq_value || 0),
          items,
        };
      }
    }
  } catch (e) {
    console.error("[Screening Storage] Supabase get failed, falling back to cache/file:", (e as Error)?.message || e);
  }

  // 2. Redis 조회 시도
  try {
    const redis = getRedis();
    if (redis) {
      const raw = await redis.get<string>(key);
      if (raw) return typeof raw === "string" ? JSON.parse(raw) : (raw as unknown as ScreeningResultRecord);
    }
  } catch (e) {
    console.error("[Screening Storage] Redis get failed, falling back:", (e as Error)?.message || e);
  }

  // 3. In-memory & 로컬 임시 파일 조회 시도 (최종 폴백)
  const cached = memoryCache.get(key);
  if (cached) return JSON.parse(cached);

  try {
    const fp = fallbackFilePath(date);
    if (fs.existsSync(fp)) {
      return JSON.parse(fs.readFileSync(fp, "utf-8"));
    }
  } catch {
    // ignore
  }

  return null;
}

// Supabase 미구성일 때 거슬러 볼 달력 일수. 연휴를 넘길 만큼 잡는다
const LATEST_FALLBACK_DAYS = 14;

/**
 * onOrBefore(YYYYMMDD) 이전 가장 최근 저장일의 결과. 저장이 없으면 null(2026-11-05).
 * 조회 실패는 삼키지 않고 던진다 — 호출자가 "저장 없음"으로 보여 주면 안 되기 때문이다.
 */
export async function getLatestScreeningResult(onOrBefore: string): Promise<ScreeningResultRecord | null> {
  const supabase = getSupabaseAdmin();
  if (supabase) {
    const { data, error } = await supabase
      .from("overnight_screening_records")
      .select("date")
      .lte("date", onOrBefore)
      .order("date", { ascending: false })
      .limit(1);
    if (error) throw error;
    const latestDate = data?.[0]?.date;
    if (!latestDate) return null;
    const record = await getScreeningResult(latestDate);
    if (!record) throw new Error(`screening record unreadable: ${latestDate}`);
    return record;
  }

  const day = new Date(Date.UTC(Number(onOrBefore.slice(0, 4)), Number(onOrBefore.slice(4, 6)) - 1, Number(onOrBefore.slice(6, 8))));
  for (let i = 0; i < LATEST_FALLBACK_DAYS; i++) {
    const record = await getScreeningResult(day.toISOString().slice(0, 10).replace(/-/g, ""));
    if (record) return record;
    day.setUTCDate(day.getUTCDate() - 1);
  }
  return null;
}

/**
 * 시드/추가 입력을 기존 날짜 레코드에 병합한다 (symbol 기준 dedup, 최신 입력 우선).
 * meta(reduceWeight/kosdaqValue)는 제공된 값이 있으면 갱신하고, 없으면 기존 값을 유지한다.
 */
export async function upsertScreeningItems(
  date: string,
  meta: { reduceWeight?: boolean; kosdaqValue?: number },
  items: ScreeningResultItem[]
): Promise<ScreeningResultRecord> {
  const existing = await getScreeningResult(date);
  const merged: ScreeningResultRecord = {
    date,
    reduceWeight: meta.reduceWeight ?? existing?.reduceWeight ?? false,
    kosdaqValue: meta.kosdaqValue ?? existing?.kosdaqValue ?? 0,
    items: [...(existing?.items || [])],
  };

  for (const item of items) {
    const idx = merged.items.findIndex((i) => i.symbol === item.symbol);
    if (idx >= 0) merged.items[idx] = item;
    else merged.items.push(item);
  }

  await saveScreeningResult(merged);
  return merged;
}

/**
 * 백테스트가 산출한 다음 거래일 확정값(시가/종가/수익률/추세)을 해당 (date, symbol)
 * 종목 행에 채운다. Supabase 전용(분석 쿼리는 Supabase SQL로 수행) — 폴백 저장소는 갱신하지 않는다.
 *
 * "확정값은 한 번 채워지면 덮어쓰지 않는다" 정책: next_close가 아직 비어있는(NULL) 행만
 * 갱신 대상으로 삼는다. 이미 확정값이 있으면 no-op이 되어 재조회 시 기존값이 그대로 유지된다.
 */
export async function updateScreeningItemBacktest(
  date: string,
  symbol: string,
  fields: ScreeningBacktestFields
): Promise<void> {
  try {
    const supabase = getSupabaseAdmin();
    if (!supabase) return;
    const { error } = await supabase
      .from("overnight_screening_items")
      .update({
        next_open: fields.nextOpen,
        next_close: fields.nextClose,
        open_return: fields.openReturn,
        close_return: fields.closeReturn,
        trend: fields.trend,
      })
      .eq("date", date)
      .eq("symbol", symbol)
      .is("next_close", null); // 미확정 행만 갱신 → 기존 확정값 보존
    if (error) throw error;
  } catch (e) {
    // 확정값 저장 실패는 백테스트 응답을 막지 않는다 (다음 조회 시 재계산되어 다시 시도됨)
    console.error("[Screening Storage] Backtest field update failed:", (e as Error)?.message || e);
  }
}

// KST YYYYMMDD 포맷 (rest-client.ts의 동명 헬퍼와 동일 로직)
export function formatKSTDateCompact(d: Date): string {
  const kst = new Date(d.getTime() + 9 * 60 * 60 * 1000);
  return kst.toISOString().split("T")[0].replace(/-/g, "");
}
