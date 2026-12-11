// 눌림 감시(2026-11-23, 36). 오버나이트 분류와 별개다 — 한 번 포착한 종목이 눌렸다가 다시 출발하는지 본다.
// 기준은 종목별 변동폭(ATR20)으로 맞춘다. 숫자는 수익률을 보지 않고 정한 러프한 초기값이다.
// 순수 함수만 둔다. KIS·DB 는 src/server/screening/pullback-run.ts 가 맡는다.

export const PULLBACK_CRITERIA = {
  atrPeriod: 20, // 상승 구간 시작일 "이전" 20봉의 True Range 평균
  volumeAvgPeriod: 20, // 거래량 기준: 상승 구간 시작일 이전 20봉 평균
  rallyLookbackBars: 15, // 상승 구간은 최근 15거래일 안에서 찾는다 — 걷기에서 고점 후 15봉이면 만료되므로 이 창을 넘지 않는다
  rallyMaxBars: 5, // 연속 5봉 이하 창
  rallyAtrMultiple: 3, // (창 최고가 − 창 시작 최저가) ≥ 3 × ATR20
  rallyVolumeMultiple: 1.5, // 창 평균 거래량 ≥ 직전 20봉 평균 × 1.5
  rallyStateDays: 1, // 고점 당일~1일은 rally
  deepFrom: 0.618, // 깊이 > 61.8% 면 deep
  brokenAbove: 0.786, // 깊이 > 78.6% 면 broken(감시 종료)
  expireBars: 15, // 고점 후 15거래일 경과면 expired(감시 종료)
  reboundAtr: 1, // rebound: 종가 ≥ 눌림 최저가 + 1 × ATR20
  reboundVolumeMultiple: 1.5, // 그리고 당일 거래량 ≥ 눌림 구간 평균 × 1.5
  fibLevels: [0.236, 0.382, 0.5, 0.618, 0.786] as const,
  // 일별 실행은 마지막 봉에서 이만큼 앞부터 상태를 다시 걷는다(고점 탐색 15 + 만료 15 + 여유)
  simulateBars: 45,
} as const;

export type FibLevel = (typeof PULLBACK_CRITERIA.fibLevels)[number];
export type WatchState = "rally" | "pullback" | "deep" | "broken" | "expired";
export type PullbackEventType =
  | "level_touch_23.6"
  | "level_touch_38.2"
  | "level_touch_50"
  | "level_touch_61.8"
  | "level_touch_78.6"
  | "rebound"
  | "rebreak"
  | "box_break"
  | "broken"
  | "expired";

/** 확정 일봉, 과거 → 현재 오름차순. */
export interface Bar {
  date: string; // YYYYMMDD
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface Rally {
  id: string; // `${startDate}-${peakDate}` — 종목과 합쳐 고유
  startIndex: number;
  startDate: string;
  peakIndex: number;
  peakDate: string;
  startLow: number;
  peak: number;
  atr20: number;
  atrMultiple: number; // (고점 − 시작 최저가) / ATR20
  volumeRatio: number; // 상승 창 평균 거래량 / 시작 이전 20봉 평균
  detectedOn: string; // 이 상승 구간을 처음 잡은 날
}

export interface PullbackEvent {
  date: string;
  type: PullbackEventType;
  rallyId: string;
  close: number;
  depth: number | null;
  atr20: number;
  price: number | null; // 닿은 선·기준 가격(level_touch 는 선 가격, rebound 는 기준가, rebreak 는 눌림 최고가, box_break 는 전날까지 박스 상단)
}

export interface WatchSnapshot {
  date: string;
  rallyId: string;
  state: WatchState;
  depth: number | null; // 고점 다음날부터의 최저가 기준. 고점 당일이면 null
  fibPrices: Record<string, number>; // "23.6" → 가격
  pullbackHigh: number | null;
  pullbackLow: number | null;
  pullbackDays: number;
  volumeVsRally: number | null; // 눌림 구간 평균 거래량 / 상승 구간 평균
  rangeVsRally: number | null; // 눌림 구간 평균 (고가−저가) / 상승 구간 평균
  close: number;
}

export interface WatchResult {
  rallies: Rally[]; // 걷는 동안 잡은 상승 구간(고점 갱신마다 새 행)
  events: PullbackEvent[];
  snapshot: WatchSnapshot | null; // 마지막 봉 기준. 감시 중이 아니면 null(그날 종료되면 종료 상태)
}

const C = PULLBACK_CRITERIA;

export function fibKey(level: FibLevel): string {
  return String(Math.round(level * 1000) / 10); // 0.236 → "23.6", 0.5 → "50"
}

export function trueRange(bar: Bar, prevClose: number): number {
  return Math.max(bar.high - bar.low, Math.abs(bar.high - prevClose), Math.abs(bar.low - prevClose));
}

/** 시작일 s "이전" period 봉(s-period ~ s-1)의 TR 평균. 직전 종가가 필요해 s-period-1 ≥ 0 이어야 한다. */
export function atrBefore(bars: Bar[], s: number, period: number = C.atrPeriod): number | null {
  if (s - period - 1 < 0) return null;
  let sum = 0;
  for (let i = s - period; i < s; i++) sum += trueRange(bars[i], bars[i - 1].close);
  return sum / period;
}

function avg(nums: number[]): number {
  return nums.length === 0 ? 0 : nums.reduce((a, b) => a + b, 0) / nums.length;
}

function argmaxHigh(bars: Bar[], from: number, to: number): number {
  let best = from;
  for (let i = from; i <= to; i++) if (bars[i].high >= bars[best].high) best = i; // 같으면 늦은 봉
  return best;
}

function argminLow(bars: Bar[], from: number, to: number): number {
  let best = from;
  for (let i = from; i <= to; i++) if (bars[i].low < bars[best].low) best = i; // 같으면 이른 봉
  return best;
}

/**
 * e 일에 끝나는 상승 창 중 조건을 만족하는 것. 창 길이 1~rallyMaxBars, 시작은 최근 rallyLookbackBars 안.
 * 여럿이면 상승폭(창 최고가 − 시작 최저가)이 가장 큰 창, 같으면 짧은 창.
 * 날마다 그날 끝나는 창만 보므로 "여럿이면 가장 최근 것"이 된다.
 */
export function detectRallyEndingAt(bars: Bar[], e: number, minPeakIndex = 0): Omit<Rally, "id" | "detectedOn"> | null {
  let best: Omit<Rally, "id" | "detectedOn"> | null = null;
  for (let len = 1; len <= C.rallyMaxBars; len++) {
    const s = e - len + 1;
    if (s < 0) continue;
    const atr = atrBefore(bars, s);
    if (atr === null || atr <= 0) continue;
    const peakIndex = argmaxHigh(bars, s, e);
    if (peakIndex < minPeakIndex) continue; // 끝난 감시의 고점을 다시 잡지 않는다
    // 창의 최저가 봉은 최고가 봉보다 앞서거나 같아야 한다. 같은 봉이면 양봉(종가 > 시가)만 —
    // 고점 뒤에 저점이 오는 하락, 1봉 큰 음봉을 상승 구간으로 잡지 않는다(37).
    const lowIndex = argminLow(bars, s, e);
    if (lowIndex > peakIndex) continue;
    if (lowIndex === peakIndex && !(bars[peakIndex].close > bars[peakIndex].open)) continue;
    const peak = bars[peakIndex].high;
    const startLow = bars[s].low;
    const rise = peak - startLow;
    if (rise < C.rallyAtrMultiple * atr) continue;
    const baseVol = avg(bars.slice(s - C.volumeAvgPeriod, s).map((b) => b.volume));
    const winVol = avg(bars.slice(s, e + 1).map((b) => b.volume));
    if (baseVol <= 0 || winVol < baseVol * C.rallyVolumeMultiple) continue;
    const cand = {
      startIndex: s,
      startDate: bars[s].date,
      peakIndex,
      peakDate: bars[peakIndex].date,
      startLow,
      peak,
      atr20: atr,
      atrMultiple: rise / atr,
      volumeRatio: winVol / baseVol,
    };
    if (!best || rise > best.peak - best.startLow) best = cand;
  }
  return best;
}

function makeRally(r: Omit<Rally, "id" | "detectedOn">, detectedOn: string): Rally {
  return { ...r, id: `${r.startDate}-${r.peakDate}`, detectedOn };
}

/** 고점은 그대로 두고 시작만 같은 상승 구간을 새 고점으로 옮긴다(조건을 다시 만족하는 창이 없을 때). */
function extendPeak(prev: Rally, bars: Bar[], i: number): Rally {
  const peak = bars[i].high;
  const rise = peak - prev.startLow;
  return {
    ...prev,
    id: `${prev.startDate}-${bars[i].date}`,
    peakIndex: i,
    peakDate: bars[i].date,
    peak,
    atrMultiple: rise / prev.atr20,
    detectedOn: bars[i].date,
  };
}

export function fibPrices(r: Pick<Rally, "peak" | "startLow">): Record<string, number> {
  const out: Record<string, number> = {};
  for (const lv of C.fibLevels) out[fibKey(lv)] = r.peak - lv * (r.peak - r.startLow);
  return out;
}

export function depthOf(r: Pick<Rally, "peak" | "startLow">, low: number): number {
  const span = r.peak - r.startLow;
  return span > 0 ? (r.peak - low) / span : 0;
}

/**
 * 봉을 처음부터 끝까지 하루씩 걸으며 상승 구간·사건·마지막 날 스냅샷을 만든다.
 * from: 걷기 시작할 인덱스(기본: 마지막 봉에서 simulateBars 앞). 그 전 봉은 ATR·거래량 기준으로만 쓴다.
 *
 * 하루 처리 순서(감시 중일 때)
 *  1. 그날 봉으로 사건을 본다(선 닿음 → rebound → rebreak). 기준값(눌림 최고가·평균 거래량)은 어제까지의 눌림 구간이다.
 *  2. 고가가 고점을 넘으면 상승 구간을 다시 잡는다(그날 끝나는 창이 조건을 만족하면 그 창, 아니면 시작은 두고 고점만 옮김).
 *  3. 넘지 않았으면 깊이로 broken·expired 를 본다. 종료되면 감시를 끝내고, 다음 날부터 새 상승 구간을 찾는다.
 * 같은 상승 구간에서 같은 종류의 사건은 한 번만 남긴다.
 */
export function simulateWatch(bars: Bar[], from?: number): WatchResult {
  const rallies: Rally[] = [];
  const events: PullbackEvent[] = [];
  const last = bars.length - 1;
  if (last < 0) return { rallies, events, snapshot: null };
  const start = Math.max(0, from ?? last - C.simulateBars + 1);

  let active: Rally | null = null;
  let seen = new Set<string>();
  let minPeakIndex = 0; // 감시가 끝나면 그 뒤에 생긴 고점만 새 상승 구간으로 잡는다
  let endedToday: { state: WatchState; rally: Rally } | null = null;

  const emit = (type: PullbackEventType, i: number, rally: Rally, depth: number | null, price: number | null) => {
    if (seen.has(type)) return;
    seen.add(type);
    events.push({ date: bars[i].date, type, rallyId: rally.id, close: bars[i].close, depth, atr20: rally.atr20, price });
  };

  for (let i = start; i <= last; i++) {
    endedToday = null;
    const bar = bars[i];

    if (!active) {
      const r = detectRallyEndingAt(bars, i, minPeakIndex);
      if (r) {
        active = makeRally(r, bar.date);
        rallies.push(active);
        seen = new Set();
        // 고점이 창 안의 앞쪽이면(잡은 날 < 고점 다음날) 고점 다음날부터 잡은 날까지를 다시 걸어 사건·종료를 본다.
        // 그 구간 고가는 창 최고가(고점) 이하라 고점 갱신은 일어나지 않는다.
        if (r.peakIndex < i) i = r.peakIndex;
      }
      continue;
    }

    const rally: Rally = active;
    // 1. 사건 — 고점 다음날부터
    if (i > rally.peakIndex) {
      const priorLow = Math.min(...bars.slice(rally.peakIndex + 1, i + 1).map((b) => b.low));
      const depthToday = depthOf(rally, priorLow);
      const fib = fibPrices(rally);
      for (const lv of C.fibLevels) {
        const key = fibKey(lv);
        if (bar.low <= fib[key]) emit(`level_touch_${key}` as PullbackEventType, i, rally, depthToday, fib[key]);
      }
      const prev = bars.slice(rally.peakIndex + 1, i); // 어제까지의 눌림 구간
      if (prev.length > 0) {
        const pbLow = Math.min(...prev.map((b) => b.low));
        const pbHigh = Math.max(...prev.map((b) => b.high));
        const pbVol = avg(prev.map((b) => b.volume));
        const reboundPrice = pbLow + C.reboundAtr * rally.atr20;
        if (bar.close >= reboundPrice && bar.volume >= pbVol * C.reboundVolumeMultiple) {
          emit("rebound", i, rally, depthToday, reboundPrice);
        }
        if (bar.close > pbHigh) emit("rebreak", i, rally, depthToday, pbHigh);
      }
    }

    // 2. 고점 갱신 → 상승 구간 다시 잡기
    if (bar.high > rally.peak) {
      const r = detectRallyEndingAt(bars, i);
      active = r ? makeRally(r, bar.date) : extendPeak(rally, bars, i);
      rallies.push(active);
      seen = new Set();
      continue;
    }

    // 3. 종료 판정
    if (i > rally.peakIndex) {
      const low = Math.min(...bars.slice(rally.peakIndex + 1, i + 1).map((b) => b.low));
      const depth = depthOf(rally, low);
      if (depth > C.brokenAbove) {
        emit("broken", i, rally, depth, null);
        endedToday = { state: "broken", rally };
        active = null;
        minPeakIndex = i + 1;
      } else if (i - rally.peakIndex >= C.expireBars) {
        emit("expired", i, rally, depth, null);
        endedToday = { state: "expired", rally };
        active = null;
        minPeakIndex = i + 1;
      }
    }
  }

  const snapRally = active ?? endedToday?.rally ?? null;
  if (!snapRally) return { rallies, events, snapshot: null };
  return { rallies, events, snapshot: snapshotOf(bars, last, snapRally, endedToday?.state ?? null) };
}

function snapshotOf(bars: Bar[], i: number, r: Rally, ended: WatchState | null): WatchSnapshot {
  const pb = bars.slice(r.peakIndex + 1, i + 1);
  const rallyBars = bars.slice(r.startIndex, r.peakIndex + 1);
  const pbLow = pb.length ? Math.min(...pb.map((b) => b.low)) : null;
  const pbHigh = pb.length ? Math.max(...pb.map((b) => b.high)) : null;
  const depth = pbLow === null ? null : depthOf(r, pbLow);
  const rallyVol = avg(rallyBars.map((b) => b.volume));
  const rallyRange = avg(rallyBars.map((b) => b.high - b.low));
  let state: WatchState;
  if (ended) state = ended;
  else if (i - r.peakIndex <= C.rallyStateDays) state = "rally";
  else if (depth !== null && depth > C.deepFrom) state = "deep";
  else state = "pullback";
  return {
    date: bars[i].date,
    rallyId: r.id,
    state,
    depth,
    fibPrices: fibPrices(r),
    pullbackHigh: pbHigh,
    pullbackLow: pbLow,
    pullbackDays: pb.length,
    volumeVsRally: pb.length && rallyVol > 0 ? avg(pb.map((b) => b.volume)) / rallyVol : null,
    rangeVsRally: pb.length && rallyRange > 0 ? avg(pb.map((b) => b.high - b.low)) / rallyRange : null,
    close: bars[i].close,
  };
}

/** 현재 깊이 다음(더 깊은) 피보나치 선. 다 지났으면 null. */
export function nextFibLevel(snapshot: Pick<WatchSnapshot, "depth" | "fibPrices">): { level: string; price: number } | null {
  const d = snapshot.depth ?? 0;
  for (const lv of C.fibLevels) {
    if (lv > d) return { level: fibKey(lv), price: snapshot.fibPrices[fibKey(lv)] };
  }
  return null;
}

/**
 * 다음 거래일 가격 알림용 트리거 가격(37). 눌림 구간은 오늘 봉까지 — 내일 사건 판정이 쓰는 기준과 같다.
 * 반등 확인가(B) = 눌림 최저가 + reboundAtr × ATR20, 고점 돌파가(peakBreak, 옛 이름 A·재돌파가) = 눌림 최고가. % 는 오늘 종가 대비.
 * peakBreak 는 rebreak 사건의 기준가와 같다(55에서 이름만 바꿈). 거래량 조건(rebound 는 눌림 평균의 1.5배)은 가격에 담기지 않는다.
 */
export function triggerPrices(
  s: { pullbackLow: number | null; pullbackHigh: number | null; close: number },
  atr20: number
): { rebound: number; reboundPct: number; peakBreak: number; peakBreakPct: number } | null {
  if (s.pullbackLow === null || s.pullbackHigh === null || !(s.close > 0) || !(atr20 > 0)) return null;
  const rebound = s.pullbackLow + C.reboundAtr * atr20;
  const peakBreak = s.pullbackHigh;
  return {
    rebound,
    reboundPct: (rebound / s.close - 1) * 100,
    peakBreak,
    peakBreakPct: (peakBreak / s.close - 1) * 100,
  };
}

/**
 * 종가 박스(55). 상승 고점 거래일 +2 거래일부터 기준일까지 stock_trajectory 에 저장된 종가의 최고·최저.
 * 장중 고가·저가가 아니라 종가로 근사한 추정값이다. 구간이 3거래일 미만이면 박스가 없다(형성 중).
 * 구간 거래일(trading_calendar) 중 저장 종가가 빠지거나 불일치한 날이 있으면 박스를 내지 않는다(보류, BoxStatus).
 * 고점 다음날은 뺀다 — 고점 직후 하루의 큰 꼬리가 상단을 정하지 않게 하려는 것이다.
 */
export const PRICE_BOX = {
  startAfterPeakDays: 2,
  minDays: 3,
} as const;

export interface DailyClose {
  date: string; // YYYYMMDD
  close: number;
}

/**
 * 궤적 행 → 거래일별 종가(오름차순). 같은 날 발굴일별 행의 종가가 서로 다르면 그날은 conflicts 로 빼고 closes 에 넣지 않는다.
 * created_at 이 늦은 행이 고친 행이라는 보장이 없어서다(55 리뷰). 빠진 날은 박스에서 "누락"으로 다뤄 판정을 보류한다.
 */
export function closesByDate(rows: { trade_date: string; close: number }[]): { closes: DailyClose[]; conflicts: string[] } {
  const byDate = new Map<string, Set<number>>();
  for (const r of rows) {
    if (!r.trade_date || !(Number(r.close) > 0)) continue;
    if (!byDate.has(r.trade_date)) byDate.set(r.trade_date, new Set());
    byDate.get(r.trade_date)!.add(Number(r.close));
  }
  const closes: DailyClose[] = [];
  const conflicts: string[] = [];
  for (const [date, set] of [...byDate.entries()].sort(([x], [y]) => x.localeCompare(y))) {
    if (set.size > 1) conflicts.push(date);
    else closes.push({ date, close: [...set][0] });
  }
  return { closes, conflicts };
}

/**
 * ok = 상단·하단 있음 / forming = 구간 거래일이 3일 미만(정상적인 부족) /
 * incomplete = 구간 거래일 중 저장 종가가 없거나 불일치한 날이 있음(판정 보류) / unavailable = 달력·종가 조회 실패, 고점일·기준일이 달력에 없음
 */
export type BoxStatus = "ok" | "forming" | "incomplete" | "unavailable";

/** 박스 구간의 거래일(달력 기준, 고점 +2 ~ ref). 고점일이나 기준일이 달력에 없으면 null — 구간을 정할 수 없다. */
function boxDays(calendar: string[], peakDate: string, ref: string): string[] | null {
  const p = calendar.indexOf(peakDate);
  if (p < 0 || !calendar.includes(ref)) return null;
  return calendar.slice(p + PRICE_BOX.startAfterPeakDays).filter((d) => d <= ref);
}

export function priceBox(
  closes: DailyClose[],
  calendar: string[],
  peakDate: string,
  ref: string
): { status: BoxStatus; high: number | null; low: number | null; days: number } {
  const days = boxDays(calendar, peakDate, ref);
  if (!days) return { status: "unavailable", high: null, low: null, days: 0 };
  const byDate = new Map(closes.map((c) => [c.date, c.close]));
  const present = days.filter((d) => byDate.has(d)).map((d) => byDate.get(d)!);
  if (days.length < PRICE_BOX.minDays) return { status: "forming", high: null, low: null, days: present.length };
  if (present.length < days.length) return { status: "incomplete", high: null, low: null, days: present.length };
  return { status: "ok", high: Math.max(...present), low: Math.min(...present), days: present.length };
}

/**
 * 첫 box_break(55): 박스가 전날까지 이미 있을 때(구간 거래일 ≥ 3, 모두 저장 종가 있음) 그날 종가 > 전날까지 박스 상단.
 * 그날 종가는 비교에만 쓰고 그날 박스에는 넣지 않는다. 같은 상승 구간에서 한 번만 — upTo 까지 가장 이른 돌파.
 * 돌파 전에 종가가 빠진(또는 불일치한) 거래일을 만나면 거기서 멈추고 held 를 돌려준다 —
 * 사건은 append-only 라, 빠진 날 때문에 상단을 낮게 잡아 틀린 돌파를 확정하지 않으려는 것이다.
 */
export type BoxBreakResult =
  | { status: "break"; date: string; close: number; boxHigh: number }
  | { status: "none" }
  | { status: "held"; missingDate: string }
  | { status: "unavailable" };

export function firstBoxBreak(closes: DailyClose[], calendar: string[], peakDate: string, upTo: string): BoxBreakResult {
  const days = boxDays(calendar, peakDate, upTo);
  if (!days) return { status: "unavailable" };
  const byDate = new Map(closes.map((c) => [c.date, c.close]));
  let high = -Infinity;
  for (let k = 0; k < days.length; k++) {
    const close = byDate.get(days[k]);
    if (close === undefined) return { status: "held", missingDate: days[k] };
    if (k >= PRICE_BOX.minDays && close > high) return { status: "break", date: days[k], close, boxHigh: high };
    high = Math.max(high, close);
  }
  return { status: "none" };
}

/**
 * 최근 사건 하나(55 리뷰). 지금 상승 구간의 사건과, 지금 구간 고점일 이후에 난 다른 구간 사건(고점을 갱신한 날의
 * rebreak·box_break 는 갱신 전 구간에 붙는다)을 함께 본다. 같은 날이면 아래 순서로 하나를 고른다 — 정렬을 결정적으로.
 */
export const EVENT_PRIORITY: PullbackEventType[] = [
  "broken", "expired", "rebreak", "box_break", "rebound",
  "level_touch_78.6", "level_touch_61.8", "level_touch_50", "level_touch_38.2", "level_touch_23.6",
];

export function pickLatestEvent(
  events: { type: string; date: string; rally_id: string }[],
  current: { rallyId: string; peakDate: string | null }
): { type: string; date: string } | null {
  const rank = (t: string) => {
    const i = EVENT_PRIORITY.indexOf(t as PullbackEventType);
    return i < 0 ? EVENT_PRIORITY.length : i;
  };
  const eligible = events.filter((e) => e.rally_id === current.rallyId || (current.peakDate !== null && e.date >= current.peakDate));
  eligible.sort(
    (a, b) =>
      b.date.localeCompare(a.date) ||
      rank(a.type) - rank(b.type) ||
      Number(b.rally_id === current.rallyId) - Number(a.rally_id === current.rallyId) ||
      a.rally_id.localeCompare(b.rally_id)
  );
  return eligible[0] ? { type: eligible[0].type, date: eligible[0].date } : null;
}

/**
 * 재돌파 대기 표 보조 칸(2026-12-04, 48). 표시·관찰용 사실만 — 판정·사건 기준에는 쓰지 않는다.
 * 손절가 = 박스 하단, 손절 폭 = 박스 상단 대비(55, 옛 기준은 눌림 최저가·A 대비).
 * B 대비 % 도 박스 하단 기준. B ≥ 고점 돌파가면 눌림 폭이 1 ATR 미만이라 B 를 보이지 않는다(옛 규칙 그대로).
 */
export const WATCH_NOTE = {
  wideStopPct: -10, // 박스 상단 대비 손절 폭이 이보다 멀면(더 작으면) "손절 폭 큼"
  longSidewaysDays: 10, // 고점 후 경과 거래일 ≥ 10
  staleCaptureDays: 20, // 마지막 포착 후 경과 거래일 ≥ 20
  fallingSavedDays: 3, // 최근 저장일 3번 연속 종가 하락(직전 저장일 대비) — 저장일 4개가 필요하다
} as const;

// "이미 A 위"는 넣지 않는다 — A(고점 돌파가)가 오늘 봉을 포함한 눌림 구간 최고가라 종가가 A 를 넘을 수 없다(48 확인).
// 박스는 기준일 전날까지(돌파 뒤에는 돌파 전날까지 고정)라 종가가 상단을 넘을 수 있다 — 꼬리표가 아니라 boxBreak·boxBreakUnconfirmed 로 따로 다룬다(57-C)
export type WatchTag = "long_sideways" | "falling" | "stale_capture";

/** 박스가 없으면 null — 손절가를 정할 수 없고, 그 종목은 주의로 간다(watchGroup). */
export function stopLossNote(
  box: { high: number | null; low: number | null },
  triggers: { rebound: number; peakBreak: number } | null
): { price: number; vsBox: number; vsB: number | null; wide: boolean; bHidden: boolean } | null {
  if (box.high === null || box.low === null || !(box.high > 0)) return null;
  const vsBox = (box.low / box.high - 1) * 100;
  const bHidden = !triggers || triggers.rebound >= triggers.peakBreak;
  return {
    price: box.low,
    vsBox,
    vsB: bHidden || !(triggers!.rebound > 0) ? null : (box.low / triggers!.rebound - 1) * 100,
    wide: vsBox < WATCH_NOTE.wideStopPct,
    bHidden,
  };
}

/** closes: 이 종목의 최근 저장일 종가, 오래된 → 최근. 저장일이 빠진 종목은 호출부가 짧게 넘긴다. */
export function watchTags(s: {
  peakDays: number | null;
  captureDays: number | null;
  closes: number[];
}): WatchTag[] {
  const tags: WatchTag[] = [];
  if (s.peakDays !== null && s.peakDays >= WATCH_NOTE.longSidewaysDays) tags.push("long_sideways");
  const n = WATCH_NOTE.fallingSavedDays;
  const tail = s.closes.slice(-(n + 1));
  if (tail.length === n + 1 && tail.every((c, i) => i === 0 || c < tail[i - 1])) tags.push("falling");
  if (s.captureDays !== null && s.captureDays >= WATCH_NOTE.staleCaptureDays) tags.push("stale_capture");
  return tags;
}

/**
 * 재돌파 대기 묶음(49). 표시 순서만 정한다 — 판정·사건 기준과 무관.
 * ready(대기) = 박스 있음(stopLoss 가 있음) 그리고 꼬리표 없음 그리고 손절 폭 큼 아님 그리고 박스 돌파 전. 나머지는 caution(주의).
 * 박스가 없으면(형성 중) 주의다(55). 이 상승 구간에 저장된 box_break 사건이 있으면(57-C, 사건 날 이후) 더는 대기가 아니다 —
 * 주의 맨 앞에 "오늘 박스 돌파" 또는 "돌파 후 N거래일"로 보인다. 박스 안으로 돌아와도 다시 대기가 되지 않는다.
 * 종가가 상단을 넘었는데 사건이 없으면(돌파 확인 안 됨) 돌파는 아니지만 대기에서도 빼 같은 자리에 둔다.
 */
export type WatchGroup = "ready" | "caution";
const CAUTION_ORDER = ["box_break", "falling", "long_sideways", "stale_capture", "wide_stop", "box_forming"] as const;

export function watchGroup(tags: WatchTag[], stopLoss: { wide: boolean } | null, boxBroken = false): WatchGroup {
  return !boxBroken && tags.length === 0 && stopLoss !== null && !stopLoss.wide ? "ready" : "caution";
}

type Sortable = {
  tags: WatchTag[];
  stopLoss: { wide: boolean } | null;
  boxHigh: number | null;
  close: number;
  boxBreak?: { days: number } | null;
  boxBreakUnconfirmed?: boolean;
  prevGroup?: WatchGroup | null;
};

function cautionRank(it: Sortable): number {
  const flags: string[] = [...(it.boxBreak || it.boxBreakUnconfirmed ? ["box_break"] : []), ...it.tags, ...(it.stopLoss?.wide ? ["wide_stop"] : []), ...(it.stopLoss ? [] : ["box_forming"])];
  return Math.min(...flags.map((f) => CAUTION_ORDER.indexOf(f as (typeof CAUTION_ORDER)[number])).filter((i) => i >= 0), CAUTION_ORDER.length);
}

const boxHighPct = (it: Sortable) => (it.boxHigh !== null && it.close > 0 ? (it.boxHigh / it.close - 1) * 100 : Infinity);
const movedFirst = (it: Sortable) => (it.prevGroup === "ready" ? 0 : 1);

/**
 * ready 는 박스 상단까지 % 가 작은 순(55, 옛 기준은 재돌파가). caution 은 전날 대기였다가 넘어온 종목을 먼저(50, 접힌 묶음을 열면 바로 보이게),
 * 그다음 사유 우선순위(박스 돌파 > 하락 지속 > 장기 횡보 > 포착 오래됨 > 손절 폭 큼 > 박스 형성 중), 같으면 박스 상단까지 % 작은 순(박스 없으면 끝).
 */
export function splitWatchGroups<T extends Sortable>(items: T[]): { ready: T[]; caution: T[] } {
  const group = (it: T) => watchGroup(it.tags, it.stopLoss, !!it.boxBreak || !!it.boxBreakUnconfirmed);
  const ready = items.filter((it) => group(it) === "ready").sort((a, b) => boxHighPct(a) - boxHighPct(b));
  const caution = items
    .filter((it) => group(it) === "caution")
    .sort((a, b) => movedFirst(a) - movedFirst(b) || cautionRank(a) - cautionRank(b) || boxHighPct(a) - boxHighPct(b));
  return { ready, caution };
}
