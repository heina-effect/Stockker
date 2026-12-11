import "server-only";

import { getSupabaseAdmin } from "@/lib/supabase/client";
import { getDomesticStockDailyAdjustedRecent } from "@/server/kis/rest-client";
import { formatKSTDateCompact } from "@/server/screening/storage";
import { isSaveRunInProgress } from "@/server/screening/save-run-state";
import { getTradingDaysBetween } from "@/server/screening/trading-calendar";
import { fetchAllRows } from "@/server/screening/paginate";
import { appendLedger, readLedger, type BoxBreakEventRow, type LedgerEntry } from "@/server/screening/box-break-ledger";
import { closesByDate, depthOf, EVENT_PRIORITY, firstBoxBreak, pickLatestEvent, priceBox, PULLBACK_CRITERIA, type BoxBreakResult, type BoxStatus, simulateWatch, stopLossNote, triggerPrices, watchGroup, watchTags, type Bar, type DailyClose, type WatchGroup, type WatchTag, type PullbackEvent, type Rally, type WatchSnapshot, type WatchState } from "@/lib/screening/pullback";

/**
 * 눌림 감시 하루 실행(2026-11-23, 36). 15:41 저장 실행이 성공으로 끝난 뒤 같은 요청 안에서 이어 돈다(2026-11-25, 41).
 * 수동 실행(POST /api/screening/pullback/run)도 있다 — 그날 궤적 행이 있고 저장 실행이 진행 중이 아닐 때만 돈다.
 *
 * 1. 최근 30거래일 overnight_screening_items 의 종목(분류 무관)
 * 2. 종목마다 어제까지 봉은 KIS 일봉(수정주가) 1회, 오늘 봉은 stock_trajectory 의 오늘 행(15:41 저장 실행이 쓴 OHLCV) → simulateWatch
 *    16:05 이후 KIS 일봉의 오늘 종가에는 시간외 체결이 섞인다(36 첫 실행에서 2분 사이 8,940 → 8,960). 그래서 오늘 봉만 궤적에서 읽는다.
 *    오늘 궤적 행이 없는 종목은 계산하지 않는다(KIS 로 채우지 않는다). 발굴일이 다른 행끼리 값이 다르면 그 종목은 건너뛴다.
 * 3. 저장: 마지막 봉의 스냅샷(pullback_watch, 같은 날이면 덮어씀), 그 스냅샷의 상승 구간(pullback_rallies),
 *    그날 생긴 사건(pullback_events, append-only, 이미 있으면 넣지 않음)
 *    과거 날짜의 사건은 넣지 않는다 — 첫 실행에서 지난 사건을 소급해 만들지 않기 위해서다.
 * 4. box_break(55)는 simulateWatch 밖에서 본다 — 박스가 KIS 일봉이 아니라 stock_trajectory 저장 종가로 정해지기 때문이다.
 *    어제 끝 상태의 상승 구간(어제까지 걸은 결과)으로 박스를 정하고, 오늘 종가가 어제까지 박스 상단을 처음 넘으면 남긴다.
 *    구간 거래일 중 종가가 빠지거나 불일치한 날이 있으면 판정을 보류한다(held) — append-only 라 틀린 돌파를 확정하지 않는다.
 *    box_break 는 다른 사건과 따로 넣는다 — 022(type CHECK 에 box_break 추가)가 적용되기 전에는 이 행만 거절되고 다른 사건은 남게 하려는 것이다.
 *    그 실패는 부분 실패로 ok=false 다(수동 실행 207, 저장 응답 한 줄 "partial").
 * 5. box_break 재처리(55 리뷰, 사용자 승인 2026-12-07). 3번 "과거 날짜 사건은 넣지 않는다"의 예외이며,
 *    그날 실패·보류했다는 기록(box-break-ledger)이 있는 것만 넣는다. DB 에 사건이 없다는 사실만으로는 넣지 않는다.
 *    - write_failed: 그날 거절된 행을 장부에 적힌 그대로 다시 넣는다. 상승 구간이 그 뒤 갱신·종료됐어도 된다.
 *    - held(그날 그 구간 판정 보류) / skipped(그날 조회 실패로 판정 전체 건너뜀): 지금 감시 중인 구간(어제 기준)의
 *      첫 돌파일이 그 보류일 이하(skipped 는 같은 날)일 때만 다시 계산해 넣는다. 감시가 갱신·종료된 구간은 다시 계산하지 않는다(미해결 범위).
 *    - 근거 없이 찾은 지난 돌파는 넣지 않고 unconfirmed 로 보고만 한다.
 *    BOX_BREAK_RECOVERY_FROM 이전 날짜는 어느 경우에도 넣지 않는다.
 */

export const PULLBACK_UNIVERSE_TRADING_DAYS = 30;
// box_break 를 처음 저장할 수 있게 된 날(55 배포 다음 거래일). 이보다 앞선 돌파는 재처리하지 않는다
export const BOX_BREAK_RECOVERY_FROM = "20261208";
const DAILY_WINDOW_CALENDAR_DAYS = 120; // 한 번 호출로 약 80봉 — ATR 21봉 + 걷기 45봉

export interface PullbackRunSummary {
  ok: boolean;
  dryRun: boolean;
  today: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  kisCalls: number;
  universe: number;
  analyzed: number;
  failed: { symbol: string; error: string }[];
  todayBarMissing: string[]; // 오늘 궤적 행 없음 — 계산하지 않음
  todayBarMismatch: { symbol: string; variants: TodayBar[] }[]; // 발굴일별 오늘 행의 시·고·저·종이 다름 — 건너뜀
  // 시·고·저·종은 같고 거래량만 다름 — 가장 늦게 기록된 행의 거래량으로 계산한다(38)
  todayBarVolumeDiff: { symbol: string; used: number; variants: TodayBar[] }[];
  watchByState: Record<WatchState, number>;
  todayEvents: Record<string, number>;
  written: { watch: number; rallies: number; events: number } | null;
  writeError: string | null;
  // box_break(55). error 가 있으면 부분 실패로 ok=false — 다른 저장은 그대로 성공했을 수 있다
  boxBreak: {
    error: string | null; // 종가 조회·기존 행 조회·저장·장부 읽기/쓰기 실패
    held: { symbol: string; reason: "missing_close" | "unavailable"; date: string | null }[]; // 판정 보류
    conflicts: { symbol: string; dates: string[] }[]; // 같은 날 발굴일별 종가가 달라 뺀 날짜
    // 지난 날짜로 실제 삽입된 box_break(dryRun 이면 넣을 후보). source = 근거 장부 항목 종류
    recovered: { symbol: string; date: string; source: LedgerEntry["kind"] }[];
    unconfirmed: { symbol: string; date: string }[]; // 지난 돌파인데 사건도 실패·보류 기록도 없어 넣지 않음
  };
  rows: {
    symbol: string;
    name: string;
    lastCaptureDate: string;
    snapshot: WatchSnapshot | null;
    rally: Rally | null;
    todayEvents: PullbackEvent[];
    recoveredEvents: (PullbackEvent & { source: LedgerEntry["kind"] })[]; // 다시 계산한 box_break 재처리분(held·skipped 근거)
    // 오늘 사건이 가리키는 상승 구간(고점을 갱신한 날의 사건은 갱신 전 구간을 가리킨다)
    eventRallies: Rally[];
  }[];
}

export class PullbackRunRefused extends Error {}

export type TodayBar = Omit<Bar, "date"> & { discoveryDate: string; createdAt: string };

/**
 * 종목별 오늘 궤적 행 → 하나의 오늘 봉.
 * 시·고·저·종이 하나라도 다르면 mismatch(건너뜀). 거래량만 다르면 가장 늦게 기록된 행의 거래량을 쓰고 volumeDiff 를 표시한다.
 * (그날 발굴 day0 행은 15:41 스냅샷, 나머지는 15:42 궤적 갱신이라 거래량이 조금 다를 수 있다 — 11/24 4종목)
 */
export function pickTodayBar(
  rows: TodayBar[]
): { bar: Omit<Bar, "date">; volumeDiff: boolean } | { mismatch: TodayBar[] } | null {
  if (rows.length === 0) return null;
  const priceKey = (r: TodayBar) => [r.open, r.high, r.low, r.close].join("/");
  if (new Set(rows.map(priceKey)).size > 1) return { mismatch: rows };
  const latest = rows.reduce((a, b) => (b.createdAt > a.createdAt ? b : a));
  const volumeDiff = new Set(rows.map((r) => r.volume)).size > 1;
  const { open, high, low, close, volume } = latest;
  return { bar: { open, high, low, close, volume }, volumeDiff };
}

/** KIS 일봉 → 어제까지 봉(오늘 봉은 버린다). */
function toBarsBefore(raw: any[], today: string): Bar[] {
  return raw
    .filter((b) => b?.stck_bsop_date && b.stck_bsop_date < today && Number(b.stck_clpr) > 0)
    .map((b) => ({
      date: String(b.stck_bsop_date),
      open: Number(b.stck_oprc || 0),
      high: Number(b.stck_hgpr || 0),
      low: Number(b.stck_lwpr || 0),
      close: Number(b.stck_clpr || 0),
      volume: Number(b.acml_vol || 0),
    }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** afterSave: 저장 실행이 스스로 이어 부를 때만 true — 진행 중 표시는 자기 자신이라 검사하지 않는다. */
export async function runPullbackWatch(
  // boxBreakRecoveryFrom: 테스트가 재처리 경계를 옮길 때만 쓴다(기본 BOX_BREAK_RECOVERY_FROM)
  opts: { dryRun?: boolean; now?: Date; afterSave?: boolean; boxBreakRecoveryFrom?: string } = {}
): Promise<PullbackRunSummary> {
  const now = opts.now ?? new Date();
  const dryRun = opts.dryRun === true;
  if (!opts.afterSave && isSaveRunInProgress()) {
    throw new PullbackRunRefused("저장 실행이 진행 중이다 — 끝난 뒤에 실행한다");
  }
  const supabase = getSupabaseAdmin();
  if (!supabase) throw new Error("supabase_not_configured");
  const today = formatKSTDateCompact(now);
  const t0 = Date.now();

  // 그날 궤적 행이 없으면(저장 전·휴장일·저장 실패) KIS 를 부르지 않고 거절한다
  const { data: todayRows, error: todayErr } = await supabase
    .from("stock_trajectory")
    .select("symbol")
    .eq("trade_date", today)
    .limit(1);
  if (todayErr) throw todayErr;
  if (!todayRows || todayRows.length === 0) {
    throw new PullbackRunRefused(`${today} 궤적 행이 없다 — 저장 실행 뒤에만 실행한다`);
  }

  // 1. 대상
  const { data: cal, error: calErr } = await supabase
    .from("trading_calendar")
    .select("trade_date")
    .lte("trade_date", today)
    .order("trade_date", { ascending: false })
    .limit(PULLBACK_UNIVERSE_TRADING_DAYS);
  if (calErr) throw calErr;
  const from = ((cal || []) as { trade_date: string }[]).at(-1)?.trade_date;
  if (!from) throw new Error("trading_calendar_empty");
  const calDates = ((cal || []) as { trade_date: string }[]).map((c) => c.trade_date).reverse(); // 오름차순
  const { data: items, error: itemErr } = await supabase
    .from("overnight_screening_items")
    .select("symbol,name,date")
    .gte("date", from)
    .lte("date", today)
    .order("date", { ascending: true });
  if (itemErr) throw itemErr;
  const universe = new Map<string, { name: string; lastCaptureDate: string }>();
  for (const it of (items || []) as { symbol: string; name: string; date: string }[]) {
    universe.set(it.symbol, { name: it.name, lastCaptureDate: it.date });
  }

  // 2. 오늘 봉 — stock_trajectory 의 오늘 행
  const symbols = [...universe.keys()];
  const trajBySymbol = new Map<string, TodayBar[]>();
  for (let i = 0; i < symbols.length; i += 200) {
    const { data: traj, error: trajErr } = await supabase
      .from("stock_trajectory")
      .select("symbol,discovery_date,open,high,low,close,volume,created_at")
      .eq("trade_date", today)
      .in("symbol", symbols.slice(i, i + 200));
    if (trajErr) throw trajErr;
    for (const t of (traj || []) as any[]) {
      const list = trajBySymbol.get(t.symbol) ?? [];
      list.push({
        discoveryDate: String(t.discovery_date),
        createdAt: String(t.created_at ?? ""),
        open: Number(t.open),
        high: Number(t.high),
        low: Number(t.low),
        close: Number(t.close),
        volume: Number(t.volume),
      });
      trajBySymbol.set(t.symbol, list);
    }
  }

  // 박스용 저장 종가 — 30거래일 창(고점은 만료 15봉 안이라 이 창에 든다). 발굴일별 행이 많아 페이지로 읽는다.
  // 조회가 실패하면 box_break 판정을 통째로 건너뛰고 부분 실패로 남긴다(빈 종가를 "누락"으로 오인하지 않게)
  const boxBreak: PullbackRunSummary["boxBreak"] = { error: null, held: [], conflicts: [], recovered: [], unconfirmed: [] };
  const recoveryFrom = opts.boxBreakRecoveryFrom ?? BOX_BREAK_RECOVERY_FROM;
  const closesBySymbol = new Map<string, DailyClose[]>();
  const existingBoxBreak = new Set<string>(); // symbol|rally_id
  const ledger = await readLedger();
  if (ledger.error) boxBreak.error = `ledger_read_failed ${ledger.error}`; // 근거를 못 읽으면 재처리하지 않는다
  const replayRows = new Map<string, BoxBreakEventRow>(); // symbol|rally_id → 장부의 거절된 행
  for (const e of ledger.entries) {
    if (e.kind === "write_failed" && e.row.date >= recoveryFrom && !replayRows.has(`${e.row.symbol}|${e.row.rally_id}`)) {
      replayRows.set(`${e.row.symbol}|${e.row.rally_id}`, e.row);
    }
  }
  let boxReady = true;
  try {
    for (let i = 0; i < symbols.length; i += 200) {
      const chunk = symbols.slice(i, i + 200);
      const rows = await fetchAllRows<{ symbol: string; trade_date: string; close: number }>((a, b) =>
        supabase
          .from("stock_trajectory")
          .select("symbol,trade_date,close")
          .in("symbol", chunk)
          .gte("trade_date", from)
          .lte("trade_date", today)
          .order("symbol", { ascending: true })
          .order("trade_date", { ascending: true })
          .order("discovery_date", { ascending: true })
          .range(a, b)
      );
      const bySym = new Map<string, typeof rows>();
      for (const r of rows) bySym.set(r.symbol, [...(bySym.get(r.symbol) ?? []), r]);
      for (const [sym, list] of bySym) {
        const { closes, conflicts } = closesByDate(list);
        closesBySymbol.set(sym, closes);
        if (conflicts.length) boxBreak.conflicts.push({ symbol: sym, dates: conflicts });
      }
    }
    // 기존 box_break — 장부의 거절된 행은 포착 창을 벗어난 종목일 수 있어 함께 본다
    const existSymbols = [...new Set([...symbols, ...[...replayRows.values()].map((r) => r.symbol)])];
    for (let i = 0; i < existSymbols.length; i += 200) {
      const { data: ex, error: exErr } = await supabase
        .from("pullback_events")
        .select("symbol,rally_id")
        .eq("type", "box_break")
        .in("symbol", existSymbols.slice(i, i + 200));
      if (exErr) throw exErr;
      for (const e of (ex || []) as { symbol: string; rally_id: string }[]) existingBoxBreak.add(`${e.symbol}|${e.rally_id}`);
    }
  } catch (e) {
    boxReady = false;
    boxBreak.error = `box_query_failed ${(e as { message?: string })?.message ?? String(e)}`.trim();
    console.error("[Pullback] box_break 판정 건너뜀 — 종가·기존 사건 조회 실패:", boxBreak.error);
  }
  // 그날 실패·보류 근거(장부). 장부를 못 읽었으면 비어 있다
  const evidence = (symbol: string, rallyId: string, breakDate: string): LedgerEntry["kind"] | null => {
    if (ledger.error) return null;
    for (const e of ledger.entries) {
      if (e.kind === "held" && e.symbol === symbol && e.rallyId === rallyId && e.runDate >= breakDate) return "held";
      if (e.kind === "skipped" && e.runDate === breakDate) return "skipped";
    }
    return null;
  };
  const newLedger: LedgerEntry[] = [];
  if (!boxReady) newLedger.push({ kind: "skipped", runDate: today });

  // 3. 종목별 계산
  let kisCalls = 0;
  const failed: PullbackRunSummary["failed"] = [];
  const todayBarMissing: string[] = [];
  const todayBarMismatch: PullbackRunSummary["todayBarMismatch"] = [];
  const todayBarVolumeDiff: PullbackRunSummary["todayBarVolumeDiff"] = [];
  const rows: PullbackRunSummary["rows"] = [];
  for (const [symbol, meta] of universe) {
    const picked = pickTodayBar(trajBySymbol.get(symbol) ?? []);
    if (!picked) {
      todayBarMissing.push(symbol);
      continue;
    }
    if ("mismatch" in picked) {
      todayBarMismatch.push({ symbol, variants: picked.mismatch });
      continue;
    }
    if (picked.volumeDiff) todayBarVolumeDiff.push({ symbol, used: picked.bar.volume, variants: trajBySymbol.get(symbol)! });
    try {
      kisCalls++;
      const raw = await getDomesticStockDailyAdjustedRecent(symbol, today, DAILY_WINDOW_CALENDAR_DAYS);
      const bars = [...toBarsBefore(raw, today), { date: today, ...picked.bar }];
      const res = simulateWatch(bars);
      const snapshot = res.snapshot;
      const rally = snapshot ? res.rallies.find((r) => r.id === snapshot.rallyId) ?? null : null;
      const todayEvents = res.events.filter((e) => e.date === today);
      const recoveredEvents: PullbackRunSummary["rows"][number]["recoveredEvents"] = [];
      const ev = boxReady ? evaluateBoxBreak(bars, closesBySymbol.get(symbol) ?? [], calDates, today) : null;
      if (ev?.result.status === "break") {
        const e = boxBreakEvent(bars, ev.rally, ev.result);
        const key = `${symbol}|${ev.rally.id}`;
        if (e.date === today) todayEvents.push(e);
        else if (!existingBoxBreak.has(key) && !replayRows.has(key)) {
          const source = e.date >= recoveryFrom ? evidence(symbol, ev.rally.id, e.date) : null;
          if (source) recoveredEvents.push({ ...e, source });
          else boxBreak.unconfirmed.push({ symbol, date: e.date });
        }
      } else if (ev && (ev.result.status === "held" || ev.result.status === "unavailable")) {
        const held = ev.result.status === "held" ? { reason: "missing_close" as const, date: ev.result.missingDate } : { reason: "unavailable" as const, date: null };
        boxBreak.held.push({ symbol, ...held });
        newLedger.push({ kind: "held", runDate: today, symbol, rallyId: ev.rally.id });
      }
      const eventRallies = res.rallies.filter((r) => [...todayEvents, ...recoveredEvents].some((e) => e.rallyId === r.id));
      rows.push({ symbol, name: meta.name, lastCaptureDate: meta.lastCaptureDate, snapshot, rally, todayEvents, recoveredEvents, eventRallies });
    } catch (e) {
      failed.push({ symbol, error: (e as Error)?.message || String(e) });
    }
  }

  const watchByState: Record<WatchState, number> = { rally: 0, pullback: 0, deep: 0, broken: 0, expired: 0 };
  const todayEvents: Record<string, number> = {};
  for (const r of rows) {
    if (r.snapshot) watchByState[r.snapshot.state]++;
    for (const e of r.todayEvents) todayEvents[e.type] = (todayEvents[e.type] ?? 0) + 1;
  }

  // 4. 저장
  let written: PullbackRunSummary["written"] = null;
  let writeError: string | null = null;
  if (!dryRun) {
    const runAt = new Date().toISOString();
    const watched = rows.filter((r) => r.snapshot && r.rally);
    const watchRows = watched.map((r) => {
      const s = r.snapshot!;
      return {
        date: s.date,
        symbol: r.symbol,
        name: r.name,
        last_capture_date: r.lastCaptureDate,
        rally_id: s.rallyId,
        state: s.state,
        depth: s.depth,
        fib_prices: s.fibPrices,
        pullback_high: s.pullbackHigh,
        pullback_low: s.pullbackLow,
        pullback_days: s.pullbackDays,
        volume_vs_rally: s.volumeVsRally,
        range_vs_rally: s.rangeVsRally,
        atr_multiple: r.rally!.atrMultiple,
        close: s.close,
        run_at: runAt,
      };
    });
    const rallyRows = rows.flatMap((r) => {
      const all = [...(r.rally ? [r.rally] : []), ...r.eventRallies];
      const uniq = all.filter((x, i) => all.findIndex((y) => y.id === x.id) === i);
      return uniq.map((x) => ({
        symbol: r.symbol,
        rally_id: x.id,
        start_date: x.startDate,
        peak_date: x.peakDate,
        start_low: x.startLow,
        peak: x.peak,
        atr20: x.atr20,
        atr_multiple: x.atrMultiple,
        volume_ratio: x.volumeRatio,
        detected_on: x.detectedOn,
      }));
    });
    const allEventRows = rows.flatMap((r) =>
      [...r.todayEvents, ...r.recoveredEvents].map((e) => ({
        symbol: r.symbol,
        rally_id: e.rallyId,
        type: e.type,
        date: e.date,
        close: e.close,
        depth: e.depth,
        atr20: e.atr20,
        price: e.price,
        run_at: runAt,
      }))
    );
    const eventRows = allEventRows.filter((e) => e.type !== "box_break");
    // box_break: 오늘 것 + 다시 계산한 재처리분 + 장부의 거절된 행(아직 DB 에 없는 것). 같은 구간은 한 행
    const boxRows = allEventRows.filter((e) => e.type === "box_break");
    for (const [key, row] of replayRows) {
      if (existingBoxBreak.has(key) || boxRows.some((r) => `${r.symbol}|${r.rally_id}` === key)) continue;
      boxRows.push({ ...row, run_at: runAt });
    }
    const sourceOf = new Map<string, LedgerEntry["kind"]>([
      ...[...replayRows.keys()].map((k) => [k, "write_failed"] as const),
      ...rows.flatMap((r) => r.recoveredEvents.map((e) => [`${r.symbol}|${e.rallyId}`, e.source] as const)),
    ]);
    // ignoreDuplicates 로 건너뛴 행은 세지 않는다 — RETURNING 은 실제 삽입된 행만 돌려준다(55 재리뷰)
    const inserted = async (table: string, rowsToWrite: object[], onConflict: string, returning: string) => {
      const { data, error } = await supabase.from(table).upsert(rowsToWrite, { onConflict, ignoreDuplicates: true }).select(returning);
      return { rows: (data ?? []) as unknown as Record<string, string>[], error };
    };
    try {
      let ralliesInserted = 0;
      if (rallyRows.length) {
        const r = await inserted("pullback_rallies", rallyRows, "symbol,rally_id", "symbol,rally_id");
        if (r.error) throw r.error;
        ralliesInserted = r.rows.length;
      }
      if (watchRows.length) {
        const { error } = await supabase.from("pullback_watch").upsert(watchRows, { onConflict: "date,symbol" });
        if (error) throw error;
      }
      let eventsInserted = 0;
      if (eventRows.length) {
        // ON CONFLICT DO NOTHING — UPDATE 가 아니라 append-only 트리거에 걸리지 않는다
        const r = await inserted("pullback_events", eventRows, "symbol,rally_id,type", "symbol,rally_id,type,date");
        if (r.error) throw r.error;
        eventsInserted = r.rows.length;
      }
      if (boxRows.length) {
        const r = await inserted("pullback_events", boxRows, "symbol,rally_id,type", "symbol,rally_id,type,date");
        if (r.error) {
          boxBreak.error = `box_break_write_failed ${r.error.code ?? ""} ${r.error.message ?? ""}`.replace(/\s+/g, " ").trim();
          console.error("[Pullback] box_break 저장 실패(022 미적용 가능성):", boxBreak.error);
          // 거절된 행을 그대로 장부에 남긴다 — 다음 실행이 이 행을 다시 넣는다. 이미 장부에 있는 행은 다시 적지 않는다
          for (const row of boxRows) {
            if (replayRows.has(`${row.symbol}|${row.rally_id}`)) continue;
            const rest: Partial<typeof row> = { ...row };
            delete rest.run_at; // 장부에는 실행 시각을 남기지 않는다 — 재처리가 그 실행의 run_at 을 새로 붙인다
            newLedger.push({ kind: "write_failed", runDate: today, row: rest as BoxBreakEventRow });
          }
        } else {
          eventsInserted += r.rows.length;
          for (const x of r.rows) {
            const key = `${x.symbol}|${x.rally_id}`;
            if (x.date < today) boxBreak.recovered.push({ symbol: x.symbol, date: x.date, source: sourceOf.get(key) ?? "write_failed" });
          }
        }
      }
      written = { watch: watchRows.length, rallies: ralliesInserted, events: eventsInserted };
    } catch (e) {
      const err = e as { message?: string; code?: string };
      writeError = `${err.code ?? ""} ${err.message ?? String(e)}`.trim();
      console.error("[Pullback] 저장 실패:", writeError);
    }
  }

  if (dryRun) {
    // 넣지 않는다 — 넣을 후보만 보인다
    for (const r of rows) for (const e of r.recoveredEvents) boxBreak.recovered.push({ symbol: r.symbol, date: e.date, source: e.source });
    for (const row of replayRows.values()) {
      if (!existingBoxBreak.has(`${row.symbol}|${row.rally_id}`)) boxBreak.recovered.push({ symbol: row.symbol, date: row.date, source: "write_failed" });
    }
  } else {
    const ledgerErr = await appendLedger(newLedger);
    if (ledgerErr) {
      boxBreak.error = [boxBreak.error, `ledger_write_failed ${ledgerErr}`].filter(Boolean).join(" / ");
      console.error("[Pullback] box_break 장부 쓰기 실패 — 이번 실패·보류는 재처리 근거가 없다:", ledgerErr);
    }
  }

  const finishedAt = new Date();
  return {
    ok: writeError === null && boxBreak.error === null,
    dryRun,
    today,
    startedAt: new Date(t0).toISOString(),
    finishedAt: finishedAt.toISOString(),
    durationMs: finishedAt.getTime() - t0,
    kisCalls,
    universe: universe.size,
    analyzed: rows.length,
    failed,
    todayBarMissing,
    todayBarMismatch,
    todayBarVolumeDiff,
    watchByState,
    todayEvents,
    written,
    writeError,
    boxBreak,
    rows,
  };
}

/**
 * box_break 판정(55). 어제까지 걸은 결과의 상승 구간을 쓴다 — 오늘 고점을 갱신해도 사건은 갱신 전 구간에 붙는다(rebreak 와 같다).
 * 어제 감시가 끝났거나(broken·expired) 감시 중이 아니면 null. result 는 그 구간의 오늘까지 첫 돌파(또는 보류·없음).
 */
export function evaluateBoxBreak(
  bars: Bar[],
  closes: DailyClose[],
  calendar: string[],
  today: string
): { rally: Rally; result: BoxBreakResult } | null {
  if (bars.length < 2 || bars.at(-1)!.date !== today) return null;
  const from = Math.max(0, bars.length - PULLBACK_CRITERIA.simulateBars); // 오늘까지 걷는 simulateWatch 와 같은 시작점
  const y = simulateWatch(bars.slice(0, -1), from);
  if (!y.snapshot || y.snapshot.state === "broken" || y.snapshot.state === "expired") return null;
  const rally = y.rallies.find((r) => r.id === y.snapshot!.rallyId);
  if (!rally) return null;
  return { rally, result: firstBoxBreak(closes, calendar, rally.peakDate, today) };
}

/** 돌파일 기준 사건 행. depth 는 그날까지의 눌림 최저가 기준. */
function boxBreakEvent(bars: Bar[], rally: Rally, brk: Extract<BoxBreakResult, { status: "break" }>): PullbackEvent {
  const end = bars.findIndex((b) => b.date === brk.date);
  const upTo = end < 0 ? bars.length : end + 1;
  const low = Math.min(...bars.slice(rally.peakIndex + 1, upTo).map((b) => b.low));
  return { date: brk.date, type: "box_break", rallyId: rally.id, close: brk.close, depth: depthOf(rally, low), atr20: rally.atr20, price: brk.boxHigh };
}

export interface PullbackWatchItem {
  symbol: string;
  name: string | null;
  lastCaptureDate: string | null;
  // 마지막 포착 행(overnight_screening_items)의 entry_close·분류(48). 행을 못 찾으면 null
  lastCapture: { date: string; price: number | null; classification: string } | null;
  rally: { startDate: string; peakDate: string; startLow: number; peak: number } | null;
  state: WatchState;
  depth: number | null;
  atrMultiple: number;
  fibPrices: Record<string, number>;
  pullbackHigh: number | null;
  pullbackLow: number | null;
  close: number;
  atr20: number | null;
  // 다음 거래일 가격 알림용. 거래량 조건은 담기지 않는다
  triggers: { rebound: number; reboundPct: number; peakBreak: number; peakBreakPct: number } | null;
  // 종가 박스(55): 고점 +2 거래일부터 기준일 전날까지 저장 종가의 최고·최저(57 — box_break 판정과 같은 박스). boxStatus 가 ok 일 때만 상단·하단이 있다
  // forming = 전날까지 구간 3거래일 미만, incomplete = 구간·기준일에 종가 누락·불일치(보류), unavailable = 달력·종가·상승 구간·사건 조회 실패
  // 기준일 저장 종가는 박스에 넣지 않고 상단과 비교만 한다
  // 돌파 뒤 incomplete 는 상단(사건 기준가)만 있고 하단·손절가가 없다
  boxStatus: BoxStatus;
  boxHigh: number | null;
  boxLow: number | null;
  boxDays: number;
  boxBreakToday: boolean; // 기준일이 저장된 box_break 사건 날(B)
  // 저장된 box_break 사건(57-C, 유일한 기준). days = B 부터 기준일까지 거래일 수(0 = 오늘). 있으면 대기에서 제외.
  // position = 기준일 종가가 고정 박스의 어디인지(above 상단 초과 · inside 박스 안 복귀 · below 하단 이탈), 박스 보류면 null
  boxBreak: { date: string; days: number; position: "above" | "inside" | "below" | null } | null;
  // 종가가 박스 상단을 넘었는데 저장된 사건이 없음(사건 저장 실패·보류 등) — 돌파로 보지 않지만 대기에서도 뺀다(57-C)
  boxBreakUnconfirmed: boolean;
  peakBreak: number | null; // 고점 돌파가(옛 A·재돌파 기준가) = 눌림 최고가. rebreak 사건 기준과 같다
  stopLoss: ReturnType<typeof stopLossNote>; // 손절가 = 박스 하단, 폭 = 박스 상단 대비(55). 박스 없으면 null
  peakDays: number | null; // 고점 후 경과 거래일. 달력에 없으면 null
  captureDays: number | null; // 마지막 포착 후 경과 거래일
  tags: WatchTag[];
  group: WatchGroup; // 표 묶음(49): ready = 꼬리표 없음·손절 폭 큼 아님
  // 직전 저장일의 묶음(50). null = 전날 목록에 없던 종목, undefined = 직전 저장일 없음
  prevGroup?: WatchGroup | null;
  recent: { date: string; state: string; depth: number | null; close: number }[]; // 최근 저장일 이력(최대 5, 오래된 → 최근)
  latestEvent: { type: string; date: string } | null;
}

const HISTORY_SAVED_DAYS = 5;

/**
 * 그 저장일 실행이 기록한 돌파 사건(55 재리뷰). 고점을 갱신한 날은 종목 상태가 rally 라 재돌파 대기 목록(pullback·deep)에서
 * 빠지고, 그날 rebreak·box_break 는 갱신 전 구간에 붙는다. 그래서 목록과 따로 모아 화면·일일 스냅샷에 남긴다.
 * run_at 이 그 저장일(KST)인 rebreak·box_break 전부 — 재처리로 그날 넣은 지난 날짜 box_break 도 recovered 로 포함한다.
 */
export interface PullbackBreakout {
  symbol: string;
  name: string | null;
  type: "rebreak" | "box_break";
  date: string; // 사건 날짜(돌파일)
  rallyId: string;
  close: number;
  price: number | null; // 기준가: rebreak 는 눌림 최고가, box_break 는 전날까지 박스 상단
  state: WatchState | null; // 그 저장일 그 종목의 감시 상태(고점 갱신일이면 rally). 행이 없으면 null
  recovered: boolean; // 사건 날짜가 저장일보다 앞(재처리)
}

/** KST 날짜(YYYYMMDD) 0시의 UTC ISO 문자열. */
function kstDayStartIso(ymd: string, addDays = 0): string {
  const t = Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(4, 6)) - 1, Number(ymd.slice(6, 8)) + addDays) - 9 * 3600_000;
  return new Date(t).toISOString();
}

export interface PullbackWatchChange {
  prevDate: string;
  prevReady: number;
  prevCaution: number;
  newCount: number; // 전날 목록에 없던 종목
  // 전날 목록에 있다가 빠진 종목. reason = 오늘 그 종목의 상태(rally·broken·expired), 오늘 행이 없으면 out_of_window(30거래일 포착 창 밖)
  dropped: { symbol: string; name: string | null; prevGroup: WatchGroup; reason: string }[];
}

type WatchRow = {
  symbol: string;
  name: string | null;
  last_capture_date: string | null;
  rally_id: string;
  state: WatchState;
  depth: number | null;
  atr_multiple: number;
  fib_prices: Record<string, number> | null;
  pullback_high: number | null;
  pullback_low: number | null;
  close: number;
};
const WATCH_COLUMNS = "symbol,name,last_capture_date,rally_id,state,depth,atr_multiple,fib_prices,pullback_high,pullback_low,close";
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/** 화면용: 가장 최근 스냅샷 날짜의 pullback·deep 종목과 직전 저장일 대비 변화. 표가 없으면(020 미적용) 빈 목록과 이유를 준다. 읽기만 한다. */
export async function getPullbackWatchList(): Promise<{
  date: string | null;
  items: PullbackWatchItem[];
  change?: PullbackWatchChange | null;
  unavailable?: string;
  // 박스 계산에 필요한 조회(달력·상승 구간·종가)가 실패함(55). 이때 박스는 모두 unavailable 이고,
  // 전날 묶음 비교가 왜곡되므로 change 는 null 로 둔다
  boxError?: string;
  breakouts?: PullbackBreakout[];
  breakoutsError?: string;
}> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { date: null, items: [], unavailable: "supabase_not_configured" };
  const { data: latest, error: latestErr } = await supabase
    .from("pullback_watch")
    .select("date")
    .order("date", { ascending: false })
    .limit(1);
  if (latestErr) return { date: null, items: [], unavailable: latestErr.message };
  const date = (latest as { date: string }[] | null)?.[0]?.date ?? null;
  if (!date) return { date: null, items: [] };
  const { data: rows, error } = await supabase
    .from("pullback_watch")
    .select(WATCH_COLUMNS)
    .eq("date", date)
    .in("state", ["pullback", "deep"])
    .order("depth", { ascending: true });
  if (error) return { date, items: [], unavailable: error.message };
  const list = (rows || []) as unknown as WatchRow[];

  // 전날 대비 변화(50): 직전 저장일의 목록과 묶음을 오늘과 같은 규칙으로 다시 계산한다
  const { data: prevD } = await supabase
    .from("pullback_watch")
    .select("date")
    .lt("date", date)
    .order("date", { ascending: false })
    .limit(1);
  const prevDate = (prevD as { date: string }[] | null)?.[0]?.date ?? null;
  let prevList: WatchRow[] = [];
  if (prevDate) {
    const { data: pr } = await supabase.from("pullback_watch").select(WATCH_COLUMNS).eq("date", prevDate).in("state", ["pullback", "deep"]);
    prevList = (pr || []) as unknown as WatchRow[];
  }

  const symbols = list.map((r) => r.symbol);
  const allSymbols = [...new Set([...symbols, ...prevList.map((r) => r.symbol)])];
  const latestEvent = new Map<string, { type: string; date: string }>();
  const rallyOf = new Map<string, { atr20: number; startDate: string; peakDate: string; startLow: number; peak: number }>();
  const captureOf = new Map<string, { price: number | null; classification: string }>(); // symbol|date
  const history = new Map<string, Map<string, { state: string; depth: number | null; close: number }>>();
  let savedDates: string[] = []; // 오래된 → 최근, date 이하
  let calendar: string[] = [];
  const closesOf = new Map<string, DailyClose[]>();
  let boxError: string | null = null;
  const boxEventOf = new Map<string, { date: string; price: number | null }>(); // symbol|rally_id → box_break
  if (allSymbols.length) {
    const { data: ra, error: raErr } = await supabase
      .from("pullback_rallies")
      .select("symbol,rally_id,atr20,start_date,peak_date,start_low,peak")
      .in("symbol", allSymbols);
    if (raErr) boxError = `rallies_query_failed ${raErr.message}`;
    for (const x of (ra || []) as any[]) {
      rallyOf.set(`${x.symbol}|${x.rally_id}`, {
        atr20: Number(x.atr20),
        startDate: x.start_date,
        peakDate: x.peak_date,
        startLow: Number(x.start_low),
        peak: Number(x.peak),
      });
    }
    // 저장된 box_break(57-C) — 목록은 돌파일을 다시 찾지 않고 이 사건만 기준으로 쓴다. 구간당 하나(저장 실행이 보장)
    // 응답 상한에 잘리면 사건을 놓친 종목이 대기로 들어가므로 전부 페이지로 받고, 어느 페이지든 실패하면 boxError(57-C 리뷰 P1)
    try {
      const bb = await fetchAllRows<{ symbol: string; rally_id: string; date: string; price: number | null }>((a, b) =>
        supabase
          .from("pullback_events")
          .select("symbol,rally_id,date,price")
          .eq("type", "box_break")
          .in("symbol", allSymbols)
          .order("symbol", { ascending: true })
          .order("rally_id", { ascending: true })
          .range(a, b)
      );
      for (const e of bb) boxEventOf.set(`${e.symbol}|${e.rally_id}`, { date: e.date, price: num(e.price) });
    } catch (e) {
      boxEventOf.clear();
      if (!boxError) boxError = `box_events_query_failed ${(e as Error)?.message || e}`;
    }
    if (symbols.length) {
      const { data: ev } = await supabase
        .from("pullback_events")
        .select("symbol,rally_id,type,date")
        .in("symbol", symbols)
        .order("date", { ascending: false });
      const evOf = new Map<string, { symbol: string; rally_id: string; type: string; date: string }[]>();
      for (const e of (ev || []) as { symbol: string; rally_id: string; type: string; date: string }[]) {
        evOf.set(e.symbol, [...(evOf.get(e.symbol) ?? []), e]);
      }
      // 고점 갱신일의 rebreak·box_break 는 갱신 전 구간에 붙는다 — 지금 구간 고점일 이후의 다른 구간 사건도 본다(55 리뷰)
      for (const row of list) {
        const cur = rallyOf.get(`${row.symbol}|${row.rally_id}`);
        const picked = pickLatestEvent(evOf.get(row.symbol) ?? [], { rallyId: row.rally_id, peakDate: cur?.peakDate ?? null });
        if (picked) latestEvent.set(row.symbol, picked);
      }
      const captureDates = [...new Set(list.map((r) => r.last_capture_date).filter(Boolean))] as string[];
      if (captureDates.length) {
        const { data: caps } = await supabase
          .from("overnight_screening_items")
          .select("symbol,date,entry_close,classification")
          .in("symbol", symbols)
          .in("date", captureDates);
        for (const c of (caps || []) as any[]) {
          const price = Number(c.entry_close);
          captureOf.set(`${c.symbol}|${c.date}`, { price: price > 0 ? price : null, classification: c.classification });
        }
      }
    }
    const peaks = [...rallyOf.values()].map((r) => r.peakDate);
    const captures = [...list, ...prevList].map((r) => r.last_capture_date).filter(Boolean) as string[];
    calendar = await getTradingDaysBetween([...peaks, ...captures, date].sort()[0], date);
    // 이력 창: 전날 기준 하락 지속(저장일 4개)과 최근 5저장일을 덮도록 거래일 10개 전부터 읽는다(저장을 건너뛴 날 여유)
    const histFrom = calendar.length ? calendar[Math.max(0, calendar.length - HISTORY_SAVED_DAYS * 2)] : date;
    const { data: hist } = await supabase
      .from("pullback_watch")
      .select("date,symbol,state,depth,close")
      .in("symbol", allSymbols)
      .gte("date", histFrom)
      .lte("date", date);
    for (const h of (hist || []) as any[]) {
      if (!history.has(h.symbol)) history.set(h.symbol, new Map());
      history.get(h.symbol)!.set(h.date, { state: h.state, depth: num(h.depth), close: Number(h.close) });
    }
    savedDates = [...new Set(((hist || []) as any[]).map((h) => h.date as string))].sort();

    // 박스용 저장 종가(55) — 오늘·전날 목록이 가리키는 상승 구간 고점 중 가장 이른 날부터
    const listPeaks = [...list, ...prevList]
      .map((r) => rallyOf.get(`${r.symbol}|${r.rally_id}`)?.peakDate)
      .filter(Boolean) as string[];
    if (!boxError && !calendar.includes(date)) boxError = "calendar_unavailable";
    if (!boxError && listPeaks.length) {
      try {
        const closeRows = await fetchAllRows<{ symbol: string; trade_date: string; close: number }>((a, b) =>
          supabase
            .from("stock_trajectory")
            .select("symbol,trade_date,close")
            .in("symbol", allSymbols)
            .gte("trade_date", listPeaks.sort()[0])
            .lte("trade_date", date)
            .order("symbol", { ascending: true })
            .order("trade_date", { ascending: true })
            .order("discovery_date", { ascending: true })
            .range(a, b)
        );
        const bySym = new Map<string, typeof closeRows>();
        for (const c of closeRows) bySym.set(c.symbol, [...(bySym.get(c.symbol) ?? []), c]);
        for (const [sym, rowsOf] of bySym) closesOf.set(sym, closesByDate(rowsOf).closes);
      } catch (e) {
        boxError = `closes_query_failed ${(e as Error)?.message || e}`;
      }
    }
    if (boxError) console.warn("[Pullback] 박스 계산 조회 실패 — 박스는 unavailable, 전날 비교 생략:", boxError);
  }

  const daysSince = (d: string | null | undefined, ref: string) => {
    if (!d) return null;
    const a = calendar.indexOf(d);
    const b = calendar.indexOf(ref);
    return a < 0 || b < 0 ? null : b - a;
  };
  /** 행 하나를 그 저장일(ref) 기준으로 평가한다 — 오늘 행과 전날 행에 같은 규칙을 쓴다. */
  const evaluate = (r: WatchRow, ref: string) => {
    const pullbackHigh = num(r.pullback_high);
    const pullbackLow = num(r.pullback_low);
    const watchClose = Number(r.close);
    const rally = rallyOf.get(`${r.symbol}|${r.rally_id}`) ?? null;
    const atr20 = rally?.atr20 ?? null;
    // B 가격(돌파가 등)은 감시 저장 당시 봉 기준이라 pullback_watch.close 로 둔다
    const triggers = atr20 === null ? null : triggerPrices({ pullbackLow, pullbackHigh, close: watchClose }, atr20);
    const own = history.get(r.symbol);
    const upTo = savedDates.filter((d) => d <= ref);
    // 하락 지속은 저장일이 이어진 구간만 센다 — 기준일에서 거꾸로 가다 빠진 저장일에서 끊는다
    const closes: number[] = [];
    for (let i = upTo.length - 1; i >= 0 && own?.has(upTo[i]); i--) closes.unshift(own.get(upTo[i])!.close);
    const peakDays = daysSince(rally?.peakDate, ref);
    const captureDays = daysSince(r.last_capture_date, ref);
    // 박스(57-C): 저장된 box_break 사건이 유일한 돌파 기준이다. 목록은 종가로 돌파일을 다시 찾지 않는다(과거 종가 정정과 어긋나지 않게).
    //  - 사건 없음(또는 사건 날짜가 기준일 뒤): 고점 +2 ~ 기준일 전날 박스. 기준일 종가는 상단과 비교만 하고, 넘어도 돌파가 아니라 "돌파 확인 안 됨"
    //  - 사건 있음: B = 사건 날짜, 상단 = 사건 기준가로 고정, 하단 = 고점 +2 ~ B 전날 박스 하단. 하단을 못 구하면 보류(하단·손절가 없음)
    // 고점을 갱신하면 rally_id 가 바뀌어 새 구간 사건을 본다. 전날 행도 같은 규칙으로 그날 기준을 계산한다.
    // 조회 실패나 상승 구간 행 없음은 "형성 중"이 아니라 unavailable 이다(55 리뷰)
    const refIdx = calendar.indexOf(ref);
    const ownCloses = closesOf.get(r.symbol) ?? [];
    const refClose = ownCloses.find((c) => c.date === ref)?.close;
    // 종가 칸·정렬·종가 대비 %·박스 위치는 같은 궤적 저장 종가를 쓴다
    const close = refClose ?? watchClose;
    const unavailable = { status: "unavailable" as const, high: null, low: null, days: 0 };
    let box: { status: BoxStatus; high: number | null; low: number | null; days: number } = unavailable;
    let boxBreak: PullbackWatchItem["boxBreak"] = null;
    const ev = boxEventOf.get(`${r.symbol}|${r.rally_id}`);
    const event = ev && ev.date <= ref ? ev : null;
    if (rally && !boxError && refIdx > 0) {
      const bIdx = event ? calendar.indexOf(event.date) : -1;
      if (event && bIdx >= 0) {
        const fixed = bIdx > 0 ? priceBox(ownCloses, calendar, rally.peakDate, calendar[bIdx - 1]) : null;
        box = fixed?.status === "ok" && event.price !== null
          ? { status: "ok", high: event.price, low: fixed.low, days: fixed.days }
          : { status: "incomplete", high: event.price, low: null, days: fixed?.days ?? 0 };
        boxBreak = { date: event.date, days: refIdx - bIdx, position: null };
      } else if (!event) {
        box = priceBox(ownCloses, calendar, rally.peakDate, calendar[refIdx - 1]);
      }
      // 사건 날짜가 달력에 없으면(달력 자료 누락) 박스를 정할 수 없다 — unavailable 그대로
    }
    // 기준일 궤적 종가가 없거나, 감시 저장 당시 종가(pullback_watch.close)와 다르면 표시와 비교가 어긋난다 — 보류(사건 상단은 남긴다)
    if (box.status === "ok" && (refClose === undefined || refClose !== watchClose)) {
      box = { status: "incomplete", high: boxBreak ? box.high : null, low: null, days: box.days };
    }
    if (boxBreak && box.status === "ok") {
      boxBreak.position = close > box.high! ? "above" : close >= box.low! ? "inside" : "below";
    }
    const boxBreakUnconfirmed = !boxBreak && box.status === "ok" && close > box.high!;
    const boxBreakToday = boxBreak?.days === 0;
    const stopLoss = stopLossNote(box, triggers);
    const tags = watchTags({ peakDays, captureDays, closes });
    return { pullbackHigh, pullbackLow, close, rally, atr20, triggers, box, boxBreak, boxBreakToday, boxBreakUnconfirmed, peakDays, captureDays, stopLoss, tags, group: watchGroup(tags, stopLoss, boxBreak !== null || boxBreakUnconfirmed) };
  };

  const prevGroupOf = new Map(prevDate ? prevList.map((r) => [r.symbol, evaluate(r, prevDate).group] as const) : []);
  const recentDates = savedDates.slice(-HISTORY_SAVED_DAYS);
  const items: PullbackWatchItem[] = list.map((r) => {
    const e = evaluate(r, date);
    const own = history.get(r.symbol);
    const cap = r.last_capture_date ? captureOf.get(`${r.symbol}|${r.last_capture_date}`) : undefined;
    return {
      symbol: r.symbol,
      name: r.name ?? null,
      lastCaptureDate: r.last_capture_date ?? null,
      lastCapture: cap && r.last_capture_date ? { date: r.last_capture_date, ...cap } : null,
      rally: e.rally ? { startDate: e.rally.startDate, peakDate: e.rally.peakDate, startLow: e.rally.startLow, peak: e.rally.peak } : null,
      state: r.state,
      depth: num(r.depth),
      atrMultiple: Number(r.atr_multiple),
      fibPrices: r.fib_prices ?? {},
      pullbackHigh: e.pullbackHigh,
      pullbackLow: e.pullbackLow,
      close: e.close,
      atr20: e.atr20,
      triggers: e.triggers,
      boxStatus: e.box.status,
      boxHigh: e.box.high,
      boxLow: e.box.low,
      boxDays: e.box.days,
      boxBreakToday: e.boxBreakToday,
      boxBreak: e.boxBreak,
      boxBreakUnconfirmed: e.boxBreakUnconfirmed,
      peakBreak: e.pullbackHigh,
      stopLoss: e.stopLoss,
      peakDays: e.peakDays,
      captureDays: e.captureDays,
      tags: e.tags,
      group: e.group,
      prevGroup: prevDate && !boxError ? (prevGroupOf.get(r.symbol) ?? null) : undefined, // 박스 조회 실패면 비교하지 않는다
      recent: recentDates.filter((d) => own?.has(d)).map((d) => ({ date: d, ...own!.get(d)! })),
      latestEvent: latestEvent.get(r.symbol) ?? null,
    };
  });

  const today = new Set(symbols);
  const change: PullbackWatchChange | null = prevDate && !boxError
    ? {
        prevDate,
        prevReady: [...prevGroupOf.values()].filter((g) => g === "ready").length,
        prevCaution: [...prevGroupOf.values()].filter((g) => g === "caution").length,
        newCount: items.filter((it) => it.prevGroup === null).length,
        dropped: prevList
          .filter((r) => !today.has(r.symbol))
          .map((r) => ({
            symbol: r.symbol,
            name: r.name ?? null,
            prevGroup: prevGroupOf.get(r.symbol)!,
            reason: history.get(r.symbol)?.get(date)?.state ?? "out_of_window",
          })),
      }
    : null;
  const br = await getBreakouts(supabase, date);
  return { date, items, change, ...(boxError ? { boxError } : {}), ...br };
}

async function getBreakouts(
  supabase: NonNullable<ReturnType<typeof getSupabaseAdmin>>,
  date: string
): Promise<{ breakouts: PullbackBreakout[] } | { breakoutsError: string }> {
  const { data: ev, error } = await supabase
    .from("pullback_events")
    .select("symbol,rally_id,type,date,close,price,run_at")
    .in("type", ["rebreak", "box_break"])
    .gte("run_at", kstDayStartIso(date))
    .lt("run_at", kstDayStartIso(date, 1));
  if (error) return { breakoutsError: error.message };
  const events = (ev || []) as { symbol: string; rally_id: string; type: "rebreak" | "box_break"; date: string; close: number; price: number | null }[];
  if (!events.length) return { breakouts: [] };
  const { data: w } = await supabase
    .from("pullback_watch")
    .select("symbol,name,state")
    .eq("date", date)
    .in("symbol", [...new Set(events.map((e) => e.symbol))]);
  const watchOf = new Map(((w || []) as { symbol: string; name: string | null; state: WatchState }[]).map((x) => [x.symbol, x]));
  const rank = (t: string) => EVENT_PRIORITY.indexOf(t as (typeof EVENT_PRIORITY)[number]);
  const breakouts = events
    .map((e) => ({
      symbol: e.symbol,
      name: watchOf.get(e.symbol)?.name ?? null,
      type: e.type,
      date: e.date,
      rallyId: e.rally_id,
      close: Number(e.close),
      price: num(e.price),
      state: watchOf.get(e.symbol)?.state ?? null,
      recovered: e.date < date,
    }))
    .sort((a, b) => b.date.localeCompare(a.date) || rank(a.type) - rank(b.type) || a.symbol.localeCompare(b.symbol) || a.rallyId.localeCompare(b.rallyId));
  return { breakouts };
}
