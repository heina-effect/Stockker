import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Supabase 는 가짜. 읽기 외 메서드가 불리면 기록해 실패시킨다. KIS 는 spy, DART 는 fetch 로 가므로 fetch 를 막는다.
const db = vi.hoisted(() => ({ tables: {} as Record<string, any[]>, writes: [] as string[] }));
const kis = vi.hoisted(() => ({ call: vi.fn(), index: vi.fn(), rank: vi.fn() }));
vi.mock("@/server/kis/auth", () => ({ callKisApi: kis.call }));
vi.mock("@/server/kis/rest-client", () => ({ getDomesticIndexDaily: kis.index, getDomesticVolumeRank: kis.rank }));
vi.mock("@/lib/supabase/client", () => ({
  getSupabaseAdmin: () => ({
    from(table: string) {
      let rows = [...(db.tables[table] ?? [])];
      let head = false;
      const write = (m: string) => () => {
        db.writes.push(`${table}.${m}`);
        return q;
      };
      const q: any = {
        select: (_: string, o?: { head?: boolean }) => ((head = !!o?.head), q),
        eq: (c: string, v: string) => ((rows = rows.filter((r) => r[c] === v)), q),
        gte: (c: string, v: string) => ((rows = rows.filter((r) => r[c] >= v)), q),
        lte: (c: string, v: string) => ((rows = rows.filter((r) => r[c] <= v)), q),
        in: (c: string, vs: string[]) => ((rows = rows.filter((r) => vs.includes(r[c]))), q),
        insert: write("insert"),
        update: write("update"),
        upsert: write("upsert"),
        delete: write("delete"),
        maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
        then: (resolve: (v: unknown) => void) => resolve({ data: head ? null : rows, count: rows.length, error: null }),
      };
      return q;
    },
  }),
}));

import { GET } from "./route";

const read = async (qs = "") => {
  const res = await GET(new Request(`http://localhost:3000/api/ops/daily-check${qs}`));
  return { status: res.status, body: await res.json() };
};

describe("GET /api/ops/daily-check", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-01T07:00:00.000Z")); // 12/01 16:00 KST
    db.writes = [];
    db.tables = {
      overnight_screening_records: [{ date: "20261201", created_at: "2026-12-01T06:41:10Z", reduce_weight: true, kosdaq_value: "731.72" }],
      overnight_screening_items: [
        { date: "20261125", classification: "normal" },
        { date: "20261130", classification: "aggressive" },
        { date: "20261201", symbol: "000001", name: "가", classification: "normal", recapture_gap: "1-5", disclosure_status: "ok" },
        { date: "20261201", symbol: "000002", name: "나", classification: "exclude", recapture_gap: "first", disclosure_status: "no_corp_code" },
        { date: "20261201", symbol: "000003", name: "다", classification: "excludedNotice", recapture_gap: null, disclosure_status: null },
      ],
      pullback_watch: [{ date: "20261201" }, { date: "20261201" }, { date: "20261130" }],
      pullback_events: [{ date: "20261201", type: "rebound" }, { date: "20261201", type: "rebound" }, { date: "20261201", type: "broken" }],
      stock_trajectory: [{ trade_date: "20261201" }, { trade_date: "20261130" }],
    };
    global.fetch = vi.fn() as any;
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("읽기만 한다 — 쓰기·KIS·DART(fetch) 를 부르지 않는다", async () => {
    await read();
    expect(db.writes).toEqual([]);
    expect(kis.call).not.toHaveBeenCalled();
    expect(kis.index).not.toHaveBeenCalled();
    expect(kis.rank).not.toHaveBeenCalled();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("기본 날짜는 오늘 KST, 건수만 돌려준다", async () => {
    const { status, body } = await read();
    expect(status).toBe(200);
    expect(body.date).toBe("20261201");
    expect(body.record).toEqual({ saved: true, savedAt: "2026-12-01T06:41:10Z", reduceWeight: true, kosdaqValue: 731.72 });
    expect(body.items.total).toBe(3);
    expect(body.items.byClassification.excludedNotice).toEqual({ rows: 1, disclosuresFilled: 0, disclosuresNull: 1, gapFilled: 0, gapNull: 1 });
    expect(body.items.disclosureStatus).toEqual({ ok: 1, no_corp_code: 1, null: 1 });
    expect(body.items.picks).toEqual([{ symbol: "000001", name: "가", classification: "normal", recaptureGap: "1-5", disclosureStatus: "ok" }]);
    expect(body.observation35A).toMatchObject({ n: 3, normal: 2, aggressive: 1, target: 30 });
    expect(body.pullback).toEqual({ watchRows: 2, events: { rebound: 2, broken: 1 } });
    expect(body.trajectoryRows).toBe(1);
  });

  it.each(["2026-12-01", "20261301", "20260230", "abc"])("날짜 형식이 틀리면 400: %s", async (d) => {
    const { status } = await read(`?date=${d}`);
    expect(status).toBe(400);
  });

  it("데이터 없는 날은 빈 결과", async () => {
    const { status, body } = await read("?date=20261203");
    expect(status).toBe(200);
    expect(body.record).toEqual({ saved: false });
    expect(body.items).toEqual({ total: 0, byClassification: {}, disclosureStatus: {}, recaptureGap: {}, picks: [] });
    expect(body.pullback).toEqual({ watchRows: 0, events: {} });
    expect(body.trajectoryRows).toBe(0);
  });
});
