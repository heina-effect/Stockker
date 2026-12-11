import { beforeEach, describe, expect, it, vi } from "vitest";

// B트랙(전체 관찰 칸반) 특성 테스트(59-B). 지금 코드의 동작을 그대로 고정한다 — 프로덕션 코드는 바꾸지 않는다.
// 사이클 분리(30거래일 초과 재등장이면 새 사이클), 단계(0~10 primary · 11~30 secondary · 31~ ended),
// 칸반 판정(판단 대기·약세 전환·강세 지속·혼조), 거래일 달력이 비었을 때의 폴백.
const db = vi.hoisted(() => ({ tables: {} as Record<string, any[]>, calendar: [] as string[] }));

vi.mock("@/lib/supabase/client", () => ({
  getSupabaseAdmin: () => ({
    from(table: string) {
      const filters: ((row: any) => boolean)[] = [];
      let window: [number, number] = [0, 999];
      const q: any = {
        select: () => q,
        eq: (col: string, v: unknown) => (filters.push((r) => r[col] === v), q),
        in: (col: string, list: unknown[]) => (filters.push((r) => list.includes(r[col])), q),
        gte: (col: string, v: string) => (filters.push((r) => r[col] >= v), q),
        order: () => q,
        range: (from: number, to: number) => ((window = [from, to]), q),
        then(resolve: (v: unknown) => void) {
          const rows = (db.tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
          resolve({ data: rows.slice(window[0], window[1] + 1), error: null });
        },
      };
      return q;
    },
  }),
}));
vi.mock("@/server/screening/storage", () => ({ formatKSTDateCompact: () => "20261106" }));
vi.mock("@/server/screening/trading-calendar", () => ({
  getTradingDaysBetween: async (from: string, to: string) => db.calendar.filter((d) => d >= from && d <= to),
}));

import { GET } from "./route";

// 2026-07-01 ~ 2026-11-06 평일(휴일 없음으로 둔다). CAL[i] = i번째 거래일
const CAL: string[] = [];
for (let t = Date.UTC(2026, 6, 1); t <= Date.UTC(2026, 10, 6); t += 864e5) {
  const d = new Date(t);
  if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) CAL.push(d.toISOString().slice(0, 10).replace(/-/g, ""));
}
const TODAY = CAL.length - 1; // 20261106
const at = (i: number) => CAL[i];

const capture = (symbol: string, i: number, entry_close: number) => ({ symbol, name: `종목${symbol}`, date: at(i), entry_close });
/** from 번째 거래일부터 closes 를 하루씩 저장 */
const closes = (symbol: string, from: number, cs: number[]) => cs.map((close, k) => ({ symbol, trade_date: at(from + k), close }));

async function items() {
  const res = await GET();
  const body = await res.json();
  expect(res.status).toBe(200);
  return body as { items: any[]; summary: any; stageCounts: any };
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  db.calendar = CAL;
  db.tables = { overnight_screening_items: [], stock_trajectory: [], trajectory_favorites: [], quant_signal_judgments: [], a_track_legacy_snapshot_20261106: [] };
});

describe("B트랙 사이클 분리 — 현재 사이클 시작일부터 재등장까지 30거래일 초과면 새 사이클", () => {
  it.each([
    [30, 1], // 시작일 포함 31개 거래일 = 경과 30 → 같은 사이클
    [31, 2], // 경과 31 → 새 사이클
  ])("재등장 경과 %i거래일 → 사이클 %i", async (gap, cycleNumber) => {
    const s = TODAY - 40;
    db.tables.overnight_screening_items = [capture("000001", s, 1000), capture("000001", s + gap, 2000)];
    db.tables.stock_trajectory = closes("000001", s, Array(41).fill(1000));
    const [it] = (await items()).items;
    expect({ cycleNumber: it.cycleNumber, discoveryDate: it.discoveryDate, entryClose: it.entryClose, captureDates: it.captureDates, priorCycleEntryDates: it.priorCycleEntryDates }).toEqual(
      cycleNumber === 1
        ? { cycleNumber: 1, discoveryDate: at(s), entryClose: 1000, captureDates: [at(s), at(s + 30)], priorCycleEntryDates: [] }
        : { cycleNumber: 2, discoveryDate: at(s + 31), entryClose: 2000, captureDates: [at(s + 31)], priorCycleEntryDates: [at(s)] }
    );
  });

  it("경과는 첫 포착이 아니라 현재 사이클 시작일 기준 — 같은 사이클 안 재등장은 시작일을 옮기지 않는다", async () => {
    const s = TODAY - 64;
    // s+20(같은 사이클), s+40(시작일 s 부터 40 → 새 사이클), s+64(새 시작 s+40 부터 24 → 같은 사이클)
    db.tables.overnight_screening_items = [capture("000001", s, 1000), capture("000001", s + 20, 1100), capture("000001", s + 40, 1200), capture("000001", s + 64, 1300)];
    db.tables.stock_trajectory = closes("000001", s, Array(65).fill(1200));
    const [it] = (await items()).items;
    expect({ cycleNumber: it.cycleNumber, discoveryDate: it.discoveryDate, entryClose: it.entryClose, captureDates: it.captureDates, priorCycleEntryDates: it.priorCycleEntryDates, daysAfter: it.daysAfter }).toEqual({
      cycleNumber: 2, discoveryDate: at(s + 40), entryClose: 1200, captureDates: [at(s + 40), at(s + 64)], priorCycleEntryDates: [at(s)], daysAfter: 24,
    });
  });
});

describe("B트랙 단계 — 경과 거래일 0~10 primary, 11~30 secondary, 31~ ended", () => {
  it("경과 10·11·30·31 경계와 요약은 primary 만 센다", async () => {
    const days = { "000010": 10, "000011": 11, "000030": 30, "000031": 31 };
    for (const [sym, d] of Object.entries(days)) {
      db.tables.overnight_screening_items.push(capture(sym, TODAY - d, 1000));
      db.tables.stock_trajectory.push(...closes(sym, TODAY - d, Array(d + 1).fill(1000)));
    }
    const body = await items();
    const bySym = Object.fromEntries(body.items.map((i) => [i.symbol, { daysAfter: i.daysAfter, stage: i.stage }]));
    expect(bySym).toEqual({
      "000010": { daysAfter: 10, stage: "primary" },
      "000011": { daysAfter: 11, stage: "secondary" },
      "000030": { daysAfter: 30, stage: "secondary" },
      "000031": { daysAfter: 31, stage: "ended" },
    });
    expect(body.stageCounts).toEqual({ primary: 1, secondary: 2, ended: 1 });
    expect(body.summary).toEqual({ total: 1, stopLoss: 0, hold: 0, watching: 0, corporateActionExcluded: 0 });
  });

  it("경과일은 오늘이 아니라 마지막 저장 종가 날짜까지 센다 — 궤적이 멈추면 경과도 멈춘다", async () => {
    db.tables.overnight_screening_items = [capture("000001", TODAY - 20, 1000)];
    db.tables.stock_trajectory = closes("000001", TODAY - 20, Array(6).fill(1000)); // TODAY-15 까지만
    const [it] = (await items()).items;
    expect({ daysAfter: it.daysAfter, stage: it.stage }).toEqual({ daysAfter: 5, stage: "primary" });
  });
});

describe("B트랙 칸반 판정 — 판단 대기(watching)·약세 전환(stopLoss)·강세 지속(hold)·혼조(neutral)", () => {
  // 진입 10,000원. 경과 d 일째 마지막 종가 last
  const run = async (cases: Record<string, [number, number]>) => {
    for (const [sym, [d, last]] of Object.entries(cases)) {
      db.tables.overnight_screening_items.push(capture(sym, TODAY - d, 10000));
      db.tables.stock_trajectory.push(...closes(sym, TODAY - d, [...Array(d).fill(10000), last]));
    }
    const body = await items();
    return { body, verdicts: Object.fromEntries(body.items.map((i) => [i.symbol, [i.returnPct, i.verdict]])) };
  };

  it("경과 2거래일부터 판정, 경계 ±10% 포함", async () => {
    const { body, verdicts } = await run({
      "000001": [1, 8000], // 경과 1: −20% 여도 판단 대기
      "000002": [2, 9000], // 경과 2, −10.00% → 약세 전환
      "000003": [2, 9001], // −9.99% → 혼조
      "000004": [2, 11000], // +10.00% → 강세 지속
      "000005": [2, 10999], // +9.99% → 혼조
      "000006": [0, 5000], // 포착 당일: 판단 대기
    });
    expect(verdicts).toEqual({
      "000001": [-20, "watching"],
      "000002": [-10, "stopLoss"],
      "000003": [-9.99, "neutral"],
      "000004": [10, "hold"],
      "000005": [9.99, "neutral"],
      "000006": [-50, "watching"],
    });
    // 정렬: 약세 전환 → 강세 지속 → 혼조 → 판단 대기, 같으면 포착일 최근 순
    expect(body.items.map((i: any) => i.symbol)).toEqual(["000002", "000004", "000003", "000005", "000006", "000001"]);
    expect(body.summary).toEqual({ total: 6, stopLoss: 1, hold: 1, watching: 2, corporateActionExcluded: 0 });
  });

  it("약세 전환은 수익률을 toFixed(2) 로 반올림한 뒤 비교한다 — −9.996% 는 −10.00 으로 약세 전환, −9.995% 는 부동소수 때문에 −9.99 로 혼조", async () => {
    const { verdicts } = await run({ "000001": [2, 9000.4], "000002": [2, 9000.5] });
    expect(verdicts).toEqual({ "000001": [-10, "stopLoss"], "000002": [-9.99, "neutral"] });
  });

  it("비율 미확인 자본변동이 구간에 끼면 수익률·판정이 없다 — −20% 여도 약세 전환이 아니고 요약에서 빠진다", async () => {
    // 207940 은 2026-10-02 비율 미확인 자본변동(corporate-actions.ts)
    const s = CAL.indexOf("20260930");
    db.tables.overnight_screening_items = [capture("207940", s, 10000)];
    db.tables.stock_trajectory = closes("207940", s, [10000, 10000, 10000, 8000]);
    const body = await items();
    const [it] = body.items;
    expect({ returnPct: it.returnPct, verdict: it.verdict, corporateAction: it.corporateAction?.date }).toEqual({ returnPct: null, verdict: null, corporateAction: "20261002" });
    expect(body.summary.corporateActionExcluded).toBe(1);
  });

  it("약세 전환은 현재 사이클 진입가 기준 — 이전 사이클 진입가가 높아도 새 사이클에서 −10% 가 아니면 아니다", async () => {
    const s = TODAY - 40;
    db.tables.overnight_screening_items = [capture("000001", s, 20000), capture("000001", s + 35, 10000)];
    db.tables.stock_trajectory = closes("000001", s, [...Array(40).fill(10000), 9500]);
    const [it] = (await items()).items;
    expect({ cycleNumber: it.cycleNumber, daysAfter: it.daysAfter, returnPct: it.returnPct, verdict: it.verdict }).toEqual({ cycleNumber: 2, daysAfter: 5, returnPct: -5, verdict: "neutral" });
  });

  it("포착가가 0 이하이거나 현재 사이클 이후 저장 종가가 없으면 목록에 없다", async () => {
    db.tables.overnight_screening_items = [capture("000001", TODAY - 3, 0), capture("000002", TODAY - 3, 10000)];
    db.tables.stock_trajectory = closes("000002", TODAY - 10, [9000]); // 포착일 전 종가만
    expect((await items()).items).toEqual([]);
  });
});

describe("B트랙 거래일 달력 폴백 — 달력이 비면", () => {
  it("경과일은 저장된 종가 행 수 − 1, 사이클 간격은 0 으로 보아 재등장해도 리셋하지 않는다", async () => {
    db.calendar = [];
    const s = TODAY - 60;
    db.tables.overnight_screening_items = [capture("000001", s, 10000), capture("000001", s + 50, 12000)];
    // 저장 행은 띄엄띄엄 4개뿐 — 달력이 없으니 경과는 3
    db.tables.stock_trajectory = [...closes("000001", s, [10000]), ...closes("000001", s + 10, [10000]), ...closes("000001", s + 30, [10000]), ...closes("000001", s + 60, [8000])];
    const [it] = (await items()).items;
    expect({ cycleNumber: it.cycleNumber, captureDates: it.captureDates, daysAfter: it.daysAfter, stage: it.stage, returnPct: it.returnPct, verdict: it.verdict }).toEqual({
      cycleNumber: 1, captureDates: [at(s), at(s + 50)], daysAfter: 3, stage: "primary", returnPct: -20, verdict: "stopLoss",
    });
  });
});
