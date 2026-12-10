import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// 실패 경로는 가짜 결과 없이 ok:false 와 사유만 돌려주고 DB 에 저장하지 않아야 한다(2026-10-30).
const h = vi.hoisted(() => ({
  configured: true,
  indexDaily: vi.fn(),
  volumeRank: vi.fn(),
  stockDaily: vi.fn(),
  searchMaster: vi.fn(),
  save: vi.fn(),
  savedInfo: vi.fn(),
  forceLog: vi.fn(),
  trajectory: vi.fn(),
  upsert: vi.fn(),
  invariant: vi.fn(),
  recordJudgments: vi.fn(),
  pullback: vi.fn(),
  tags: vi.fn(),
  observation: vi.fn(),
  snapshot: vi.fn(),
  stockDetail: null as null | ((...args: unknown[]) => unknown),
  supabase: null as null | { from: (t: string) => { upsert: (...a: unknown[]) => unknown } },
}));

vi.mock("@/server/kis/config", () => ({
  kisConfig: { get quote() { return { configured: h.configured }; }, cronSecret: undefined },
}));
// 저장 시간대 판정은 실제 getKSTPersistWindow 를 그대로 쓰고 시각만 fake timer 로 움직인다
vi.mock("@/server/kis/rest-client", async () => ({
  getKSTPersistWindow: (await vi.importActual<typeof import("@/server/kis/rest-client")>("@/server/kis/rest-client")).getKSTPersistWindow,
  kstAfterHoursPriceWarning: (await vi.importActual<typeof import("@/server/kis/rest-client")>("@/server/kis/rest-client")).kstAfterHoursPriceWarning,
  getDomesticIndexDaily: h.indexDaily,
  getDomesticVolumeRank: h.volumeRank,
  getDomesticStockDaily: h.stockDaily,
  getDomesticStockWeekly: h.stockDaily,
  getDomesticStockDetail: (...args: unknown[]) => (h.stockDetail ?? h.stockDaily)(...args),
}));
vi.mock("@/lib/stocks/search-master", () => ({ getSearchMaster: h.searchMaster }));
vi.mock("@/server/screening/storage", () => ({
  saveScreeningResult: async (...args: unknown[]) => (await h.save(...args)) ?? { supabaseSaved: true },
  getScreeningSavedInfo: h.savedInfo,
  logForceOverwrite: h.forceLog,
  formatKSTDateCompact: () => "20261030",
}));
vi.mock("@/server/screening/quant-judgment", async (importActual) => ({
  ...(await importActual<typeof import("@/server/screening/quant-judgment")>()),
  recordQuantJudgments: h.recordJudgments,
}));
vi.mock("@/server/screening/trajectory-update", () => ({ runDailyTrajectoryUpdate: h.trajectory }));
vi.mock("@/server/screening/pullback-run", () => ({ runPullbackWatch: h.pullback }));
vi.mock("@/server/screening/screening-tags", () => ({ tagSavedItems: h.tags, logObservation: h.observation }));
vi.mock("@/server/ops/daily-snapshot", () => ({ writeDailySnapshot: h.snapshot }));
vi.mock("@/lib/supabase/client", () => ({ getSupabaseAdmin: () => h.supabase }));
vi.mock("@/server/screening/recapture", () => ({ getRecaptureInfo: async () => ({}) }));
vi.mock("@/server/screening/entry-invariant", () => ({ warnEntryDay0Mismatches: h.invariant }));
vi.mock("@/server/screening/rate-limit-retry", () => ({
  withRateLimitRetry: (fn: () => unknown) => fn(),
  isRateLimitError: () => false,
}));

import { GET } from "./route";
import { evictCacheByPattern, withDedupeAndCache } from "@/server/kis/cache";
import { isSaveRunInProgress } from "@/server/screening/save-run-state";

// 오늘(10/30)까지 130봉, 우상향이라 정배열(거시 지표 정상). 지수 조회 실패 가드(44) 를 통과시키는 기본 지수
const okIndex = Array.from({ length: 130 }, (_, i) => ({ stck_bsop_date: String(20261030 - i), bstp_nmix_prpr: String(1000 - i) }));

async function call(query = "") {
  const res = await GET(new Request(`http://localhost/api/screening/overnight${query}`));
  return { status: res.status, body: await res.json() };
}

function expectFailure(r: { status: number; body: any }, reason: string) {
  expect(r.status).toBe(503);
  expect(r.body).toMatchObject({ ok: false, error: "screening_failed", reason });
  // 종목 목록·지수값을 하나도 싣지 않는다
  expect(r.body.results).toBeUndefined();
  expect(r.body.kosdaqState).toBeUndefined();
  expect(h.save).not.toHaveBeenCalled();
  expect(h.trajectory).not.toHaveBeenCalled();
}

describe("GET /api/screening/overnight — 실패 경로", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    h.configured = true;
    h.indexDaily.mockResolvedValue([]);
    h.volumeRank.mockResolvedValue([]);
    h.searchMaster.mockReturnValue([]);
  });

  it("시세 자격증명이 없으면 no_quote_credentials", async () => {
    h.configured = false;
    expectFailure(await call(), "no_quote_credentials");
  });

  it("거래량 순위가 비면 volume_rank_empty", async () => {
    expectFailure(await call(), "volume_rank_empty");
  });

  it("거래량 순위 조회가 실패해도 volume_rank_empty", async () => {
    h.volumeRank.mockRejectedValue(new Error("KIS down"));
    expectFailure(await call(), "volume_rank_empty");
  });

  it("분석에 성공한 종목이 0개면 no_symbols_analyzed", async () => {
    h.volumeRank.mockResolvedValue([{ mksc_shrn_iscd: "000001", hts_kor_isnm: "테스트", stck_prpr: "10000", vol_tnrt: "10" }]);
    h.stockDaily.mockRejectedValue(new Error("candle fetch failed"));
    expectFailure(await call(), "no_symbols_analyzed");
  });

  it("예기치 못한 예외는 critical_error", async () => {
    h.volumeRank.mockResolvedValue([{ mksc_shrn_iscd: "000001", hts_kor_isnm: "테스트" }]);
    h.searchMaster.mockImplementation(() => { throw new Error("master broken"); });
    expectFailure(await call(), "critical_error");
  });

  it("실패는 서버 로그에 SCREENING FAILED 로 남는다", async () => {
    h.configured = false;
    await call();
    expect(vi.mocked(console.error).mock.calls.some((c) => String(c[0]).includes("SCREENING FAILED reason=no_quote_credentials"))).toBe(true);
  });
});

// 저장 시간대 제한(2026-11-02, 11/05 개정) — 15:40~16:00 밖에서는 조회·응답만 하고 DB 에 쓰지 않는다.
describe("GET /api/screening/overnight — 장중 저장 차단", () => {
  // 130봉 일봉/주봉 — 분석 성공(analyzedSymbols ≥ 1)까지만 가면 된다
  const candles = Array.from({ length: 130 }, (_, i) => ({
    stck_bsop_date: String(20261030 - i),
    stck_clpr: "10000", stck_oprc: "10000", stck_hgpr: "10100", stck_lwpr: "9900", acml_vol: "1000",
  }));

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    h.configured = true;
    h.indexDaily.mockResolvedValue(okIndex);
    h.volumeRank.mockResolvedValue([{ mksc_shrn_iscd: "000001", hts_kor_isnm: "테스트", stck_prpr: "10000", prdy_ctrt: "5", acml_tr_pbmn: "2000000000", vol_tnrt: "10" }]);
    h.stockDaily.mockResolvedValue(candles);
    h.searchMaster.mockReturnValue([]);
    h.upsert.mockResolvedValue({ error: null });
    h.savedInfo.mockResolvedValue(null);
    h.forceLog.mockResolvedValue(undefined);
    h.supabase = { from: () => ({ upsert: h.upsert }) };
    vi.useFakeTimers({ toFake: ["Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
    h.supabase = null;
  });

  it("KST 15:29 에는 스크리닝 저장·day0 궤적·궤적 갱신을 모두 건너뛰고 결과는 응답한다", async () => {
    vi.setSystemTime(new Date("2026-10-30T06:29:00Z")); // KST 15:29
    const r = await call("?save=1");
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, persisted: false, persistSkippedReason: "before_market_close" });
    expect(r.body.results).toBeDefined();
    expect(h.save).not.toHaveBeenCalled();
    expect(h.upsert).not.toHaveBeenCalled();
    expect(h.trajectory).not.toHaveBeenCalled();
  });

  // 지수 조회 실패 가드(44)
  describe("지수 조회 실패·휴장일", () => {
    beforeEach(() => vi.setSystemTime(new Date("2026-10-30T06:41:00Z")));

    it.each([
      ["조회가 던짐", () => h.indexDaily.mockRejectedValue(new Error("KIS down"))],
      ["봉이 없음", () => h.indexDaily.mockResolvedValue([])],
      ["120봉 미만", () => h.indexDaily.mockResolvedValue(okIndex.slice(0, 60))],
    ])("저장 실행에서 %s 이면 index_fetch_failed 로 끝내고 저장하지 않는다", async (_, arrange) => {
      arrange();
      const r = await call("?save=1");
      expectFailure(r, "index_fetch_failed");
      expect(h.upsert).not.toHaveBeenCalled();
      expect(h.volumeRank).not.toHaveBeenCalled();
    });

    it("조회 전용이면 계속하고 정석·공격형 사유 첫 줄은 '거시 지표 확인 불가'다", async () => {
      h.indexDaily.mockRejectedValue(new Error("KIS down"));
      const r = await call("");
      expect(r.status).toBe(200);
      expect(r.body.kosdaqState.reduceWeight).toBeNull();
      expect(r.body.results).toBeDefined();
      for (const s of [...r.body.results.normal, ...r.body.results.aggressive]) expect(s.reasons[0]).toBe("거시 지표 확인 불가");
      expect(h.save).not.toHaveBeenCalled();
    });

    it("최신 영업일이 오늘이 아니면(휴장일) 저장 실행도 건너뛴다", async () => {
      h.indexDaily.mockResolvedValue(okIndex.slice(1)); // 최신 봉 20261029
      const r = await call("?save=1");
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ ok: true, skipped: true, reason: "not_a_trading_day", latestTradingDate: "20261029", today: "20261030" });
      expect(h.save).not.toHaveBeenCalled();
      expect(h.volumeRank).not.toHaveBeenCalled();
    });

    it("정상일(오늘 봉 130개)이면 기존대로 저장한다", async () => {
      const r = await call("?save=1");
      expect(r.body).toMatchObject({ ok: true, persisted: true });
      expect(h.save).toHaveBeenCalledTimes(1);
    });
  });

  it.each([
    ["15:30:00", "2026-10-30T06:30:00Z", "before_scheduled_run"],
    ["15:39:59", "2026-10-30T06:39:59Z", "before_scheduled_run"],
    ["16:01", "2026-10-30T07:01:00Z", "after_hours_session"],
    ["20:01", "2026-10-30T11:01:00Z", "after_market_close"],
  ])("KST %s 에는 %s 로 건너뛴다", async (_, iso, reason) => {
    vi.setSystemTime(new Date(iso));
    const r = await call("?save=1");
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, persisted: false, persistSkippedReason: reason });
    expect(r.body.results).toBeDefined();
    expect(h.save).not.toHaveBeenCalled();
    expect(h.upsert).not.toHaveBeenCalled();
    expect(h.trajectory).not.toHaveBeenCalled();
  });

  it.each([
    ["15:40:00", "2026-10-30T06:40:00Z"],
    ["15:59:59", "2026-10-30T06:59:59Z"],
  ])("KST %s 에는 저장한다", async (_, iso) => {
    vi.setSystemTime(new Date(iso));
    const r = await call("?save=1");
    expect(r.body).toMatchObject({ ok: true, persisted: true });
    expect(r.body.persistSkippedReason).toBeUndefined();
    expect(h.save).toHaveBeenCalledTimes(1);
    expect(h.upsert).toHaveBeenCalledTimes(1);
    expect(h.trajectory).toHaveBeenCalledTimes(1);
  });

  describe("판정 기록(2026-11-06)", () => {
    const stockRow = (symbol: string) => ({ mksc_shrn_iscd: symbol, hts_kor_isnm: `종목${symbol}`, stck_prpr: "10000", prdy_ctrt: "5", acml_tr_pbmn: "2000000000", vol_tnrt: "10" });
    const recorded = () => h.recordJudgments.mock.calls[0]?.[0] as { symbol: string; quant_signal: boolean; source: string }[];

    beforeEach(() => vi.setSystemTime(new Date("2026-10-30T06:41:00Z")));

    it("등락률을 저장한다", async () => {
      await call("?save=1");
      expect((h.save.mock.calls[0][0] as { items: { changeRate: number }[] }).items[0].changeRate).toBe(5);
    });

    it("저장에 성공하면 기록한다", async () => {
      await call("?save=1");
      expect(h.recordJudgments).toHaveBeenCalledTimes(1);
      expect(recorded()).toEqual([expect.objectContaining({ symbol: "000001", date: "20261030", source: "live", volume_basis: "incl_today", close_at_judgment: 10000, volume_at_judgment: 1000, judged_at: "2026-10-30T06:41:00.000Z" })]);
    });

    // 행 생성의 true·false 는 quant-judgment.test.ts 에서 본다. 여기서는 미달 종목도 빠지지 않는지 본다
    it("판정 미달 종목도 넘긴다", async () => {
      h.volumeRank.mockResolvedValue([stockRow("000001"), stockRow("000002")]);
      await call("?save=1");
      expect(recorded().map((r) => [r.symbol, r.quant_signal])).toEqual([["000001", false], ["000002", false]]);
    });

    it("Supabase 저장이 실패하면 기록하지 않는다", async () => {
      h.save.mockResolvedValueOnce({ supabaseSaved: false });
      const r = await call("?save=1");
      expect(r.body.persisted).toBe(true);
      expect(h.recordJudgments).not.toHaveBeenCalled();
    });

    it("저장 함수가 던지면 기록하지 않는다", async () => {
      h.save.mockRejectedValueOnce(new Error("boom"));
      await call("?save=1");
      expect(h.recordJudgments).not.toHaveBeenCalled();
    });

    it.each([
      ["조회 전용", "", "2026-10-30T06:41:00Z"],
      ["이미 저장됨", "?save=1", "2026-10-30T06:41:00Z"],
      ["15:39 저장 창 전", "?save=1", "2026-10-30T06:39:00Z"],
      ["16:00 저장 창 뒤", "?save=1", "2026-10-30T07:00:00Z"],
    ])("%s 이면 기록하지 않는다", async (label, query, iso) => {
      vi.setSystemTime(new Date(iso));
      if (label === "이미 저장됨") h.savedInfo.mockResolvedValue({ itemCount: 8, savedAt: "2026-10-30T06:40:18Z" });
      await call(query);
      expect(h.save).not.toHaveBeenCalled();
      expect(h.recordJudgments).not.toHaveBeenCalled();
    });

    it("excludedNotice 는 기록하지 않는다", async () => {
      h.volumeRank.mockResolvedValue([stockRow("000001"), stockRow("000002")]);
      h.stockDaily.mockImplementation(async (symbol: string) => (symbol === "000002" ? candles.slice(0, 50) : candles));
      h.stockDetail = async () => ({ vol_tnrt: "10" });
      const r = await call("?save=1");
      h.stockDetail = null;
      expect(r.body.excludedNotice.map((n: { symbol: string }) => n.symbol)).toEqual(["000002"]);
      expect(recorded().map((j) => j.symbol)).toEqual(["000001"]);
    });
  });

  // 저장 실행 뒤 눌림 감시(2026-11-25, 41)
  describe("저장 뒤 눌림 감시", () => {
    const summary = {
      ok: true, universe: 92, analyzed: 92, todayBarMissing: [], todayBarMismatch: [], todayBarVolumeDiff: [], failed: [],
      todayEvents: { rebound: 2, rebreak: 1 }, kisCalls: 92, durationMs: 33000, writeError: null,
      written: { watch: 92, rallies: 1, events: 3 },
      boxBreak: { error: null, held: [], conflicts: [], recovered: [], unconfirmed: [] },
    };
    beforeEach(() => {
      vi.setSystemTime(new Date("2026-10-30T06:41:00Z"));
      h.trajectory.mockResolvedValue({ processed: 1, skipped: 0, targets: 1, candidates: 1, todaySkipped: { groups: 0, symbols: 0, reason: null } });
      h.pullback.mockResolvedValue(summary);
      h.tags.mockResolvedValue({ tags: {}, stored: 0, line: "대상 1" });
      h.observation.mockResolvedValue(undefined);
      h.snapshot.mockResolvedValue("ok");
    });
    afterEach(() => {
      h.trajectory.mockReset();
      h.tags.mockReset();
      h.observation.mockReset();
      h.snapshot.mockReset();
    });

    it("저장이 성공하면 궤적 갱신까지 끝난 뒤 한 번 돌고, 결과 한 줄을 응답한다", async () => {
      const order: string[] = [];
      h.save.mockImplementationOnce(async () => void order.push("save"));
      h.trajectory.mockImplementationOnce(async () => {
        await new Promise((r) => setTimeout(r, 5));
        order.push("trajectory-end");
        return { processed: 1 };
      });
      h.pullback.mockImplementationOnce(async () => {
        order.push(`pullback(saving=${isSaveRunInProgress()})`);
        return summary;
      });
      h.observation.mockImplementationOnce(async () => void order.push("observation"));
      h.tags.mockImplementationOnce(async () => {
        order.push("tags");
        return { tags: { "000001": { checkedAt: "x", today: "20261030", prev: "20261029", status: "ok", items: [] } }, stored: 1, line: "대상 1" };
      });
      h.snapshot.mockImplementationOnce(async (d: string) => (order.push(`snapshot(${d})`), "ok"));
      const r = await call("?save=1");
      expect(r.status).toBe(200);
      expect(order).toEqual(["save", "trajectory-end", "pullback(saving=true)", "observation", "tags", "snapshot(20261030)"]);
      expect(r.body.tags).toBe("대상 1");
      expect(h.pullback).toHaveBeenCalledTimes(1);
      expect(h.pullback).toHaveBeenCalledWith({ afterSave: true });
      expect(r.body.pullback).toMatch(/^ok \| 대상 92 계산 92 .*오늘 사건 3 저장 3 /);
      expect(isSaveRunInProgress()).toBe(false);
    });

    it.each([
      ["Supabase 저장 실패", () => h.save.mockResolvedValueOnce({ supabaseSaved: false }), "screening_save_failed"],
      ["저장 함수가 던짐", () => h.save.mockRejectedValueOnce(new Error("boom")), "screening_save_failed"],
      ["day0 궤적 저장 실패", () => h.upsert.mockResolvedValueOnce({ error: { message: "x" } }), "day0_save_failed"],
      ["궤적 갱신이 던짐", () => h.trajectory.mockRejectedValueOnce(new Error("traj")), "trajectory_update_failed"],
      ["궤적 갱신 건너뜀(null)", () => h.trajectory.mockResolvedValueOnce(null), "trajectory_update_failed"],
      ["이미 저장됨", () => h.savedInfo.mockResolvedValueOnce({ itemCount: 8, savedAt: "2026-10-30T06:40:18Z" }), "already_saved"],
    ])("%s 이면 건너뛴다", async (_, arrange, reason) => {
      arrange();
      const r = await call("?save=1");
      expect(r.status).toBe(200);
      expect(h.pullback).not.toHaveBeenCalled();
      expect(r.body.pullback).toBe(`skipped: ${reason}`);
      expect(h.tags).not.toHaveBeenCalled();
      expect(h.observation).not.toHaveBeenCalled();
      expect(h.snapshot).not.toHaveBeenCalled();
    });

    it("태그(DART)가 던져도 저장 응답은 200 이다", async () => {
      h.tags.mockRejectedValueOnce(new Error("dart down"));
      const r = await call("?save=1");
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ ok: true, persisted: true, tags: "failed: run_error" });
    });

    it("눌림 감시가 던져도 저장 응답은 200 이고 저장 결과도 그대로다", async () => {
      h.pullback.mockRejectedValueOnce(new Error("kis down"));
      const r = await call("?save=1");
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ ok: true, persisted: true, pullback: "failed: run_error" });
      expect(r.body.results).toBeDefined();
      expect(h.save).toHaveBeenCalledTimes(1);
      expect(h.trajectory).toHaveBeenCalledTimes(1);
      expect(isSaveRunInProgress()).toBe(false);
    });

    it("눌림 감시 쓰기 실패도 저장 응답은 200 이다", async () => {
      h.pullback.mockResolvedValueOnce({ ...summary, ok: false, writeError: "PGRST205" });
      const r = await call("?save=1");
      expect(r.status).toBe(200);
      expect(r.body.persisted).toBe(true);
      expect(r.body.pullback).toMatch(/^failed: write_error/);
    });

    it("box_break 만 실패하면 partial 로 남기고 스냅샷에도 그 줄을 넘긴다(55)", async () => {
      h.pullback.mockResolvedValueOnce({ ...summary, ok: false, boxBreak: { error: "box_break_write_failed 23514", held: [{ symbol: "x", reason: "missing_close", date: "20261029" }], conflicts: [], recovered: [], unconfirmed: [] } });
      const r = await call("?save=1");
      expect(r.status).toBe(200);
      expect(r.body.pullback).toMatch(/^partial: box_break_error \| .*box_break 보류 1 불일치 0 재처리 0 근거없음 0$/);
      expect(h.snapshot).toHaveBeenCalledWith("20261030", r.body.pullback);
    });

    it("저장 요청이 아니면 돌지 않고 응답에도 싣지 않는다", async () => {
      const r = await call("");
      expect(h.pullback).not.toHaveBeenCalled();
      expect(r.body.pullback).toBeUndefined();
    });

    it("저장 실행이 실패로 끝나도 진행 중 표시는 풀린다", async () => {
      h.volumeRank.mockResolvedValue([]);
      const r = await call("?save=1");
      expect(r.status).toBe(503);
      expect(h.pullback).not.toHaveBeenCalled();
      expect(isSaveRunInProgress()).toBe(false);
    });
  });

  // 실행 중 창 재판정(2026-11-03) — 종목 일봉을 받는 동안 시각이 창 경계를 넘으면 저장하지 않는다
  it.each([
    ["15:29:50 시작 → 15:30 을 넘김", "2026-10-30T06:29:50Z", "before_market_close", false],
    ["15:39:50 시작 → 15:40 을 넘김", "2026-10-30T06:39:50Z", "before_scheduled_run", false],
    ["15:59:50 시작 → 16:00 을 넘김", "2026-10-30T06:59:50Z", "after_hours_session", true],
  ])("%s 이면 저장하지 않고 저장 안 한 건수를 응답한다", async (_, iso, reason, closedDuringRun) => {
    vi.setSystemTime(new Date(iso));
    h.stockDaily.mockImplementation(async () => {
      vi.setSystemTime(new Date(Date.now() + 10_000)); // 조회마다 10초 경과
      return candles;
    });
    const r = await call("?save=1");
    expect(r.body).toMatchObject({ ok: true, persisted: false, persistSkippedReason: reason });
    expect(r.body.unsaved).toMatchObject({ closedDuringRun });
    expect(r.body.unsaved.items).toBeGreaterThan(0);
    expect(r.body.unsaved.day0).toBeGreaterThan(0);
    expect(h.save).not.toHaveBeenCalled();
    expect(h.upsert).not.toHaveBeenCalled();
    expect(h.trajectory).not.toHaveBeenCalled();
  });

  // 명시적 저장(2026-11-05) — 저장은 ?save=1 이 있을 때만 시도한다. 하위 호환은 두지 않는다.
  describe("명시적 저장", () => {
    const expectViewOnly = (r: { status: number; body: any }) => {
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ ok: true, persisted: false, persistSkippedReason: "view_only" });
      expect(r.body.unsaved).toMatchObject({ closedDuringRun: false });
      expect(r.body.results).toBeDefined();
      expect(h.savedInfo).not.toHaveBeenCalled();
      expect(h.forceLog).not.toHaveBeenCalled();
      expect(h.save).not.toHaveBeenCalled();
      expect(h.upsert).not.toHaveBeenCalled();
      expect(h.trajectory).not.toHaveBeenCalled();
    };

    it.each([
      ["파라미터 없음", ""],
      ["force 단독", "?force=true"],
      ["save 값이 1이 아님", "?save=true"],
      ["save=0", "?save=0&force=true"],
    ])("저장 창 안에서도 %s 은 조회만 한다", async (_, query) => {
      vi.setSystemTime(new Date("2026-10-30T06:45:00Z")); // KST 15:45
      expectViewOnly(await call(query));
    });

    it.each([
      ["13:00", "2026-10-30T04:00:00Z"],
      ["15:35", "2026-10-30T06:35:00Z"],
      ["17:00", "2026-10-30T08:00:00Z"],
    ])("창 밖 KST %s 도 파라미터가 없으면 사유는 view_only 다", async (_, iso) => {
      vi.setSystemTime(new Date(iso));
      expectViewOnly(await call());
    });

    it("조회 도중 창이 닫혀도 저장 요청이 없었으면 실행 중 닫힘이 아니다", async () => {
      vi.setSystemTime(new Date("2026-10-30T06:59:50Z"));
      h.stockDaily.mockImplementation(async () => {
        vi.setSystemTime(new Date(Date.now() + 10_000));
        return candles;
      });
      expectViewOnly(await call());
    });
  });

  // ?fresh=1(2026-11-05) — 시세 함수를 실제 캐시 위에 올려 라우트 경유로 확인한다
  describe("새로 조회", () => {
    let kisFetches = 0;

    beforeEach(() => {
      kisFetches = 0;
      evictCacheByPattern(/^route_test_/);
      h.stockDaily.mockImplementation(() =>
        withDedupeAndCache("route_test_daily", 26 * 60 * 60 * 1000, async () => {
          kisFetches++;
          return candles;
        })
      );
      vi.setSystemTime(new Date("2026-10-30T04:00:00Z")); // KST 13:00
    });

    it("fresh=1 은 캐시를 읽지 않고 새로 받는다", async () => {
      await call();
      const cachedFetches = kisFetches;
      const r = await call("?fresh=1");
      expect(r.body).toMatchObject({ ok: true, dataSource: "fresh", persisted: false, persistSkippedReason: "view_only" });
      expect(kisFetches).toBeGreaterThan(cachedFetches);
    });

    it("fresh=1 호출 후 캐시에 값이 들어가지 않는다", async () => {
      await call("?fresh=1");
      const afterFresh = kisFetches;
      expect(afterFresh).toBeGreaterThan(0);
      await call(); // 캐시가 비어 있으면 이 호출이 처음으로 채운다
      expect(kisFetches).toBe(afterFresh + 1);
      await call();
      expect(kisFetches).toBe(afterFresh + 1);
    });

    it("캐시가 비어 있으면 새로 받았다고 알리고, 받은 시각을 돌려준다", async () => {
      const r = await call();
      expect(r.body).toMatchObject({ dataSource: "cache_miss", dataFetchedAt: "2026-10-30T04:00:00.000Z", priceWarning: null });
    });

    it("응답 값을 받은 뒤의 궤적 갱신은 수신 시각과 출처에 넣지 않는다", async () => {
      vi.setSystemTime(new Date("2026-10-30T06:41:00Z")); // KST 15:41
      h.trajectory.mockImplementationOnce(async () => {
        vi.setSystemTime(new Date("2026-10-30T06:42:00Z"));
        return { processed: 0, skipped: 0, targets: 0, candidates: 0 };
      });
      const r = await call("?save=1");
      expect(r.body).toMatchObject({ persisted: true, dataSource: "cache_miss", dataFetchedAt: "2026-10-30T06:41:00.000Z" });
    });

    it.each([
      ["15:45", "2026-10-30T06:45:00Z", null],
      ["16:05", "2026-10-30T07:05:00Z", "after_hours"],
      ["20:30", "2026-10-30T11:30:00Z", "after_market_close"],
    ])("%s 에 받은 값의 종가 경고", async (_label, iso, expected) => {
      vi.setSystemTime(new Date(iso));
      const r = await call("?fresh=1");
      expect(r.body).toMatchObject({ ok: true, dataSource: "fresh", priceWarning: expected });
    });

    it("fresh 없는 호출은 캐시를 쓰고, 값을 처음 받은 시각을 알려준다", async () => {
      await call();
      expect(kisFetches).toBe(1);
      vi.setSystemTime(new Date("2026-10-30T05:00:00Z")); // 1시간 뒤
      const r = await call();
      expect(kisFetches).toBe(1);
      expect(r.body).toMatchObject({ dataSource: "cache", dataFetchedAt: "2026-10-30T04:00:00.000Z", generatedAt: "2026-10-30T05:00:00.000Z" });
    });

    it.each([["?fresh=true"], ["?fresh=0"]])("%s 는 무시하고 캐시를 쓴다", async (query) => {
      await call();
      vi.setSystemTime(new Date("2026-10-30T04:00:01Z"));
      const r = await call(query);
      expect(r.body.dataSource).toBe("cache");
      expect(kisFetches).toBe(1);
    });

    it.each([["?fresh=1&save=1"], ["?save=1&fresh=1&force=true"]])("%s 는 저장 창 안에서도 KIS 호출 없이 거부한다", async (query) => {
      vi.setSystemTime(new Date("2026-10-30T06:45:00Z")); // KST 15:45
      const r = await call(query);
      expect(r.status).toBe(400);
      expect(r.body).toMatchObject({ ok: false, persisted: false, persistSkippedReason: "fresh_with_save" });
      expect(r.body.results).toBeUndefined();
      expect(h.indexDaily).not.toHaveBeenCalled();
      expect(h.volumeRank).not.toHaveBeenCalled();
      expect(h.save).not.toHaveBeenCalled();
      expect(h.upsert).not.toHaveBeenCalled();
      expect(h.trajectory).not.toHaveBeenCalled();
    });

    it("정기 실행(?save=1)은 캐시 경로로 저장한다", async () => {
      vi.setSystemTime(new Date("2026-10-30T06:40:01Z")); // KST 15:40:01
      const r = await call("?save=1");
      expect(r.body).toMatchObject({ ok: true, persisted: true, dataSource: "cache_miss" });
      expect(h.save).toHaveBeenCalledTimes(1);
    });
  });

  // 첫 저장 보호(2026-11-05) — 재실행이 15:40 저장을 지우고 궤적까지 지우지 못하게 한다.
  describe("첫 저장 보호", () => {
    const saved = { itemCount: 8, savedAt: "2026-10-30T06:40:18.000Z" };
    const expectNoWrites = () => {
      expect(h.save).not.toHaveBeenCalled();
      expect(h.upsert).not.toHaveBeenCalled();
      expect(h.trajectory).not.toHaveBeenCalled();
    };

    beforeEach(() => vi.setSystemTime(new Date("2026-10-30T06:57:00Z"))); // KST 15:57

    it("그날 저장이 없으면 저장하고, 덮어쓰기 기록은 남기지 않는다", async () => {
      const r = await call("?save=1");
      expect(r.body).toMatchObject({ ok: true, persisted: true });
      expect(r.body.alreadySaved).toBeUndefined();
      expect(h.savedInfo).toHaveBeenCalledWith("20261030");
      expect(h.forceLog).not.toHaveBeenCalled();
      expect(h.save).toHaveBeenCalledTimes(1);
      expect(h.upsert).toHaveBeenCalledTimes(1);
      expect(h.trajectory).toHaveBeenCalledTimes(1);
    });

    it("그날 저장이 있으면 쓰지 않고 저장 시각을 응답하며 결과는 그대로 준다", async () => {
      h.savedInfo.mockResolvedValue(saved);
      const r = await call("?save=1");
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ ok: true, persisted: false, persistSkippedReason: "already_saved", alreadySaved: saved });
      expect(r.body.unsaved).toMatchObject({ closedDuringRun: false });
      expect(r.body.results).toBeDefined();
      expectNoWrites();
    });

    it("force 면 덮어쓰기 전에 기록을 남기고 저장한다", async () => {
      h.savedInfo.mockResolvedValue(saved);
      const r = await call("?save=1&force=true");
      expect(r.body).toMatchObject({ ok: true, persisted: true, alreadySaved: saved });
      expect(r.body.persistSkippedReason).toBeUndefined();
      expect(h.forceLog).toHaveBeenCalledTimes(1);
      expect(h.forceLog.mock.calls[0][0]).toBe("20261030");
      expect(h.forceLog.mock.calls[0][1]).toEqual(h.save.mock.calls[0][0].items.map((i: { symbol: string }) => i.symbol));
      expect(h.forceLog.mock.invocationCallOrder[0]).toBeLessThan(h.save.mock.invocationCallOrder[0]);
      expect(h.upsert).toHaveBeenCalledTimes(1);
      expect(h.trajectory).toHaveBeenCalledTimes(1);
    });

    it("force 라도 덮어쓰기 기록에 실패하면 쓰지 않는다", async () => {
      h.savedInfo.mockResolvedValue(saved);
      h.forceLog.mockRejectedValue(new Error("db down"));
      const r = await call("?save=1&force=true");
      expect(r.body).toMatchObject({ ok: true, persisted: false, persistSkippedReason: "force_log_failed" });
      expectNoWrites();
    });

    it("저장 여부를 확인하지 못하면 쓰지 않는다", async () => {
      h.savedInfo.mockRejectedValue(new Error("db down"));
      for (const query of ["?save=1", "?save=1&force=true"]) {
        const r = await call(query);
        expect(r.body).toMatchObject({ ok: true, persisted: false, persistSkippedReason: "save_check_failed" });
      }
      expectNoWrites();
    });

    it("저장 창 밖에서는 force 여도 쓰지 않고 저장 여부도 조회하지 않는다", async () => {
      vi.setSystemTime(new Date("2026-10-30T07:01:00Z")); // KST 16:01
      for (const query of ["?save=1", "?save=1&force=true"]) {
        const r = await call(query);
        expect(r.body).toMatchObject({ ok: true, persisted: false, persistSkippedReason: "after_hours_session" });
      }
      expect(h.savedInfo).not.toHaveBeenCalled();
      expect(h.forceLog).not.toHaveBeenCalled();
      expectNoWrites();
    });
  });

  // 불변식(2026-11-02): 같은 실행이 저장하는 스크리닝 항목 entry_close 와 day0 종가는 같은 값이다.
  it("저장하는 entry_close 와 day0 종가가 같고, 저장 직후 불변식 검사를 부른다", async () => {
    vi.setSystemTime(new Date("2026-10-30T06:40:00Z")); // KST 15:40
    await call("?save=1");
    const items = h.save.mock.calls[0][0].items as { symbol: string; entryClose: number }[];
    const day0 = h.upsert.mock.calls[0][0] as { symbol: string; close: number; days_after: number }[];
    expect(day0.length).toBeGreaterThan(0);
    for (const row of day0) {
      expect(row.days_after).toBe(0);
      expect(items.find((i) => i.symbol === row.symbol)?.entryClose).toBe(row.close);
    }
    expect(h.invariant).toHaveBeenCalledTimes(1);
    expect(h.invariant.mock.calls[0][1]).toEqual(day0.map((r) => ({ symbol: r.symbol, date: "20261030" })));
  });
});

// 윗꼬리 게이트 제거(2026-11-13) — 윗꼬리는 normal·aggressive 진입을 막지 않는다. 값은 계속 계산·저장한다.
describe("GET /api/screening/overnight — 윗꼬리는 진입 조건이 아니다", () => {
  // 최신이 0번. 종가가 과거로 갈수록 낮아 일봉·주봉 MA5>MA20>MA60>MA120 정배열이 된다(주봉도 같은 목을 쓴다).
  type Opts = { tailPct?: number; day0Volume?: number; bigCandle?: boolean; missingHigh?: boolean };
  function makeCandles({ tailPct = 10, day0Volume = 3000, bigCandle = true, missingHigh = false }: Opts = {}) {
    return Array.from({ length: 130 }, (_, i) => {
      const close = 10000 - i * 10;
      let open = close, high = close + 10, low = close - 10, vol = 1000;
      if (i === 0) {
        vol = day0Volume;
        high = missingHigh ? 0 : Math.round(close / (1 - tailPct / 100)); // (고가−종가)/고가 = tailPct
      }
      // 3거래일 전 장대양봉(시가 대비 +12%, 거래량 10배) — 조정기(1·2일 전)는 거래량·변동폭이 작아 신선도 4/4
      if (bigCandle && i === 3) { open = Math.round(close / 1.12); low = open - 10; vol = 10000; }
      return {
        stck_bsop_date: String(20261030 - i),
        stck_clpr: String(close), stck_oprc: String(open), stck_hgpr: String(high), stck_lwpr: String(low), acml_vol: String(vol),
      };
    });
  }
  const run = async (opts: Opts, query = "") => {
    h.stockDaily.mockResolvedValue(makeCandles(opts));
    return call(query);
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    h.configured = true;
    h.indexDaily.mockResolvedValue(okIndex);
    h.volumeRank.mockResolvedValue([{ mksc_shrn_iscd: "000001", hts_kor_isnm: "테스트", stck_prpr: "10000", prdy_ctrt: "5", acml_tr_pbmn: "2000000000", vol_tnrt: "10" }]);
    h.searchMaster.mockReturnValue([]);
    h.stockDetail = async () => ({ vol_tnrt: "10" });
    h.upsert.mockResolvedValue({ error: null });
    h.savedInfo.mockResolvedValue(null);
    h.forceLog.mockResolvedValue(undefined);
    h.supabase = { from: () => ({ upsert: h.upsert }) };
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-30T06:41:00Z")); // KST 15:41
  });

  afterEach(() => {
    vi.useRealTimers();
    h.stockDetail = null;
    h.supabase = null;
  });

  it("윗꼬리가 기존 기준(3.5%)을 넘어도 나머지를 통과하면 정석이다", async () => {
    const r = await run({ tailPct: 10 });
    expect(r.body.results.normal).toHaveLength(1);
    const s = r.body.results.normal[0];
    expect(s.metrics.tailRatio).toBeCloseTo(10, 0);
    expect(s.metrics.freshnessCount).toBe(4);
    expect(s.metrics.volumeRatio).toBeGreaterThanOrEqual(200);
    expect(s.reasons.some((x: string) => x.includes("판정 미사용"))).toBe(true);
    expect(r.body.results.exclude).toHaveLength(0);
  });

  it("신선도 0 이어도 윗꼬리가 커도 거래량 ≥200 이면 정석이다(2026-11-23)", async () => {
    const r = await run({ tailPct: 15, bigCandle: false, day0Volume: 3000 });
    expect(r.body.results.normal).toHaveLength(1);
    expect(r.body.results.normal[0].metrics.freshnessCount).toBe(0);
    expect(r.body.results.normal[0].metrics.tailRatio).toBeCloseTo(15, 0);
  });

  it("제외 사유에 '윗꼬리 비율 초과'를 쓰지 않는다", async () => {
    h.stockDetail = async () => ({ vol_tnrt: "1" }); // 회전율 미달로 제외
    const r = await run({ tailPct: 20 });
    expect(r.body.results.exclude).toHaveLength(1);
    const reasons: string[] = r.body.results.exclude[0].reasons;
    expect(reasons.some((x) => x.startsWith("회전율 기준 미달"))).toBe(true);
    expect(reasons.some((x) => x.includes("윗꼬리 비율 초과"))).toBe(false);
  });

  it("고가가 없으면 '윗꼬리 계산 불가'는 남지만 진입을 막지 않는다", async () => {
    const r = await run({ missingHigh: true });
    expect(r.body.results.normal).toHaveLength(1);
    expect(r.body.results.normal[0].reasons).toContain("윗꼬리 계산 불가 (참고값, 판정 미사용)");
    h.stockDetail = async () => ({ vol_tnrt: "1" });
    const ex = await run({ missingHigh: true });
    expect(ex.body.results.exclude[0].reasons).toContain("윗꼬리 계산 불가 (당일 일봉 고가 데이터 부족)");
  });

  it("정석·공격형 모두 tail_ratio 를 저장한다", async () => {
    await run({ tailPct: 10 }, "?save=1");
    const items = h.save.mock.calls[0][0].items as { classification: string; tailRatio: number | null }[];
    expect(items).toEqual([expect.objectContaining({ classification: "normal" })]);
    expect(items[0].tailRatio).toBeCloseTo(10, 0);
    vi.clearAllMocks();
    h.upsert.mockResolvedValue({ error: null });
    h.savedInfo.mockResolvedValue(null);
    await run({ tailPct: 15, bigCandle: false, day0Volume: 1700 }, "?save=1");
    const agg = h.save.mock.calls[0][0].items as { classification: string; tailRatio: number | null }[];
    expect(agg).toEqual([expect.objectContaining({ classification: "aggressive" })]);
    expect(agg[0].tailRatio).toBeCloseTo(15, 0);
  });

  // 2026-11-13 공격형 근거 — 거시 지표 문구가 정배열 문구를 대신하던 양자택일을 풀었다
  it("거시 지표 불안정이어도 공격형 근거에 정배열 충족이 남고, 분류 사유는 마지막 줄이다", async () => {
    // 코스닥 지수가 평평하면 이평선이 같아 정배열이 아니다 → reduceWeight
    h.indexDaily.mockResolvedValue(Array.from({ length: 130 }, (_, i) => ({ stck_bsop_date: String(20261030 - i), bstp_nmix_prpr: "800" })));
    const r = await run({ tailPct: 15, bigCandle: false, day0Volume: 1700 });
    expect(r.body.kosdaqState.reduceWeight).toBe(true);
    const s = r.body.results.aggressive[0];
    expect(s.metrics.freshnessCount).toBe(0);
    expect(s.reasons).toEqual([
      "거시 지표 불안정",
      "주봉·일봉 정배열 충족",
      expect.stringMatching(/^거래량 \d+%$/),
      "윗꼬리 15.0% (참고값, 판정 미사용)",
      "테마 신선도 0/4 (참고값, 판정 미사용)",
      "공격형 사유: 거래량 증가폭 완화(170%)",
    ]);
  });

  it("거시 지표가 정상이면 공격형 첫 줄도 '거시 지표 정상'이다", async () => {
    const r = await run({ tailPct: 15, bigCandle: false, day0Volume: 1700 });
    expect(r.body.results.aggressive[0].reasons[0]).toBe("거시 지표 정상");
    expect(r.body.results.aggressive[0].reasons).toContain("주봉·일봉 정배열 충족");
  });

  it("신선도를 채우고 거래량이 150~200% 면 분류 사유는 거래량 증가폭 완화다", async () => {
    // 당일 2200 / 직전 20일 평균 1450(장대양봉 10000 포함) ≈ 152% → 150~200% 구간
    const r = await run({ tailPct: 5, day0Volume: 2200 });
    const s = r.body.results.aggressive[0];
    expect(s.metrics.freshnessCount).toBeGreaterThanOrEqual(3);
    expect(s.reasons.at(-1)).toMatch(/^공격형 사유: 거래량 증가폭 완화\(\d+%\)$/);
  });

  it("지수 전일 대비를 이평선용 일봉의 직전 봉으로 계산한다(추가 호출 없음)", async () => {
    h.indexDaily.mockResolvedValue(Array.from({ length: 130 }, (_, i) => ({ stck_bsop_date: String(20261030 - i), bstp_nmix_prpr: i === 0 ? "808" : "800" })));
    const r = await run({});
    expect(h.indexDaily).toHaveBeenCalledTimes(2); // 코스닥·코스피 각 1회 — 늘지 않았다
    expect(r.body.kosdaqState.change).toBeCloseTo(8, 6);
    expect(r.body.kosdaqState.changeRate).toBeCloseTo(1, 6);
    expect(r.body.kospiState.changeRate).toBeCloseTo(1, 6);
  });

  // 2026-11-23(35-A) 신선도를 판정에서 뺐다. 정석 = 정배열 + 거래량 ≥200 + 하드 제외 없음,
  // 공격형 = 정배열 + 하드 제외 없음 + 거래량 150~200. 신선도는 참고값으로 계산·저장만 한다.
  // 픽스처: 장대양봉이 있으면 신선도 4, 직전 20일 평균 거래량 1450 / 없으면 신선도 0, 평균 1000.
  describe("분류 진리표 — 신선도 없앤 뒤", () => {
    const cls = (r: { body: any }) => {
      const b = r.body.results;
      const hit = (["normal", "aggressive", "exclude"] as const).filter((k) => b[k].length > 0);
      expect(hit).toHaveLength(1);
      return { bucket: hit[0], item: b[hit[0]][0] };
    };
    const cells = [
      { vol: "≥200", fresh: 4, opts: { day0Volume: 3000 }, expected: "normal" },
      { vol: "≥200", fresh: 0, opts: { day0Volume: 3000, bigCandle: false }, expected: "normal" },
      { vol: "150~200", fresh: 4, opts: { day0Volume: 2200 }, expected: "aggressive" },
      { vol: "150~200", fresh: 0, opts: { day0Volume: 1700, bigCandle: false }, expected: "aggressive" },
      { vol: "<150", fresh: 4, opts: { day0Volume: 1000 }, expected: "exclude" },
      { vol: "<150", fresh: 0, opts: { day0Volume: 1000, bigCandle: false }, expected: "exclude" },
    ] as const;

    for (const c of cells) {
      it(`정배열 · 거래량 ${c.vol} · 신선도 ${c.fresh} → ${c.expected}`, async () => {
        const { bucket, item } = cls(await run({ tailPct: 5, ...c.opts }));
        const v = item.metrics.volumeRatio as number;
        // 픽스처가 의도한 칸에 들어갔는지부터 확인한다
        expect(c.vol === "≥200" ? v >= 200 : c.vol === "150~200" ? v >= 150 && v < 200 : v < 150).toBe(true);
        expect(item.metrics.freshnessCount).toBe(c.fresh);
        expect(bucket).toBe(c.expected);
      });
    }

    it("정배열 미달이면 거래량 ≥200 이어도 제외다", async () => {
      h.stockDaily.mockResolvedValue(makeCandles({ tailPct: 5, day0Volume: 3000 }).map((c) => ({ ...c, stck_clpr: "10000" })));
      const { bucket, item } = cls(await call());
      expect(bucket).toBe("exclude");
      expect(item.reasons.some((x: string) => x.startsWith("정배열 미달"))).toBe(true);
    });

    it("정배열 미달이면 거래량 150~200 이어도 공격형이 아니다", async () => {
      h.stockDaily.mockResolvedValue(makeCandles({ tailPct: 5, day0Volume: 1700, bigCandle: false }).map((c) => ({ ...c, stck_clpr: "10000" })));
      const { bucket } = cls(await call());
      expect(bucket).toBe("exclude");
    });

    it("하드 제외면 거래량 ≥200·신선도 4 여도 제외다", async () => {
      h.stockDetail = async () => ({ vol_tnrt: "1" }); // 회전율 미달
      const { bucket, item } = cls(await run({ tailPct: 5, day0Volume: 3000 }));
      expect(bucket).toBe("exclude");
      expect(item.reasons.some((x: string) => x.startsWith("회전율 기준 미달"))).toBe(true);
    });

    it("하드 제외면 거래량 150~200 이어도 공격형이 아니다", async () => {
      h.stockDetail = async () => ({ vol_tnrt: "1" });
      const { bucket } = cls(await run({ tailPct: 5, day0Volume: 1700, bigCandle: false }));
      expect(bucket).toBe("exclude");
    });

    it("제외 사유에 신선도는 미달이 아니라 참고값으로 적는다", async () => {
      const { item } = cls(await run({ tailPct: 5, day0Volume: 1000, bigCandle: false }));
      expect(item.reasons.some((x: string) => x.includes("신선도") && x.includes("미달"))).toBe(false);
      expect(item.reasons).toContain("테마 신선도 0/4 (참고값, 판정 미사용)");
      expect(item.reasons.some((x: string) => x.startsWith("거래량 비율 미달"))).toBe(true);
    });

    it("정석·공격형 근거에 신선도는 참고값으로만 적고, 공격형 분류 사유는 거래량이다", async () => {
      const n = cls(await run({ tailPct: 5, day0Volume: 3000 }));
      const a = cls(await run({ tailPct: 5, day0Volume: 1700, bigCandle: false }));
      expect(n.item.reasons).toContain("테마 신선도 4/4 (참고값, 판정 미사용)");
      expect(a.item.reasons).toContain("테마 신선도 0/4 (참고값, 판정 미사용)");
      expect(n.item.reasons.some((x: string) => x.includes("미달"))).toBe(false);
      expect(a.item.reasons.at(-1)).toBe("공격형 사유: 거래량 증가폭 완화(170%)");
    });

    it("신선도는 계속 계산·저장한다", async () => {
      await run({ tailPct: 5, day0Volume: 1000 }, "?save=1");
      const items = h.save.mock.calls[0][0].items as { classification: string; freshnessCount: number | null }[];
      expect(items).toEqual([expect.objectContaining({ classification: "exclude", freshnessCount: 4 })]);
    });
  });

  // 2026-11-19 분석 상한 8 → 20, 단계별 수 로그
  describe("분석 상한 20 과 유니버스 로그", () => {
    const stock = (i: number, changeRate: number, tradingValue: number, volTnrt: number) => ({
      mksc_shrn_iscd: String(100000 + i), hts_kor_isnm: `종목${i}`, stck_prpr: "10000",
      prdy_ctrt: String(changeRate), acml_tr_pbmn: String(tradingValue), vol_tnrt: String(volTnrt),
    });
    const analyzedSymbols = (b: any) =>
      [...b.results.normal, ...b.results.aggressive, ...b.results.exclude].map((s: any) => s.symbol);
    const universeLine = () =>
      (console.log as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((c) => String(c[0])).find((l) => l.includes("Universe —"))!;
    const num = (line: string, key: string) => Number(line.match(new RegExp(`${key}=(\\d+)`))![1]);

    it("1차 후보를 먼저 넣고 등락률 ≥ 0 으로 채워 20개까지 분석하며, 등락률 < 0 은 넣지 않는다", async () => {
      h.stockDaily.mockResolvedValue(makeCandles({}));
      const primary = Array.from({ length: 12 }, (_, i) => stock(i, 5, 2_000_000_000, 50 - i)); // 3%·10억 통과
      const lowValue = Array.from({ length: 2 }, (_, i) => stock(20 + i, 5, 500_000_000, 99)); // 10억 미달 → 채움 후보
      const flat = Array.from({ length: 10 }, (_, i) => stock(30 + i, 1, 2_000_000_000, 30 - i)); // 등락률 1% → 채움 후보
      const negative = Array.from({ length: 4 }, (_, i) => stock(40 + i, -2, 2_000_000_000, 100)); // 회전율이 높아도 제외
      h.volumeRank.mockResolvedValue([...negative, ...flat, ...lowValue, ...primary]);
      const r = await call();
      const got = analyzedSymbols(r.body);
      expect(got).toHaveLength(20);
      for (const s of primary) expect(got).toContain(s.mksc_shrn_iscd);
      for (const s of negative) expect(got).not.toContain(s.mksc_shrn_iscd);
      // 채움은 회전율 순 — 10억 미달 2개(99), 등락률 1% 상위 6개(30~25)
      for (const s of [...lowValue, ...flat.slice(0, 6)]) expect(got).toContain(s.mksc_shrn_iscd);
      for (const s of flat.slice(6)) expect(got).not.toContain(s.mksc_shrn_iscd);

      const line = universeLine();
      expect(line).toContain("(상한 20)");
      expect([num(line, "M"), num(line, "P"), num(line, "F"), num(line, "D"), num(line, "C"), num(line, "L")]).toEqual([28, 12, 12, 4, 4, 20]);
      expect(num(line, "M")).toBe(num(line, "L") + num(line, "D") + num(line, "C"));
    });

    it("1차 후보가 상한을 넘으면 회전율 순으로 20개만 넣고 채우지 않는다", async () => {
      h.stockDaily.mockResolvedValue(makeCandles({}));
      const primary = Array.from({ length: 23 }, (_, i) => stock(i, 5, 2_000_000_000, 100 - i));
      const flat = [stock(50, 1, 2_000_000_000, 999)];
      h.volumeRank.mockResolvedValue([...flat, ...primary]);
      const r = await call();
      const got = analyzedSymbols(r.body);
      expect(got).toHaveLength(20);
      expect(got).not.toContain(flat[0].mksc_shrn_iscd);
      for (const s of primary.slice(20)) expect(got).not.toContain(s.mksc_shrn_iscd);
      const line = universeLine();
      expect([num(line, "M"), num(line, "P"), num(line, "F"), num(line, "D"), num(line, "C"), num(line, "L")]).toEqual([24, 23, 1, 0, 4, 20]);
      expect(num(line, "M")).toBe(num(line, "L") + num(line, "D") + num(line, "C"));
    });

    it("상한에 못 미치면 상한 탈락은 0 이고 M = L + D 다", async () => {
      h.stockDaily.mockResolvedValue(makeCandles({}));
      h.volumeRank.mockResolvedValue([
        ...Array.from({ length: 3 }, (_, i) => stock(i, 5, 2_000_000_000, 10)),
        ...Array.from({ length: 2 }, (_, i) => stock(10 + i, 0, 2_000_000_000, 10)), // 등락률 0 은 채움 대상
        ...Array.from({ length: 5 }, (_, i) => stock(20 + i, -1, 2_000_000_000, 10)),
      ]);
      const r = await call();
      expect(analyzedSymbols(r.body)).toHaveLength(5);
      const line = universeLine();
      expect([num(line, "M"), num(line, "P"), num(line, "F"), num(line, "D"), num(line, "C"), num(line, "L")]).toEqual([10, 3, 2, 5, 0, 5]);
    });
  });

  it("정배열이 아니면 윗꼬리와 무관하게 제외다", async () => {
    h.stockDaily.mockResolvedValue(makeCandles({ tailPct: 1 }).map((c) => ({ ...c, stck_clpr: "10000" })));
    const r = await call();
    expect(r.body.results.normal).toHaveLength(0);
    expect(r.body.results.aggressive).toHaveLength(0);
    expect(r.body.results.exclude[0].reasons.some((x: string) => x.startsWith("정배열 미달"))).toBe(true);
  });
});
