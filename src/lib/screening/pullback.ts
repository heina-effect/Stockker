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
  price: number | null; // 닿은 선·기준 가격(level_touch 는 선 가격, rebound 는 기준가, rebreak 는 눌림 최고가)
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
 * 반등 확인가(B) = 눌림 최저가 + reboundAtr × ATR20, 재돌파가(A) = 눌림 최고가. % 는 오늘 종가 대비.
 * 거래량 조건(rebound 는 눌림 평균의 1.5배)은 가격에 담기지 않는다.
 */
export function triggerPrices(
  s: { pullbackLow: number | null; pullbackHigh: number | null; close: number },
  atr20: number
): { rebound: number; reboundPct: number; rebreak: number; rebreakPct: number } | null {
  if (s.pullbackLow === null || s.pullbackHigh === null || !(s.close > 0) || !(atr20 > 0)) return null;
  const rebound = s.pullbackLow + C.reboundAtr * atr20;
  const rebreak = s.pullbackHigh;
  return {
    rebound,
    reboundPct: (rebound / s.close - 1) * 100,
    rebreak,
    rebreakPct: (rebreak / s.close - 1) * 100,
  };
}

/**
 * 재돌파 대기 표 보조 칸(2026-12-04, 48). 표시·관찰용 사실만 — 판정·사건 기준에는 쓰지 않는다.
 * 손절가 = 눌림 최저가. % 는 A(재돌파가)·B(반등 확인가) 대비. B ≥ A 면 눌림 폭이 1 ATR 미만이라 B 를 보이지 않는다.
 */
export const WATCH_NOTE = {
  wideStopPct: -10, // A 대비 손절 폭이 이보다 멀면(더 작으면) "손절 폭 큼"
  longSidewaysDays: 10, // 고점 후 경과 거래일 ≥ 10
  staleCaptureDays: 20, // 마지막 포착 후 경과 거래일 ≥ 20
  fallingSavedDays: 3, // 최근 저장일 3번 연속 종가 하락(직전 저장일 대비) — 저장일 4개가 필요하다
} as const;

// "이미 A 위"는 넣지 않는다 — A 가 오늘 봉을 포함한 눌림 구간 최고가라 종가가 A 를 넘을 수 없다(48 확인)
export type WatchTag = "long_sideways" | "falling" | "stale_capture";

export function stopLossNote(
  pullbackLow: number | null,
  triggers: { rebound: number; rebreak: number } | null
): { price: number; vsA: number; vsB: number | null; wide: boolean; bHidden: boolean } | null {
  if (pullbackLow === null || !triggers || !(triggers.rebreak > 0)) return null;
  const bHidden = triggers.rebound >= triggers.rebreak;
  const vsA = (pullbackLow / triggers.rebreak - 1) * 100;
  return {
    price: pullbackLow,
    vsA,
    vsB: bHidden || !(triggers.rebound > 0) ? null : (pullbackLow / triggers.rebound - 1) * 100,
    wide: vsA < WATCH_NOTE.wideStopPct,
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
 * ready(대기) = 꼬리표 없음 그리고 손절 폭 큼 아님. 나머지는 caution(주의).
 */
export type WatchGroup = "ready" | "caution";
const CAUTION_ORDER = ["falling", "long_sideways", "stale_capture", "wide_stop"] as const;

export function watchGroup(tags: WatchTag[], stopLoss: { wide: boolean } | null): WatchGroup {
  return tags.length === 0 && !stopLoss?.wide ? "ready" : "caution";
}

type Sortable = {
  tags: WatchTag[];
  stopLoss: { wide: boolean } | null;
  triggers: { rebreakPct: number } | null;
  prevGroup?: WatchGroup | null;
};

function cautionRank(it: Sortable): number {
  const flags: string[] = [...it.tags, ...(it.stopLoss?.wide ? ["wide_stop"] : [])];
  return Math.min(...flags.map((f) => CAUTION_ORDER.indexOf(f as (typeof CAUTION_ORDER)[number])).filter((i) => i >= 0), CAUTION_ORDER.length);
}

const rebreakPct = (it: Sortable) => it.triggers?.rebreakPct ?? Infinity;
const movedFirst = (it: Sortable) => (it.prevGroup === "ready" ? 0 : 1);

/**
 * ready 는 재돌파가까지 % 가 작은 순. caution 은 전날 대기였다가 넘어온 종목을 먼저(50, 접힌 묶음을 열면 바로 보이게),
 * 그다음 꼬리표 우선순위(하락 지속 > 장기 횡보 > 포착 오래됨 > 손절 폭 큼), 같으면 재돌파가까지 % 작은 순.
 */
export function splitWatchGroups<T extends Sortable>(items: T[]): { ready: T[]; caution: T[] } {
  const ready = items.filter((it) => watchGroup(it.tags, it.stopLoss) === "ready").sort((a, b) => rebreakPct(a) - rebreakPct(b));
  const caution = items
    .filter((it) => watchGroup(it.tags, it.stopLoss) === "caution")
    .sort((a, b) => movedFirst(a) - movedFirst(b) || cautionRank(a) - cautionRank(b) || rebreakPct(a) - rebreakPct(b));
  return { ready, caution };
}
