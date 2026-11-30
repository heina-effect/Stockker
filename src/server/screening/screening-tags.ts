import "server-only";

import corpMaster from "@/data/dart/corp-master.json";
import { getSupabaseAdmin } from "@/lib/supabase/client";
import { DART_TYPE_NAMES, type DisclosureItem, type DisclosureTag } from "@/lib/screening/disclosure-tag";
import { recaptureGap, type RecaptureInfo } from "@/lib/screening/recapture";

/**
 * 저장 실행 뒤 태그(2026-11-30, 43) — 촉매(DART 공시)와 재포착 간격을 그날 items 행에 적는다. 표시·관찰용, 판정 미사용.
 * 15:41 저장 실행이 성공한 뒤 같은 요청 안에서 눌림 감시 다음에 순서대로 돈다. 여기서 난 실패는 저장 결과에 영향이 없다(로그만).
 * 021 마이그레이션 전에는 컬럼이 없어 첫 쓰기에서 멈추고 저장하지 않는다.
 */

const DART_LIST_URL = "https://opendart.fss.or.kr/api/list.json";
// 목록 응답에 대분류가 없어 대분류 필터로 다시 묻는다. 자주 나오는 순서로 물어 모두 분류되면 멈춘다.
const TYPE_PROBE_ORDER = ["I", "B", "D", "E", "C", "A", "F", "J", "H", "G"];

type Fetch = typeof fetch;

async function dartList(params: Record<string, string>, fetchImpl: Fetch): Promise<any[]> {
  const key = process.env.DART_API_KEY;
  if (!key) throw new Error("DART_API_KEY 없음");
  const qs = new URLSearchParams({ crtfc_key: key, page_count: "100", ...params });
  const res = await fetchImpl(`${DART_LIST_URL}?${qs}`, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`DART HTTP ${res.status}`);
  const j = await res.json();
  if (j.status === "013") return []; // 조회된 데이터 없음
  if (j.status !== "000") throw new Error(`DART ${j.status} ${j.message ?? ""}`);
  // shortcut: 한 쪽(100건)만 읽는다. 이틀에 한 회사 100건을 넘으면 잘린다 — 그런 날이 생기면 페이지를 넘긴다
  return Array.isArray(j.list) ? j.list : [];
}

export async function fetchDisclosureTag(
  symbol: string,
  today: string,
  prev: string,
  fetchImpl: Fetch = fetch
): Promise<DisclosureTag> {
  const base = { checkedAt: new Date().toISOString(), today, prev };
  const corpCode = (corpMaster as Record<string, { corp_code?: string }>)[symbol]?.corp_code;
  if (!corpCode) return { ...base, status: "no_corp_code", items: [] };
  try {
    const range = { corp_code: corpCode, bgn_de: prev, end_de: today };
    const list = await dartList(range, fetchImpl);
    const typeOf = new Map<string, string>();
    for (const ty of TYPE_PROBE_ORDER) {
      if (typeOf.size >= list.length) break;
      for (const r of await dartList({ ...range, pblntf_ty: ty }, fetchImpl)) typeOf.set(r.rcept_no, ty);
    }
    const items: DisclosureItem[] = list.map((r) => {
      const type = typeOf.get(r.rcept_no) ?? null;
      return { date: String(r.rcept_dt), type, typeName: type ? DART_TYPE_NAMES[type] : null, report: String(r.report_nm).trim() };
    });
    return { ...base, status: "ok", items };
  } catch (e) {
    console.warn(`[Screening Tags] DART 조회 실패 ${symbol}:`, (e as Error)?.message || e);
    return { ...base, status: "error", items: [] };
  }
}

/** 그날 items 행 전부(정석·공격형·제외)에 태그를 적는다. 반환한 tags 는 응답에도 싣는다. */
export async function tagSavedItems(
  date: string,
  symbols: string[],
  recapture: Record<string, RecaptureInfo>,
  fetchImpl: Fetch = fetch
): Promise<{ tags: Record<string, DisclosureTag>; stored: number; line: string }> {
  const tags: Record<string, DisclosureTag> = {};
  const supabase = getSupabaseAdmin();
  if (!supabase) return { tags, stored: 0, line: "skipped: supabase_not_configured" };

  const { data: prevRow, error: calErr } = await supabase
    .from("trading_calendar")
    .select("trade_date")
    .lt("trade_date", date)
    .order("trade_date", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (calErr || !prevRow) return { tags, stored: 0, line: "skipped: no_prev_trading_day" };
  const prev = (prevRow as { trade_date: string }).trade_date;

  for (const s of symbols) tags[s] = await fetchDisclosureTag(s, date, prev, fetchImpl);

  let stored = 0;
  let storeError = "";
  for (const s of symbols) {
    const info = recapture[s];
    const { error } = await supabase
      .from("overnight_screening_items")
      .update({ disclosures: tags[s], recapture_gap: info ? recaptureGap(info) : null })
      .eq("date", date)
      .eq("symbol", s);
    if (error) {
      storeError = error.message; // 021 미적용이면 컬럼이 없다 — 첫 실패에서 멈춘다
      break;
    }
    stored++;
  }

  const n = Object.values(tags);
  const withAny = n.filter((t) => t.status === "ok" && t.items.length > 0).length;
  const line =
    `대상 ${symbols.length} 공시 있음 ${withAny} 없음 ${n.filter((t) => t.status === "ok" && t.items.length === 0).length} ` +
    `고유번호 없음 ${n.filter((t) => t.status === "no_corp_code").length} 실패 ${n.filter((t) => t.status === "error").length} / ` +
    (storeError ? `저장 안 함(${storeError})` : `저장 ${stored}`);
  return { tags, stored, line };
}

/** 화면 열람 경로용. 021 전이거나 읽기에 실패하면 빈 맵 — 공시 줄을 그리지 않는다. */
export async function readDisclosureTags(date: string, symbols: string[]): Promise<Record<string, DisclosureTag>> {
  const out: Record<string, DisclosureTag> = {};
  try {
    const supabase = getSupabaseAdmin();
    if (!supabase || symbols.length === 0) return out;
    const { data, error } = await supabase
      .from("overnight_screening_items")
      .select("symbol,disclosures")
      .eq("date", date)
      .in("symbol", symbols);
    if (error) return out;
    for (const r of (data || []) as { symbol: string; disclosures: DisclosureTag | null }[]) {
      if (r.disclosures) out[r.symbol] = r.disclosures;
    }
  } catch {
    // 표시 전용 — 화면을 막지 않는다
  }
  return out;
}

/** 35-A 관찰 카운터 한 줄(2026-11-30, 43). 35-A 첫날(11-24)부터 저장된 정석·공격형 행을 센다. */
export const OBSERVATION_35A_START = "20261124";
export const OBSERVATION_35A_TARGET = 30;

export function observationLine(rows: { date: string; name: string; classification: string }[], today: string): string {
  const normal = rows.filter((r) => r.classification === "normal").length;
  const aggressive = rows.filter((r) => r.classification === "aggressive").length;
  const todays = rows
    .filter((r) => r.date === today)
    .map((r) => `${r.name}(${r.classification === "normal" ? "정석" : "공격형"})`);
  return `[Observation] 35-A n=${normal + aggressive}/${OBSERVATION_35A_TARGET} (정석 ${normal}, 공격형 ${aggressive}) 오늘: ${todays.length ? todays.join(", ") : "없음"}`;
}

export async function logObservation(today: string): Promise<void> {
  try {
    const supabase = getSupabaseAdmin();
    if (!supabase) return;
    const { data, error } = await supabase
      .from("overnight_screening_items")
      .select("date,name,classification")
      .gte("date", OBSERVATION_35A_START)
      .lte("date", today)
      .in("classification", ["normal", "aggressive"]);
    if (error) throw error;
    console.log(observationLine((data || []) as { date: string; name: string; classification: string }[], today));
  } catch (e) {
    console.warn("[Observation] 집계 실패:", (e as Error)?.message || e);
  }
}
