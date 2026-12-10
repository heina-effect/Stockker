import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  daily: vi.fn(),
  upserts: [] as { table: string; rows: any[]; opts: any }[],
  traj: [] as any[],
  cal: [] as string[], // trading_calendar, 최신순
  rejectBoxBreak: false, // 022 미적용 흉내 — box_break 행이 든 upsert 를 CHECK 위반으로 거절
  existingBoxBreak: [] as { symbol: string; rally_id: string }[], // pullback_events 의 기존 box_break 행
  failCloses: false, // 박스용 종가 조회(range 를 쓰는 stock_trajectory 조회) 실패 흉내
  pk: new Set<string>(), // 이미 있는 행(PK) — ignoreDuplicates 흉내: 있으면 삽입하지 않고 RETURNING 에도 없다
  ledger: [] as any[], // box-break-ledger 읽기 결과
  ledgerAppended: [] as any[],
}));

vi.mock("@/server/screening/box-break-ledger", () => ({
  readLedger: async () => ({ entries: h.ledger, error: null }),
  appendLedger: async (entries: any[]) => (h.ledgerAppended.push(...entries), null),
}));

vi.mock("@/server/kis/rest-client", () => ({ getDomesticStockDailyAdjustedRecent: h.daily }));
vi.mock("@/server/screening/storage", () => ({ formatKSTDateCompact: () => "20260210" }));
vi.mock("@/lib/supabase/client", () => ({
  getSupabaseAdmin: () => ({
    from(table: string) {
      let tradeDate: string | null = null;
      let ranged = false;
      const q: any = {
        select: () => q, lte: () => q, gte: () => q, order: () => q, limit: () => q, in: () => q, range: () => ((ranged = true), q),
        eq: (c: string, v: string) => (c === "trade_date" && (tradeDate = v), q),
        upsert: (rows: any[], opts: any) => {
          const run = () => {
            if (h.rejectBoxBreak && rows.some((r) => r.type === "box_break")) {
              return { data: null, error: { code: "23514", message: 'new row violates check constraint "pullback_events_type_check"' } };
            }
            h.upserts.push({ table, rows, opts });
            if (!opts?.ignoreDuplicates) return { data: rows, error: null };
            const keyOf = (r: any) => `${table}|` + String(opts.onConflict).split(",").map((c: string) => r[c]).join("|");
            const fresh = rows.filter((r) => !h.pk.has(keyOf(r)));
            for (const r of fresh) h.pk.add(keyOf(r));
            return { data: fresh, error: null };
          };
          return { select: async () => run(), then: (resolve: (v: unknown) => void) => resolve(run()) };
        },
        then(resolve: (v: unknown) => void) {
          if (table === "stock_trajectory" && ranged && h.failCloses) return resolve({ data: null, error: { message: "timeout" } });
          if (table === "stock_trajectory") return resolve({ data: h.traj.filter((r) => !tradeDate || r.trade_date === tradeDate), error: null });
          if (table === "pullback_events") return resolve({ data: h.existingBoxBreak, error: null });
          if (table === "trading_calendar") return resolve({ data: h.cal.map((d) => ({ trade_date: d })), error: null });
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
  symbol: "000001", discovery_date, created_at, trade_date: "20260210", open: 1085, high: 1085, low: 1070, close: 1075, volume: 800, ...over,
});

describe("runPullbackWatch", () => {
  beforeEach(() => {
    h.upserts = [];
    h.daily.mockReset();
    h.daily.mockResolvedValue(kisBars());
    h.traj = [trajToday()];
    h.cal = ["20260210", "20260101"];
    h.rejectBoxBreak = false;
    h.existingBoxBreak = [];
    h.failCloses = false;
    h.pk = new Set();
    h.ledger = [];
    h.ledgerAppended = [];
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

  describe("box_break(55) — 박스는 stock_trajectory 저장 종가", () => {
    // 기반 30봉(ATR 10) + 3봉 상승(고점 1100, 인덱스 32) + 눌림 봉들. 마지막 봉이 오늘(20260210)
    // 눌림 봉의 고가는 1090 이하라 고점 갱신·rebreak 가 없고, 거래량이 같아 rebound 도 없다
    const dates = (n: number) => Array.from({ length: n }, (_, i) => new Date(Date.UTC(2026, 1, 10) - (n - 1 - i) * 864e5).toISOString().slice(0, 10).replace(/-/g, ""));
    function setup(pbCloses: number[]) {
      const rows: any[] = [];
      const add = (o: number, hi: number, lo: number, c: number, v: number) => rows.push({ o, hi, lo, c, v });
      for (let i = 0; i < 30; i++) add(1000, 1005, 995, 1000, 1000);
      add(1000, 1040, 995, 1035, 2000);
      add(1035, 1070, 1030, 1065, 2000);
      add(1065, 1100, 1060, 1095, 2000);
      for (const c of pbCloses) add(c, 1090, 1065, c, 800);
      const ds = dates(rows.length);
      h.daily.mockResolvedValue(rows.map((r, i) => ({ stck_bsop_date: ds[i], stck_oprc: String(r.o), stck_hgpr: String(r.hi), stck_lwpr: String(r.lo), stck_clpr: String(r.c), acml_vol: String(r.v) })).reverse());
      const peak = 32;
      h.cal = ds.slice(peak - 5).reverse();
      // 궤적 저장 종가: 고점 다음날부터 오늘까지(오늘 행은 오늘 봉과 같다)
      h.traj = pbCloses.map((c, k) => ({
        symbol: "000001", discovery_date: "20260105", created_at: `${ds[peak + 1 + k]}T06:42:00Z`, trade_date: ds[peak + 1 + k],
        open: c, high: 1090, low: 1065, close: c, volume: 800,
      }));
      return ds;
    }
    const at = "2026-02-10T07:05:00Z";

    it("P+2~P+4 박스(1080/1070)가 어제까지 있고 오늘 종가 1082 > 1080 이면 box_break, 다른 사건과 따로 넣는다", async () => {
      setup([1085, 1080, 1070, 1075, 1082]); // P+1 1085 는 박스에 넣지 않는다
      const s = await runPullbackWatch({ now: new Date(at) });
      expect(s.todayEvents.box_break).toBe(1);
      expect(s.todayEvents.rebreak).toBeUndefined();
      const ev = h.upserts.filter((u) => u.table === "pullback_events");
      expect(ev.at(-1)!.rows).toEqual([expect.objectContaining({ type: "box_break", date: "20260210", close: 1082, price: 1080, atr20: 10 })]);
      expect(ev.at(-1)!.opts).toMatchObject({ onConflict: "symbol,rally_id,type", ignoreDuplicates: true });
      const rallies = h.upserts.find((u) => u.table === "pullback_rallies")!.rows.map((r: any) => r.rally_id);
      expect(rallies).toContain(ev.at(-1)!.rows[0].rally_id);
      expect(s.boxBreak).toEqual({ error: null, held: [], conflicts: [], recovered: [], unconfirmed: [] });
      expect(s.ok).toBe(true);
    });

    it("박스가 오늘 처음 3일이 되는 날(P+4)은 오늘 종가가 높아도 box_break 가 아니다", async () => {
      setup([1085, 1080, 1070, 1088]);
      const s = await runPullbackWatch({ now: new Date(at), dryRun: true });
      expect(s.todayEvents.box_break).toBeUndefined();
    });

    it("전날까지 상단과 같은 종가는 아니다", async () => {
      setup([1085, 1080, 1070, 1075, 1080]);
      const s = await runPullbackWatch({ now: new Date(at), dryRun: true });
      expect(s.todayEvents.box_break).toBeUndefined();
    });

    it("어제 이미 돌파했으면 오늘 다시 남기지 않는다", async () => {
      setup([1085, 1080, 1070, 1075, 1082, 1086]);
      const s = await runPullbackWatch({ now: new Date(at), dryRun: true });
      expect(s.todayEvents.box_break).toBeUndefined();
    });

    it("022 미적용(CHECK 위반)이면 box_break 만 실패 — 부분 실패로 ok=false, 다른 사건·스냅샷은 저장된다", async () => {
      setup([1085, 1080, 1070, 1075, 1082]);
      h.rejectBoxBreak = true;
      const s = await runPullbackWatch({ now: new Date(at) });
      expect(s.ok).toBe(false);
      expect(s.writeError).toBeNull();
      expect(s.boxBreak.error).toContain("23514");
      expect(h.upserts.some((u) => u.table === "pullback_watch")).toBe(true);
      expect(h.upserts.filter((u) => u.table === "pullback_events").flatMap((u) => u.rows).some((r) => r.type === "box_break")).toBe(false);
      expect(s.written!.events).toBe(h.upserts.filter((u) => u.table === "pullback_events").flatMap((u) => u.rows).length);
    });
  
    // 어제(P+5) 돌파, 오늘은 두 번째 — 오늘 사건은 없고 재처리 대상만 남는 상황
    const recoveryCase = async () => {
      const ds = setup([1085, 1080, 1070, 1075, 1082, 1086]);
      const yesterday = ds.at(-2)!;
      const dry = await runPullbackWatch({ now: new Date(at), dryRun: true, boxBreakRecoveryFrom: yesterday });
      return { yesterday, rallyId: dry.rows[0].snapshot!.rallyId };
    };
    const boxInserted = () => h.upserts.filter((u) => u.table === "pullback_events").flatMap((u) => u.rows).filter((r) => r.type === "box_break");

    it("재처리 근거가 없으면(실패·보류 기록 없음) 지난 돌파를 넣지 않고 unconfirmed 로만 보고한다", async () => {
      const { yesterday } = await recoveryCase();
      const s = await runPullbackWatch({ now: new Date(at), boxBreakRecoveryFrom: yesterday });
      expect(s.boxBreak.recovered).toEqual([]);
      expect(s.boxBreak.unconfirmed).toEqual([{ symbol: "000001", date: yesterday }]);
      expect(boxInserted()).toEqual([]);
    });

    it("그날 그 구간을 보류했다는 장부 기록(held, 보류일 ≥ 돌파일)이 있으면 그 날짜로 넣고 실제 삽입 수만 센다", async () => {
      const { yesterday, rallyId } = await recoveryCase();
      h.ledger = [{ kind: "held", runDate: yesterday, symbol: "000001", rallyId }];
      const s = await runPullbackWatch({ now: new Date(at), boxBreakRecoveryFrom: yesterday });
      expect(s.boxBreak.recovered).toEqual([{ symbol: "000001", date: yesterday, source: "held" }]);
      expect(boxInserted()).toEqual([expect.objectContaining({ date: yesterday, close: 1082, price: 1080, rally_id: rallyId })]);
      const rallies = h.upserts.find((u) => u.table === "pullback_rallies")!.rows.map((r: any) => r.rally_id);
      expect(rallies).toContain(rallyId);
      // 같은 실행을 다시 하면 DB 에 이미 있으니(기존 행 조회) 다시 넣지 않는다
      h.upserts = [];
      h.existingBoxBreak = [{ symbol: "000001", rally_id: rallyId }];
      const again = await runPullbackWatch({ now: new Date(at), boxBreakRecoveryFrom: yesterday });
      expect(again.boxBreak.recovered).toEqual([]);
      expect(again.boxBreak.unconfirmed).toEqual([]);
      expect(boxInserted()).toEqual([]);
    });

    it("보류일이 돌파일보다 앞이면 근거가 아니다 — 그 보류가 이 돌파를 가렸다고 볼 수 없다", async () => {
      const { yesterday, rallyId } = await recoveryCase();
      h.ledger = [{ kind: "held", runDate: "20260101", symbol: "000001", rallyId }];
      const s = await runPullbackWatch({ now: new Date(at), boxBreakRecoveryFrom: yesterday });
      expect(s.boxBreak.recovered).toEqual([]);
      expect(s.boxBreak.unconfirmed).toHaveLength(1);
    });

    it("돌파일에 판정 전체를 건너뛴 기록(skipped)이 있으면 넣는다", async () => {
      const { yesterday } = await recoveryCase();
      h.ledger = [{ kind: "skipped", runDate: yesterday }];
      const s = await runPullbackWatch({ now: new Date(at), boxBreakRecoveryFrom: yesterday });
      expect(s.boxBreak.recovered).toEqual([{ symbol: "000001", date: yesterday, source: "skipped" }]);
    });

    it("재처리 시작일보다 앞선 돌파는 근거가 있어도 넣지 않는다(첫 실행 소급 방지)", async () => {
      const { yesterday, rallyId } = await recoveryCase();
      h.ledger = [{ kind: "held", runDate: yesterday, symbol: "000001", rallyId }];
      const s = await runPullbackWatch({ now: new Date(at) }); // 기본 시작일 20261208 > 2026-02
      expect(s.boxBreak.recovered).toEqual([]);
      expect(boxInserted()).toEqual([]);
    });

    it("거절된 box_break 는 행 그대로 장부에 남기고, 다음 실행은 구간이 갱신·종료됐거나 포착 창 밖이어도 그 행을 다시 넣는다", async () => {
      setup([1085, 1080, 1070, 1075, 1082]);
      h.rejectBoxBreak = true;
      const first = await runPullbackWatch({ now: new Date(at), boxBreakRecoveryFrom: "20260101" });
      expect(first.ok).toBe(false);
      expect(h.ledgerAppended).toEqual([
        { kind: "write_failed", runDate: "20260210", row: expect.objectContaining({ symbol: "000001", type: "box_break", date: "20260210", close: 1082, price: 1080 }) },
      ]);
      expect(h.ledgerAppended[0].row).not.toHaveProperty("run_at");

      // 022 적용 뒤 다른 날: 장부의 행(다른 구간, 포착 창 밖 종목 포함)을 그대로 넣는다
      h.rejectBoxBreak = false;
      h.upserts = [];
      h.ledger = [
        ...h.ledgerAppended,
        { kind: "write_failed", runDate: "20260105", row: { symbol: "000009", rally_id: "20251220-20251226", type: "box_break", date: "20260105", close: 500, depth: 0.2, atr20: 9, price: 480 } },
      ];
      h.ledgerAppended = [];
      const second = await runPullbackWatch({ now: new Date(at), boxBreakRecoveryFrom: "20260101" });
      expect(second.ok).toBe(true);
      expect(boxInserted().map((r) => [r.symbol, r.date])).toEqual([["000001", "20260210"], ["000009", "20260105"]]);
      expect(second.boxBreak.recovered).toEqual([{ symbol: "000009", date: "20260105", source: "write_failed" }]);
      expect(second.written!.events).toBe(2);
      expect(h.ledgerAppended).toEqual([]);
    });

    it("ignoreDuplicates 로 건너뛴 행은 저장·재처리 수에 넣지 않는다", async () => {
      setup([1085, 1080, 1070, 1075, 1082]);
      const s1 = await runPullbackWatch({ now: new Date(at) });
      expect(s1.written!.events).toBeGreaterThan(0);
      // 같은 날 다시 실행 — 사건은 모두 이미 있다(PK)
      const s2 = await runPullbackWatch({ now: new Date(at) });
      expect(s2.todayEvents.box_break).toBe(1); // 감지는 그대로
      expect(s2.written).toEqual({ watch: 1, rallies: 0, events: 0 });
      // 장부의 거절 행도 이미 있으면 재처리로 세지 않는다
      h.ledger = [{ kind: "write_failed", runDate: "20260105", row: { symbol: "000009", rally_id: "R", type: "box_break", date: "20260105", close: 1, depth: null, atr20: 1, price: 1 } }];
      h.pk.add("pullback_events|000009|R|box_break");
      const s3 = await runPullbackWatch({ now: new Date(at), boxBreakRecoveryFrom: "20260101" });
      expect(s3.boxBreak.recovered).toEqual([]);
      expect(s3.written!.events).toBe(0);
    });

    it("보류하면 장부에 held 를, 조회 실패면 skipped 를 남긴다(dryRun 은 남기지 않는다)", async () => {
      const ds = setup([1085, 1080, 1070, 1075, 1082]);
      h.traj = h.traj.filter((r) => r.trade_date !== ds.at(-4));
      await runPullbackWatch({ now: new Date(at), dryRun: true });
      expect(h.ledgerAppended).toEqual([]);
      const s = await runPullbackWatch({ now: new Date(at) });
      expect(h.ledgerAppended).toEqual([{ kind: "held", runDate: "20260210", symbol: "000001", rallyId: s.rows[0].snapshot!.rallyId }]);
      h.ledgerAppended = [];
      h.failCloses = true;
      await runPullbackWatch({ now: new Date(at) });
      expect(h.ledgerAppended).toEqual([{ kind: "skipped", runDate: "20260210" }]);
    });

    it("박스 구간에 궤적 종가가 빠진 날이 있으면 판정 보류(held), 사건을 만들지 않는다", async () => {
      const ds = setup([1085, 1080, 1070, 1075, 1082]);
      const missing = ds.at(-4)!; // P+2 (박스 상단 1080 인 날)
      h.traj = h.traj.filter((r) => r.trade_date !== missing);
      const s = await runPullbackWatch({ now: new Date(at), dryRun: true });
      expect(s.todayEvents.box_break).toBeUndefined();
      expect(s.boxBreak.held).toEqual([{ symbol: "000001", reason: "missing_close", date: missing }]);
    });

    it("같은 날 발굴일별 종가가 다르면 그날을 빼고 불일치로 보고하며 판정을 보류한다", async () => {
      const ds = setup([1085, 1080, 1070, 1075, 1082]);
      const d = ds.at(-3)!;
      h.traj.push({ ...h.traj.find((r) => r.trade_date === d), discovery_date: "20260120", close: 1071 });
      const s = await runPullbackWatch({ now: new Date(at), dryRun: true });
      expect(s.boxBreak.conflicts).toEqual([{ symbol: "000001", dates: [d] }]);
      expect(s.boxBreak.held).toEqual([{ symbol: "000001", reason: "missing_close", date: d }]);
      expect(s.todayEvents.box_break).toBeUndefined();
    });

    it("박스용 종가 조회가 실패하면 box_break 판정을 건너뛰고 부분 실패로 남긴다(누락으로 오인하지 않음)", async () => {
      setup([1085, 1080, 1070, 1075, 1082]);
      h.failCloses = true;
      const s = await runPullbackWatch({ now: new Date(at) });
      expect(s.ok).toBe(false);
      expect(s.boxBreak.error).toContain("box_query_failed");
      expect(s.boxBreak.held).toEqual([]);
      expect(s.todayEvents.box_break).toBeUndefined();
      expect(h.upserts.some((u) => u.table === "pullback_watch")).toBe(true); // 스냅샷은 그대로 저장
    });
});
});
