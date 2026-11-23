import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ daily: vi.fn(), upserts: [] as { table: string; rows: any[]; opts: any }[] }));

vi.mock("@/server/kis/rest-client", () => ({ getDomesticStockDailyAdjustedRecent: h.daily }));
vi.mock("@/server/screening/storage", () => ({ formatKSTDateCompact: () => "20260210" }));
vi.mock("@/lib/supabase/client", () => ({
  getSupabaseAdmin: () => ({
    from(table: string) {
      const q: any = {
        select: () => q, lte: () => q, gte: () => q, order: () => q, limit: () => q,
        upsert: async (rows: any[], opts: any) => (h.upserts.push({ table, rows, opts }), { error: null }),
        then(resolve: (v: unknown) => void) {
          if (table === "trading_calendar") return resolve({ data: [{ trade_date: "20260210" }, { trade_date: "20260101" }], error: null });
          return resolve({ data: [{ symbol: "000001", name: "가", date: "20260105" }], error: null });
        },
      };
      return q;
    },
  }),
}));

import { kstHHMM, PullbackRunRefused, runPullbackWatch } from "./pullback-run";

// 30봉 기반(ATR 10) + 3봉 상승 + 눌림 2봉, 마지막 봉(20260210)이 23.6 선에 처음 닿는다
function kisBars() {
  const rows: any[] = [];
  const add = (o: number, hi: number, lo: number, c: number, v: number) => rows.push({ o, hi, lo, c, v });
  for (let i = 0; i < 30; i++) add(1000, 1005, 995, 1000, 1000);
  add(1000, 1040, 995, 1035, 2000);
  add(1035, 1070, 1030, 1065, 2000);
  add(1065, 1100, 1060, 1095, 2000);
  add(1090, 1095, 1080, 1085, 800);
  add(1085, 1085, 1070, 1075, 800);
  const start = Date.UTC(2026, 0, 1);
  const dates = rows.map((_, i) => new Date(start + (i - rows.length + 1) * 864e5 + (Date.UTC(2026, 1, 10) - start)).toISOString().slice(0, 10).replace(/-/g, ""));
  // KIS 는 최신순
  return rows.map((r, i) => ({ stck_bsop_date: dates[i], stck_oprc: String(r.o), stck_hgpr: String(r.hi), stck_lwpr: String(r.lo), stck_clpr: String(r.c), acml_vol: String(r.v) })).reverse();
}

describe("runPullbackWatch", () => {
  beforeEach(() => {
    h.upserts = [];
    h.daily.mockResolvedValue(kisBars());
  });

  it("KST 16:05 전에는 돌지 않는다", async () => {
    expect(kstHHMM(new Date("2026-02-10T07:04:00Z"))).toBe(1604);
    await expect(runPullbackWatch({ now: new Date("2026-02-10T07:04:00Z") })).rejects.toBeInstanceOf(PullbackRunRefused);
    expect(h.daily).not.toHaveBeenCalled();
  });

  it("16:05 이후 실행: 종목당 KIS 1회, 그날 사건만 넣고 사건은 ON CONFLICT DO NOTHING", async () => {
    const s = await runPullbackWatch({ now: new Date("2026-02-10T07:05:00Z") });
    expect(s.kisCalls).toBe(1);
    expect(s.watchByState.pullback).toBe(1);
    expect(s.todayEvents).toEqual({ "level_touch_23.6": 1 });
    const ev = h.upserts.find((u) => u.table === "pullback_events")!;
    expect(ev.opts).toMatchObject({ onConflict: "symbol,rally_id,type", ignoreDuplicates: true });
    expect(ev.rows).toEqual([expect.objectContaining({ symbol: "000001", type: "level_touch_23.6", date: "20260210", atr20: 10 })]);
    const watch = h.upserts.find((u) => u.table === "pullback_watch")!;
    expect(watch.rows[0]).toMatchObject({ date: "20260210", state: "pullback", last_capture_date: "20260105", pullback_high: 1095 });
    expect(s.written).toEqual({ watch: 1, rallies: 1, events: 1 });
  });

  it("고점을 갱신한 날의 사건이 가리키는 갱신 전 상승 구간도 저장한다", async () => {
    const bars = kisBars(); // 최신순
    // 마지막 봉을 23.6 선(1075.2)에 닿은 뒤 고점(1100)을 넘는 봉으로 바꾼다
    bars[0] = { ...bars[0], stck_oprc: "1080", stck_hgpr: "1110", stck_lwpr: "1074", stck_clpr: "1105", acml_vol: "900" };
    h.daily.mockResolvedValue(bars);
    await runPullbackWatch({ now: new Date("2026-02-10T07:05:00Z") });
    const ev = h.upserts.find((u) => u.table === "pullback_events")!.rows;
    const rallies = h.upserts.find((u) => u.table === "pullback_rallies")!.rows.map((r: any) => r.rally_id);
    expect(ev.length).toBeGreaterThan(0);
    for (const e of ev) expect(rallies).toContain(e.rally_id);
    expect(new Set(rallies).size).toBe(2); // 갱신 전 구간 + 갱신 후(스냅샷) 구간
  });

  it("dryRun 이면 쓰지 않는다", async () => {
    const s = await runPullbackWatch({ now: new Date("2026-02-10T08:00:00Z"), dryRun: true });
    expect(h.upserts).toHaveLength(0);
    expect(s.written).toBeNull();
    expect(s.todayEvents).toEqual({ "level_touch_23.6": 1 });
  });
});
