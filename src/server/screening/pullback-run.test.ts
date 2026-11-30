import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ daily: vi.fn(), upserts: [] as { table: string; rows: any[]; opts: any }[], traj: [] as any[] }));

vi.mock("@/server/kis/rest-client", () => ({ getDomesticStockDailyAdjustedRecent: h.daily }));
vi.mock("@/server/screening/storage", () => ({ formatKSTDateCompact: () => "20260210" }));
vi.mock("@/lib/supabase/client", () => ({
  getSupabaseAdmin: () => ({
    from(table: string) {
      const q: any = {
        select: () => q, lte: () => q, gte: () => q, order: () => q, limit: () => q, eq: () => q, in: () => q,
        upsert: async (rows: any[], opts: any) => (h.upserts.push({ table, rows, opts }), { error: null }),
        then(resolve: (v: unknown) => void) {
          if (table === "stock_trajectory") return resolve({ data: h.traj, error: null });
          if (table === "trading_calendar") return resolve({ data: [{ trade_date: "20260210" }, { trade_date: "20260101" }], error: null });
          return resolve({ data: [{ symbol: "000001", name: "가", date: "20260105" }], error: null });
        },
      };
      return q;
    },
  }),
}));

import { PullbackRunRefused, runPullbackWatch } from "./pullback-run";
import { withSaveRun } from "./save-run-state";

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

// 오늘(20260210) 궤적 행 — kisBars() 의 마지막 봉과 같은 값
const trajToday = (
  over: Partial<Record<"open" | "high" | "low" | "close" | "volume", number>> = {},
  discovery_date = "20260105",
  created_at = "2026-02-10T06:42:00+00:00"
) => ({
  symbol: "000001", discovery_date, created_at, open: 1085, high: 1085, low: 1070, close: 1075, volume: 800, ...over,
});

describe("runPullbackWatch", () => {
  beforeEach(() => {
    h.upserts = [];
    h.daily.mockReset();
    h.daily.mockResolvedValue(kisBars());
    h.traj = [trajToday()];
  });

  it("저장 실행이 진행 중이면 수동 실행은 거절하고, 저장 실행이 이어 부르면 돈다", async () => {
    await withSaveRun(async () => {
      await expect(runPullbackWatch({ now: new Date("2026-02-10T06:42:00Z") })).rejects.toBeInstanceOf(PullbackRunRefused);
      expect(h.daily).not.toHaveBeenCalled();
      const s = await runPullbackWatch({ now: new Date("2026-02-10T06:43:00Z"), afterSave: true });
      expect(s.analyzed).toBe(1);
    });
    h.daily.mockClear();
    await runPullbackWatch({ now: new Date("2026-02-10T06:44:00Z"), dryRun: true }); // 끝나면 풀린다
    expect(h.daily).toHaveBeenCalledTimes(1);
  });

  it("16:05 고정 가드는 없다 — 그날 궤적 행이 있으면 15:44 에도 돈다", async () => {
    const s = await runPullbackWatch({ now: new Date("2026-02-10T06:44:00Z") });
    expect(s.written).not.toBeNull();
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
    // 오늘 봉을 23.6 선(1075.2)에 닿은 뒤 고점(1100)을 넘는 봉으로 바꾼다
    h.traj = [trajToday({ open: 1080, high: 1110, low: 1074, close: 1105, volume: 900 })];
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

  describe("오늘 봉은 stock_trajectory 에서(37)", () => {
    it("KIS 의 오늘 봉(시간외가 섞인 값)은 버리고 궤적 행을 쓴다", async () => {
      const bars = kisBars();
      bars[0] = { ...bars[0], stck_clpr: "1099", stck_hgpr: "1099" }; // KIS 오늘 봉은 다르게
      h.daily.mockResolvedValue(bars);
      const s = await runPullbackWatch({ now: new Date("2026-02-10T07:05:00Z"), dryRun: true });
      expect(s.rows[0].snapshot).toMatchObject({ date: "20260210", close: 1075, pullbackHigh: 1095 });
    });

    it("발굴일이 다른 오늘 행이 여럿이어도 값이 같으면 하나를 쓴다", async () => {
      h.traj = [trajToday({}, "20260105"), trajToday({}, "20260120")];
      const s = await runPullbackWatch({ now: new Date("2026-02-10T07:05:00Z"), dryRun: true });
      expect(s.analyzed).toBe(1);
      expect(s.todayBarMismatch).toEqual([]);
      expect(s.todayBarVolumeDiff).toEqual([]);
    });

    it("거래량만 다르면 가장 늦게 기록된 행의 거래량으로 계산하고 todayBarVolumeDiff 에 남긴다(38)", async () => {
      // 그날 발굴 day0 행(15:41)은 거래량이 적고, 궤적 갱신 행(15:42)이 늦다 — 늦은 행을 일부러 앞에 둔다
      h.traj = [
        trajToday({ volume: 900 }, "20260105", "2026-02-10T06:42:10+00:00"),
        trajToday({ volume: 850 }, "20260210", "2026-02-10T06:41:14+00:00"),
      ];
      const s = await runPullbackWatch({ now: new Date("2026-02-10T07:05:00Z"), dryRun: true });
      expect(s.analyzed).toBe(1);
      expect(s.todayBarMismatch).toEqual([]);
      expect(s.todayBarVolumeDiff).toEqual([expect.objectContaining({ symbol: "000001", used: 900 })]);
      expect(s.todayBarVolumeDiff[0].variants).toHaveLength(2);
    });

    it("종가가 다르면 그 종목은 건너뛰고 보고한다", async () => {
      h.traj = [trajToday({}, "20260105"), trajToday({ close: 1076 }, "20260120")];
      const s = await runPullbackWatch({ now: new Date("2026-02-10T07:05:00Z") });
      expect(s.analyzed).toBe(0);
      expect(s.kisCalls).toBe(0);
      expect(s.todayBarMismatch.map((m) => m.symbol)).toEqual(["000001"]);
      expect(h.upserts).toHaveLength(0);
    });

    it("그 종목의 오늘 궤적 행만 없으면 계산하지 않고 '오늘 봉 없음'으로 센다(KIS 로 채우지 않는다)", async () => {
      h.traj = [{ ...trajToday(), symbol: "000002" }]; // 다른 종목의 오늘 행은 있다
      const s = await runPullbackWatch({ now: new Date("2026-02-10T07:05:00Z") });
      expect(s.todayBarMissing).toEqual(["000001"]);
      expect(s.analyzed).toBe(0);
      expect(h.daily).not.toHaveBeenCalled();
    });

    it("그날 궤적 행이 하나도 없으면 실행을 거절한다(저장 전·휴장일)", async () => {
      h.traj = [];
      await expect(runPullbackWatch({ now: new Date("2026-02-10T07:05:00Z") })).rejects.toBeInstanceOf(PullbackRunRefused);
      expect(h.daily).not.toHaveBeenCalled();
      expect(h.upserts).toHaveLength(0);
    });
  });
});
