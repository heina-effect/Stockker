// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// 고점 갱신일 통합 시나리오(55 재리뷰): 저장 실행(runPullbackWatch)이 메모리 DB 에 쓰고, 같은 DB 를 목록(getPullbackWatchList)과
// 일일 스냅샷(buildDailySnapshot)이 읽는다. 고점을 갱신한 종목은 rally 상태라 재돌파 대기 목록에서 빠지지만,
// 그날 갱신 전 구간에 붙은 rebreak·box_break 는 breakouts 로 화면·스냅샷에 남아야 한다.
const h = vi.hoisted(() => ({ db: {} as Record<string, any[]>, daily: vi.fn(), ledger: [] as any[], today: "20260210", failBoxWrite: false }));

vi.mock("@/server/kis/rest-client", () => ({ getDomesticStockDailyAdjustedRecent: h.daily }));
vi.mock("@/server/screening/storage", () => ({ formatKSTDateCompact: () => h.today }));
vi.mock("@/server/ops/daily-check", () => ({ buildDailyCheck: async () => ({ status: 200, body: { ok: true } }) }));
vi.mock("@/server/screening/box-break-ledger", () => ({
  readLedger: async () => ({ entries: h.ledger, error: null }),
  appendLedger: async (e: any[]) => (h.ledger.push(...e), null),
}));

const PK: Record<string, string[]> = {
  pullback_events: ["symbol", "rally_id", "type"],
  pullback_rallies: ["symbol", "rally_id"],
  pullback_watch: ["date", "symbol"],
};

// 쓰이는 연산만 흉내 내는 메모리 Supabase. 필터는 끝에 한 번에 적용한다
vi.mock("@/lib/supabase/client", () => ({
  getSupabaseAdmin: () => ({
    from(table: string) {
      const filters: ((r: any) => boolean)[] = [];
      const sorts: [string, boolean][] = [];
      let lim = Infinity;
      let range: [number, number] | null = null;
      const result = () => {
        let rows = (h.db[table] ?? []).filter((r) => filters.every((f) => f(r)));
        rows = [...rows].sort((a, b) => {
          for (const [c, asc] of sorts) {
            const d = String(a[c]).localeCompare(String(b[c]));
            if (d) return asc ? d : -d;
          }
          return 0;
        });
        if (range) rows = rows.slice(range[0], range[1] + 1);
        return { data: rows.slice(0, lim), error: null };
      };
      const q: any = {
        select: () => q,
        eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), q),
        in: (c: string, vs: unknown[]) => (filters.push((r) => vs.includes(r[c])), q),
        gte: (c: string, v: string) => (filters.push((r) => r[c] >= v), q),
        lte: (c: string, v: string) => (filters.push((r) => r[c] <= v), q),
        lt: (c: string, v: string) => (filters.push((r) => r[c] < v), q),
        order: (c: string, o?: { ascending?: boolean }) => (sorts.push([c, o?.ascending !== false]), q),
        limit: (n: number) => ((lim = n), q),
        range: (a: number, b: number) => ((range = [a, b]), q),
        upsert: (rows: any[], opts: { ignoreDuplicates?: boolean }) => {
          // 022 미적용 등으로 box_break 행만 거절되는 경우(57-C)
          if (h.failBoxWrite && table === "pullback_events" && rows.some((r) => r.type === "box_break")) {
            const res = { data: null, error: { code: "23514", message: "violates check constraint" } };
            return { select: async () => res, then: (resolve: (v: unknown) => void) => resolve(res) };
          }
          const key = (r: any) => PK[table].map((c) => r[c]).join("|");
          const t = (h.db[table] ??= []);
          const fresh: any[] = [];
          for (const r of rows) {
            const i = t.findIndex((x) => key(x) === key(r));
            if (i < 0) t.push({ ...r });
            else if (opts?.ignoreDuplicates) continue;
            else t[i] = { ...r };
            fresh.push(r);
          }
          const res = { data: fresh, error: null };
          return { select: async () => res, then: (resolve: (v: unknown) => void) => resolve(res) };
        },
        then: (resolve: (v: unknown) => void) => resolve(result()),
      };
      return q;
    },
  }),
}));

import { getPullbackWatchList, runPullbackWatch } from "./pullback-run";
import { buildDailySnapshot } from "@/server/ops/daily-snapshot";
import { splitWatchGroups } from "@/lib/screening/pullback";

// 기반 30봉(ATR 10) + 상승 3봉(고점 1100) + 눌림 4봉 + 오늘. 날짜는 2026-02-10 로 끝나는 연속 일자
function scenario(today: { o: number; hi: number; lo: number; c: number; v: number }) {
  const rows: { o: number; hi: number; lo: number; c: number; v: number }[] = [];
  for (let i = 0; i < 30; i++) rows.push({ o: 1000, hi: 1005, lo: 995, c: 1000, v: 1000 });
  rows.push({ o: 1000, hi: 1040, lo: 995, c: 1035, v: 2000 }, { o: 1035, hi: 1070, lo: 1030, c: 1065, v: 2000 }, { o: 1065, hi: 1100, lo: 1060, c: 1095, v: 2000 });
  for (const c of [1085, 1080, 1070, 1075]) rows.push({ o: c, hi: 1090, lo: 1065, c, v: 800 });
  rows.push(today);
  const ds = rows.map((_, i) => new Date(Date.UTC(2026, 1, 10) - (rows.length - 1 - i) * 864e5).toISOString().slice(0, 10).replace(/-/g, ""));
  h.daily.mockResolvedValue(
    rows.map((r, i) => ({ stck_bsop_date: ds[i], stck_oprc: String(r.o), stck_hgpr: String(r.hi), stck_lwpr: String(r.lo), stck_clpr: String(r.c), acml_vol: String(r.v) })).reverse()
  );
  const peak = 32;
  h.db = {
    trading_calendar: ds.map((d) => ({ trade_date: d })),
    overnight_screening_items: [{ symbol: "000001", name: "가나", date: ds[peak], entry_close: 1095, classification: "normal" }],
    stock_trajectory: ds.slice(peak).map((d, k) => {
      const r = rows[peak + k];
      return { symbol: "000001", discovery_date: ds[peak], trade_date: d, open: r.o, high: r.hi, low: r.lo, close: r.c, volume: r.v, created_at: `${d}T06:42:00Z` };
    }),
    pullback_events: [],
    pullback_rallies: [],
    pullback_watch: [],
  };
  return ds;
}

describe("고점 갱신일 돌파 사건 — 저장 실행 → 목록 → 일일 스냅샷 (55)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-02-10T06:43:00Z")); // 15:43 KST — run_at 이 그 저장일에 든다
    h.ledger = [];
    h.today = "20260210";
    h.failBoxWrite = false;
  });
  afterEach(() => vi.useRealTimers());

  it("오늘 고점을 넘으며 rebreak·box_break 가 나면 종목은 대기 목록에서 빠져도 breakouts 에 갱신 전 구간으로 남는다", async () => {
    scenario({ o: 1076, hi: 1110, lo: 1074, c: 1105, v: 3000 });
    const run = await runPullbackWatch({ now: new Date("2026-02-10T06:43:00Z"), afterSave: true });
    expect(run.ok).toBe(true);
    expect(run.todayEvents).toMatchObject({ rebreak: 1, box_break: 1 });
    expect(run.rows[0].snapshot!.state).toBe("rally");

    const oldRally = h.db.pullback_events.find((e) => e.type === "box_break")!.rally_id;
    expect(h.db.pullback_events.find((e) => e.type === "rebreak")!.rally_id).toBe(oldRally);
    expect(run.rows[0].snapshot!.rallyId).not.toBe(oldRally);
    expect(h.db.pullback_rallies.map((r) => r.rally_id)).toEqual(expect.arrayContaining([oldRally, run.rows[0].snapshot!.rallyId]));

    const list = await getPullbackWatchList();
    expect(list.date).toBe("20260210");
    expect(list.items).toEqual([]); // rally 상태 — 재돌파 대기 기준(pullback·deep)은 그대로
    expect(list.breakouts).toEqual([
      { symbol: "000001", name: "가나", type: "rebreak", date: "20260210", rallyId: oldRally, close: 1105, price: 1090, state: "rally", recovered: false },
      { symbol: "000001", name: "가나", type: "box_break", date: "20260210", rallyId: oldRally, close: 1105, price: 1080, state: "rally", recovered: false },
    ]);

    const snap = await buildDailySnapshot("20260210");
    expect(snap.pullback.breakouts).toEqual(list.breakouts);
  });

  it("고점 아래 박스 돌파일: box_break 판정과 목록·스냅샷 박스가 같은 날 같은 상단이고, 종목은 대기에 없다(57)", async () => {
    // 박스 구간(고점 +2)은 1080·1070·1075 → 상단 1080. 오늘 종가 1085 > 1080, 고가 1095 < 고점 1100 이라 상승 구간 복귀 아님
    scenario({ o: 1076, hi: 1095, lo: 1074, c: 1085, v: 3000 });
    const run = await runPullbackWatch({ now: new Date("2026-02-10T06:43:00Z"), afterSave: true });
    expect(run.ok).toBe(true);
    const ev = h.db.pullback_events.find((e) => e.type === "box_break")!;
    expect({ date: ev.date, price: ev.price, close: ev.close }).toEqual({ date: "20260210", price: 1080, close: 1085 });

    const list = await getPullbackWatchList();
    expect(list.items.map((i) => i.symbol)).toEqual(["000001"]);
    const it0 = list.items[0];
    expect({ boxHigh: it0.boxHigh, boxLow: it0.boxLow, boxDays: it0.boxDays, boxBreakToday: it0.boxBreakToday, group: it0.group }).toEqual({ boxHigh: ev.price, boxLow: 1070, boxDays: 3, boxBreakToday: true, group: "caution" });
    expect(splitWatchGroups(list.items).ready).toEqual([]);

    const snap = await buildDailySnapshot("20260210");
    expect(snap.pullback.items[0]).toMatchObject({ boxHigh: 1080, boxBreakToday: true, group: "caution" });
    expect(snap.pullback.breakouts).toEqual(list.breakouts);
  });

  it("B 와 B+1: 저장 실행→목록→스냅샷 모두 박스 상단이 그 box_break 기준가로 같고, B+1 에는 사건이 늘지 않는다(57-B)", async () => {
    scenario({ o: 1076, hi: 1095, lo: 1074, c: 1085, v: 3000 }); // B = 02-10, 상단 1080
    await runPullbackWatch({ now: new Date("2026-02-10T06:43:00Z"), afterSave: true });
    const dayB = await getPullbackWatchList();
    const snapB = await buildDailySnapshot("20260210");
    expect(dayB.items[0]).toMatchObject({ boxHigh: 1080, boxBreakToday: true, boxBreak: { date: "20260210", days: 0, position: "above" } });

    // B+1(02-11): 종가 1088 은 고정 상단 1080 위, 고가 1092 < 고점 1100 이라 같은 구간 그대로
    const next = "20260211";
    const bar = { o: 1085, hi: 1092, lo: 1080, c: 1088, v: 1500 };
    const kis = await h.daily();
    h.daily.mockResolvedValue([{ stck_bsop_date: next, stck_oprc: String(bar.o), stck_hgpr: String(bar.hi), stck_lwpr: String(bar.lo), stck_clpr: String(bar.c), acml_vol: String(bar.v) }, ...kis]);
    h.db.trading_calendar.push({ trade_date: next });
    const disc = h.db.overnight_screening_items[0].date;
    h.db.stock_trajectory.push({ symbol: "000001", discovery_date: disc, trade_date: next, open: bar.o, high: bar.hi, low: bar.lo, close: bar.c, volume: bar.v, created_at: `${next}T06:42:00Z` });
    h.today = next;
    vi.setSystemTime(new Date("2026-02-11T06:43:00Z"));
    const run = await runPullbackWatch({ now: new Date("2026-02-11T06:43:00Z"), afterSave: true });
    expect(run.ok).toBe(true);
    expect(h.db.pullback_events.filter((e) => e.type === "box_break")).toHaveLength(1);

    const dayB1 = await getPullbackWatchList();
    const snapB1 = await buildDailySnapshot(next);
    expect(dayB1.date).toBe(next);
    const it1 = dayB1.items[0];
    expect({ boxHigh: it1.boxHigh, boxLow: it1.boxLow, close: it1.close, boxBreakToday: it1.boxBreakToday, boxBreak: it1.boxBreak, group: it1.group }).toEqual({
      boxHigh: 1080, boxLow: 1070, close: 1088, boxBreakToday: false, boxBreak: { date: "20260210", days: 1, position: "above" }, group: "caution",
    });
    expect(it1.prevGroup).toBe("caution"); // 전날(B)도 같은 규칙으로 주의
    for (const snap of [snapB, snapB1]) expect(snap.pullback.items[0].boxHigh).toBe(h.db.pullback_events.find((e) => e.type === "box_break")!.price);
    expect(snapB1.pullback.items[0]).toMatchObject({ boxBreak: { date: "20260210", days: 1, position: "above" } });
  });

  it("box_break 저장이 실패하면 목록·스냅샷은 돌파로 보지 않고 돌파 확인 안 됨으로 주의에 둔다(57-C)", async () => {
    scenario({ o: 1076, hi: 1095, lo: 1074, c: 1085, v: 3000 });
    h.failBoxWrite = true;
    const run = await runPullbackWatch({ now: new Date("2026-02-10T06:43:00Z"), afterSave: true });
    expect(run.boxBreak.error).toContain("box_break_write_failed");
    expect(h.db.pullback_events.filter((e) => e.type === "box_break")).toEqual([]);

    const list = await getPullbackWatchList();
    const it0 = list.items[0];
    expect({ boxHigh: it0.boxHigh, boxBreak: it0.boxBreak, boxBreakToday: it0.boxBreakToday, boxBreakUnconfirmed: it0.boxBreakUnconfirmed, group: it0.group }).toEqual({
      boxHigh: 1080, boxBreak: null, boxBreakToday: false, boxBreakUnconfirmed: true, group: "caution",
    });
    expect(splitWatchGroups(list.items).ready).toEqual([]);
    const snap = await buildDailySnapshot("20260210");
    expect(snap.pullback.items[0]).toMatchObject({ boxBreak: null, boxBreakUnconfirmed: true, group: "caution" });
  });

  it("다음 날 목록의 최근 사건은 지금 구간 고점일 사건으로 갱신 전 구간의 rebreak 를 보인다", async () => {
    scenario({ o: 1076, hi: 1110, lo: 1074, c: 1105, v: 3000 });
    await runPullbackWatch({ now: new Date("2026-02-10T06:43:00Z"), afterSave: true });
    // 다음 저장일에 같은 종목이 눌림 상태가 됐다고 두고(지금 구간 그대로) 목록만 다시 읽는다
    const cur = h.db.pullback_watch[0];
    h.db.pullback_watch.push({ ...cur, date: "20260211", state: "pullback", depth: 0.1, pullback_high: 1100, pullback_low: 1090, close: 1095 });
    h.db.trading_calendar.push({ trade_date: "20260211" });
    const list = await getPullbackWatchList();
    expect(list.items.map((i) => i.symbol)).toEqual(["000001"]);
    expect(list.items[0].latestEvent).toEqual({ type: "rebreak", date: "20260210" });
    expect(list.breakouts).toEqual([]); // 11일 실행이 쓴 돌파는 없다
  });
});
