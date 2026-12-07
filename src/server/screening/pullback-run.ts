import "server-only";

import { getSupabaseAdmin } from "@/lib/supabase/client";
import { getDomesticStockDailyAdjustedRecent } from "@/server/kis/rest-client";
import { formatKSTDateCompact } from "@/server/screening/storage";
import { isSaveRunInProgress } from "@/server/screening/save-run-state";
import { getTradingDaysBetween } from "@/server/screening/trading-calendar";
import { simulateWatch, stopLossNote, triggerPrices, watchGroup, watchTags, type Bar, type WatchGroup, type WatchTag, type PullbackEvent, type Rally, type WatchSnapshot, type WatchState } from "@/lib/screening/pullback";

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
 */

export const PULLBACK_UNIVERSE_TRADING_DAYS = 30;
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
  rows: {
    symbol: string;
    name: string;
    lastCaptureDate: string;
    snapshot: WatchSnapshot | null;
    rally: Rally | null;
    todayEvents: PullbackEvent[];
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
  opts: { dryRun?: boolean; now?: Date; afterSave?: boolean } = {}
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
      const eventRallies = res.rallies.filter((r) => todayEvents.some((e) => e.rallyId === r.id));
      rows.push({ symbol, name: meta.name, lastCaptureDate: meta.lastCaptureDate, snapshot, rally, todayEvents, eventRallies });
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
    const eventRows = rows.flatMap((r) =>
      r.todayEvents.map((e) => ({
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
    try {
      if (rallyRows.length) {
        const { error } = await supabase.from("pullback_rallies").upsert(rallyRows, { onConflict: "symbol,rally_id", ignoreDuplicates: true });
        if (error) throw error;
      }
      if (watchRows.length) {
        const { error } = await supabase.from("pullback_watch").upsert(watchRows, { onConflict: "date,symbol" });
        if (error) throw error;
      }
      if (eventRows.length) {
        // ON CONFLICT DO NOTHING — UPDATE 가 아니라 append-only 트리거에 걸리지 않는다
        const { error } = await supabase.from("pullback_events").upsert(eventRows, { onConflict: "symbol,rally_id,type", ignoreDuplicates: true });
        if (error) throw error;
      }
      written = { watch: watchRows.length, rallies: rallyRows.length, events: eventRows.length };
    } catch (e) {
      const err = e as { message?: string; code?: string };
      writeError = `${err.code ?? ""} ${err.message ?? String(e)}`.trim();
      console.error("[Pullback] 저장 실패:", writeError);
    }
  }

  const finishedAt = new Date();
  return {
    ok: writeError === null,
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
    rows,
  };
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
  triggers: { rebound: number; reboundPct: number; rebreak: number; rebreakPct: number } | null;
  stopLoss: ReturnType<typeof stopLossNote>;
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
  if (allSymbols.length) {
    const { data: ra } = await supabase
      .from("pullback_rallies")
      .select("symbol,rally_id,atr20,start_date,peak_date,start_low,peak")
      .in("symbol", allSymbols);
    for (const x of (ra || []) as any[]) {
      rallyOf.set(`${x.symbol}|${x.rally_id}`, {
        atr20: Number(x.atr20),
        startDate: x.start_date,
        peakDate: x.peak_date,
        startLow: Number(x.start_low),
        peak: Number(x.peak),
      });
    }
    if (symbols.length) {
      const { data: ev } = await supabase
        .from("pullback_events")
        .select("symbol,rally_id,type,date")
        .in("symbol", symbols)
        .order("date", { ascending: false });
      for (const e of (ev || []) as { symbol: string; rally_id: string; type: string; date: string }[]) {
        const row = list.find((r) => r.symbol === e.symbol);
        if (!row || row.rally_id !== e.rally_id) continue;
        if (!latestEvent.has(e.symbol)) latestEvent.set(e.symbol, { type: e.type, date: e.date });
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
    const close = Number(r.close);
    const rally = rallyOf.get(`${r.symbol}|${r.rally_id}`) ?? null;
    const atr20 = rally?.atr20 ?? null;
    const triggers = atr20 === null ? null : triggerPrices({ pullbackLow, pullbackHigh, close }, atr20);
    const own = history.get(r.symbol);
    const upTo = savedDates.filter((d) => d <= ref);
    // 하락 지속은 저장일이 이어진 구간만 센다 — 기준일에서 거꾸로 가다 빠진 저장일에서 끊는다
    const closes: number[] = [];
    for (let i = upTo.length - 1; i >= 0 && own?.has(upTo[i]); i--) closes.unshift(own.get(upTo[i])!.close);
    const peakDays = daysSince(rally?.peakDate, ref);
    const captureDays = daysSince(r.last_capture_date, ref);
    const stopLoss = stopLossNote(pullbackLow, triggers);
    const tags = watchTags({ peakDays, captureDays, closes });
    return { pullbackHigh, pullbackLow, close, rally, atr20, triggers, peakDays, captureDays, stopLoss, tags, group: watchGroup(tags, stopLoss) };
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
      stopLoss: e.stopLoss,
      peakDays: e.peakDays,
      captureDays: e.captureDays,
      tags: e.tags,
      group: e.group,
      prevGroup: prevDate ? (prevGroupOf.get(r.symbol) ?? null) : undefined,
      recent: recentDates.filter((d) => own?.has(d)).map((d) => ({ date: d, ...own!.get(d)! })),
      latestEvent: latestEvent.get(r.symbol) ?? null,
    };
  });

  const today = new Set(symbols);
  const change: PullbackWatchChange | null = prevDate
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
  return { date, items, change };
}
