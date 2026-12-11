import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// 저장 실행 분류 골든 테스트(59-A). 고정 KIS 응답으로 GET ?save=1 을 돌려 응답 JSON 전체·저장 payload·day0 payload 를
// 스냅샷으로 고정한다. 저장 체인을 나누는 리팩토링 전후에 이 파일이 그대로 통과해야 한다 — 프로덕션 코드는 바꾸지 않는다.
// 시각은 모두 2026-10-30(금) KST 로 적는다. UTC = KST − 9시간.
const h = vi.hoisted(() => ({
  indexDaily: vi.fn(),
  volumeRank: vi.fn(),
  stockDaily: vi.fn(),
  stockWeekly: vi.fn(),
  stockDetail: vi.fn(),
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
}));

vi.mock("@/server/kis/config", () => ({ kisConfig: { quote: { configured: true }, cronSecret: undefined } }));
// 저장 창 판정은 실제 함수를 쓰고 시각만 fake timer 로 움직인다
vi.mock("@/server/kis/rest-client", async () => {
  const actual = await vi.importActual<typeof import("@/server/kis/rest-client")>("@/server/kis/rest-client");
  return {
    getKSTPersistWindow: actual.getKSTPersistWindow,
    kstAfterHoursPriceWarning: actual.kstAfterHoursPriceWarning,
    getDomesticIndexDaily: h.indexDaily,
    getDomesticVolumeRank: h.volumeRank,
    getDomesticStockDaily: h.stockDaily,
    getDomesticStockWeekly: h.stockWeekly,
    getDomesticStockDetail: h.stockDetail,
  };
});
vi.mock("@/lib/stocks/search-master", () => ({ getSearchMaster: () => [] }));
vi.mock("@/server/screening/storage", () => ({
  saveScreeningResult: h.save,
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
vi.mock("@/lib/supabase/client", () => ({ getSupabaseAdmin: () => ({ from: () => ({ upsert: h.upsert }) }) }));
vi.mock("@/server/screening/recapture", () => ({ getRecaptureInfo: async () => ({}) }));
vi.mock("@/server/screening/entry-invariant", () => ({ warnEntryDay0Mismatches: h.invariant }));
vi.mock("@/server/screening/rate-limit-retry", () => ({ withRateLimitRetry: (fn: () => unknown) => fn(), isRateLimitError: () => false }));

import { GET } from "./route";

// 지수: 10/30 까지 130봉 우상향 → 코스닥·코스피 정배열(거시 지표 정상)
const okIndex = Array.from({ length: 130 }, (_, i) => ({ stck_bsop_date: String(20261030 - i), bstp_nmix_prpr: String(1000 - i) }));

type CandleOpts = { bars?: number; falling?: boolean; day0Volume?: number; bigCandle?: boolean };
/** 최신이 0번. 기본은 종가가 과거로 갈수록 10원씩 낮아 MA5>MA20>MA60>MA120(정배열), 거래량 1000(20일 평균 1000). */
function candles({ bars = 130, falling = false, day0Volume = 1000, bigCandle = false }: CandleOpts = {}) {
  return Array.from({ length: bars }, (_, i) => {
    const close = falling ? 10000 + i * 10 : 10000 - i * 10;
    let open = close, high = close + 10, low = close - 10, vol = 1000;
    if (i === 0) { vol = day0Volume; high = Math.round(close / 0.95); } // 윗꼬리 5%
    // 3거래일 전 장대양봉(+12%, 거래량 10배) — 1·2일 전 조정기는 거래량·변동폭이 작아 신선도 4/4
    if (bigCandle && i === 3) { open = Math.round(close / 1.12); low = open - 10; vol = 10000; }
    return { stck_bsop_date: String(20261030 - i), stck_clpr: String(close), stck_oprc: String(open), stck_hgpr: String(high), stck_lwpr: String(low), acml_vol: String(vol) };
  });
}

type Fixture = { name: string; changeRate: number; volTnrt: number; daily: CandleOpts; weeklyBars?: number; detail?: Record<string, string> };
// 회전율(vol_tnrt) 내림차순이 분석 순서다. 가격 10,000원·거래대금 20억으로 모두 1차 후보(등락률 ≥3%)
const FIXTURES: Record<string, Fixture> = {
  "000010": { name: "정석종목", changeRate: 5, volTnrt: 30, daily: { day0Volume: 3000, bigCandle: true }, detail: { frgn_ntby_qty: "200", acml_vol: "1000" } }, // 300% + 신선도 4 + 외국인 대량 순매수
  "000020": { name: "정석경계", changeRate: 5, volTnrt: 29, daily: { day0Volume: 2000 } }, // 정확히 200% → 정석
  "000030": { name: "공격형하한", changeRate: 5, volTnrt: 28, daily: { day0Volume: 1500 } }, // 정확히 150% → 공격형
  "000040": { name: "공격형미달", changeRate: 5, volTnrt: 27, daily: { day0Volume: 1490 } }, // 149% → 제외(거래량 비율 미달)
  "000050": { name: "회전율미달", changeRate: 5, volTnrt: 26, daily: { day0Volume: 3000 }, detail: { vol_tnrt: "1" } }, // 하드 제외: 회전율
  "000060": { name: "경고과열", changeRate: 5, volTnrt: 25, daily: { day0Volume: 3000 }, detail: { mrkt_warn_cls_code: "02", short_over_yn: "Y" } }, // 하드 제외: 투자경고·단기과열
  "000070": { name: "상한가근접", changeRate: 26, volTnrt: 24, daily: { day0Volume: 3000 } }, // 하드 제외: 상한가 근접(+25%↑)
  "000080": { name: "이력부족", changeRate: 5, volTnrt: 23, daily: { bars: 100 } }, // 120봉 미만 → 분석 보류(excludedNotice)
  "000090": { name: "역배열", changeRate: 5, volTnrt: 22, daily: { falling: true, day0Volume: 3000 } }, // 정배열 미달 → 제외
};
// 이름의 ETF 접두어로 분석 전에 조용히 버려진다(결과 어디에도 없음)
const DROPPED = { mksc_shrn_iscd: "000100", hts_kor_isnm: "KODEX 테스트", stck_prpr: "10000", prdy_ctrt: "5", acml_tr_pbmn: "2000000000", vol_tnrt: "99" };

const rankRow = (symbol: string, f: Fixture) => ({
  mksc_shrn_iscd: symbol, hts_kor_isnm: f.name, stck_prpr: "10000", prdy_ctrt: String(f.changeRate), acml_tr_pbmn: "2000000000", vol_tnrt: String(f.volTnrt),
});

async function call(query: string) {
  const res = await GET(new Request(`http://localhost/api/screening/overnight${query}`));
  return { status: res.status, body: await res.json() };
}

const summary = {
  ok: true, universe: 9, analyzed: 9, todayBarMissing: [], todayBarMismatch: [], todayBarVolumeDiff: [], failed: [],
  todayEvents: { rebound: 1 }, kisCalls: 9, durationMs: 1000, writeError: null,
  written: { watch: 9, rallies: 0, events: 1 },
  boxBreak: { error: null, held: [], conflicts: [], recovered: [], unconfirmed: [] },
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-30T06:41:00Z")); // KST 15:41:00
  h.indexDaily.mockResolvedValue(okIndex);
  // 평균거래량 순위("0")와 거래대금 순위("3") — 두 번째는 중복 1건 + ETF 1건(병합에서 중복 제거)
  h.volumeRank.mockImplementation(async (kind: string) =>
    kind === "0" ? Object.entries(FIXTURES).map(([s, f]) => rankRow(s, f)) : [rankRow("000010", FIXTURES["000010"]), DROPPED]
  );
  h.stockDetail.mockImplementation(async (s: string) => ({ vol_tnrt: "10", mrkt_warn_cls_code: "00", lstn_stcn: "1000000", acml_vol: "3000", frgn_ntby_qty: "0", ...FIXTURES[s].detail }));
  h.stockDaily.mockImplementation(async (s: string) => candles(FIXTURES[s].daily));
  h.stockWeekly.mockImplementation(async (s: string) => candles({ bars: FIXTURES[s].weeklyBars ?? 130, falling: FIXTURES[s].daily.falling }));
  h.save.mockResolvedValue({ supabaseSaved: true });
  h.savedInfo.mockResolvedValue(null);
  h.upsert.mockResolvedValue({ error: null });
  h.trajectory.mockResolvedValue({ processed: 6, skipped: 0, targets: 6, candidates: 6, todaySkipped: { groups: 0, symbols: 0, reason: null } });
  h.pullback.mockResolvedValue(summary);
  h.observation.mockResolvedValue(undefined);
  h.tags.mockResolvedValue({ tags: {}, stored: 0, line: "대상 3" });
  h.snapshot.mockResolvedValue("ok");
});

afterEach(() => vi.useRealTimers());

describe("저장 실행 분류 골든(59-A) — KST 15:41 GET ?save=1", () => {
  it("버킷 구성: 분기마다 어느 종목이 들어가는지", async () => {
    const { status, body } = await call("?save=1");
    expect(status).toBe(200);
    const sym = (xs: { symbol: string }[]) => xs.map((x) => x.symbol);
    expect({
      normal: sym(body.results.normal),
      aggressive: sym(body.results.aggressive),
      exclude: sym(body.results.exclude),
      excludedNotice: sym(body.excludedNotice),
    }).toEqual({
      normal: ["000010", "000020"],
      aggressive: ["000030"],
      exclude: ["000040", "000050", "000060", "000070", "000090"],
      excludedNotice: ["000080"],
    });
  });

  it("응답 JSON 전체(버킷·사유 문장·metrics)", async () => {
    const { body } = await call("?save=1");
    expect(body).toMatchSnapshot();
  });

  it("saveScreeningResult payload 전체", async () => {
    await call("?save=1");
    expect(h.save).toHaveBeenCalledTimes(1);
    expect(h.save.mock.calls[0]).toMatchSnapshot();
  });

  it("day0 궤적 upsert payload 전체", async () => {
    await call("?save=1");
    expect(h.upsert).toHaveBeenCalledTimes(1);
    expect(h.upsert.mock.calls[0]).toMatchSnapshot();
  });

  it("판정 기록 payload 전체", async () => {
    await call("?save=1");
    expect(h.recordJudgments).toHaveBeenCalledTimes(1);
    expect(h.recordJudgments.mock.calls[0]).toMatchSnapshot();
  });
});

// 단계 이름 → 호출 기록. 이후 단계가 불렸는지를 순서까지 본다
function recordStages() {
  const order: string[] = [];
  const wrap = (name: string, fn: ReturnType<typeof vi.fn>) => {
    const impl = fn.getMockImplementation();
    fn.mockImplementation(async (...a: unknown[]) => (order.push(name), impl ? impl(...a) : undefined));
  };
  wrap("save", h.save);
  wrap("day0", h.upsert);
  wrap("trajectory", h.trajectory);
  wrap("pullback", h.pullback);
  wrap("observation", h.observation);
  wrap("tags", h.tags);
  wrap("snapshot", h.snapshot);
  return order;
}

describe("저장 체인 실패 표(59-A) — 실패 단계 뒤에 무엇이 불리는가", () => {
  const ALL = ["save", "day0", "trajectory", "pullback", "observation", "tags", "snapshot"];
  const PULLBACK_OK =
    "ok | 대상 9 계산 9 오늘 봉 없음 0 불일치 0 거래량 차이 0 실패 0 / 오늘 사건 1 저장 1 / KIS 9회 1000ms / box_break 보류 0 불일치 0 재처리 0 근거없음 0";

  it.each([
    {
      case: "정상",
      arrange: () => {},
      status: 200, order: ALL, pullback: PULLBACK_OK, snapshotArg: PULLBACK_OK,
    },
    {
      case: "save 실패(supabaseSaved false)",
      arrange: () => h.save.mockResolvedValue({ supabaseSaved: false }),
      // 저장 실패여도 day0·궤적 갱신은 돈다. 눌림 감시부터 건너뛴다
      status: 200, order: ["save", "day0", "trajectory"], pullback: "skipped: screening_save_failed", snapshotArg: null,
    },
    {
      case: "day0 upsert 실패",
      arrange: () => h.upsert.mockResolvedValue({ error: { message: "x" } }),
      status: 200, order: ["save", "day0", "trajectory"], pullback: "skipped: day0_save_failed", snapshotArg: null,
    },
    {
      case: "궤적 갱신 throw",
      arrange: () => h.trajectory.mockRejectedValue(new Error("traj")),
      status: 200, order: ["save", "day0", "trajectory"], pullback: "skipped: trajectory_update_failed", snapshotArg: null,
    },
    {
      case: "눌림 감시 throw",
      arrange: () => h.pullback.mockRejectedValue(new Error("kis down")),
      // 눌림 감시 실패는 격리된다 — 관찰·태그·스냅샷은 그대로 돈다
      status: 200, order: ALL, pullback: "failed: run_error", snapshotArg: "failed: run_error",
    },
    {
      case: "스냅샷 throw",
      arrange: () => h.snapshot.mockRejectedValue(new Error("disk")),
      // 현재 동작: writeDailySnapshot 은 실제로는 예외를 삼키지만, 던지면 바깥 catch 로 가 503 critical_error 가 된다.
      // 저장·궤적·눌림 감시는 이미 끝난 뒤다(특성 고정, 동작 변경 아님)
      status: 503, order: ALL, pullback: undefined, snapshotArg: PULLBACK_OK,
    },
  ])("$case", async ({ arrange, status, order, pullback, snapshotArg }) => {
    arrange();
    const seen = recordStages();
    const r = await call("?save=1");
    expect(r.status).toBe(status);
    expect(seen).toEqual(order);
    expect(r.body.pullback).toEqual(pullback);
    if (snapshotArg === null) expect(h.snapshot).not.toHaveBeenCalled();
    else expect(h.snapshot.mock.calls).toEqual([["20261030", snapshotArg]]);
    if (status === 503) expect(r.body).toEqual({ ok: false, error: "screening_failed", reason: "critical_error", detail: "disk", failedAt: "2026-10-30T06:41:00.000Z" });
  });
});

describe("저장 창 경계(59-A) — 조회 시작과 저장 직전 두 시각", () => {
  // 첫 종목 상세를 받는 동안 2초가 지난다(그 뒤 시각 고정)
  const startAndAdvance = (startUtc: string) => {
    vi.setSystemTime(new Date(startUtc));
    let advanced = false;
    const detail = h.stockDetail.getMockImplementation()!;
    h.stockDetail.mockImplementation(async (s: string) => {
      if (!advanced) { advanced = true; vi.setSystemTime(new Date(Date.now() + 2000)); }
      return detail(s);
    });
  };

  it("KST 15:39:59 시작 → 15:40:01 저장 직전: 시작 시각이 창 밖이라 저장하지 않는다(실행 중 닫힘 아님)", async () => {
    startAndAdvance("2026-10-30T06:39:59Z");
    const r = await call("?save=1");
    expect(r.status).toBe(200);
    expect({ persisted: r.body.persisted, reason: r.body.persistSkippedReason, unsaved: r.body.unsaved, pullback: r.body.pullback }).toEqual({
      persisted: false, reason: "before_scheduled_run", unsaved: { items: 9, day0: 8, closedDuringRun: false }, pullback: "skipped: before_scheduled_run",
    });
    expect([h.savedInfo, h.save, h.upsert, h.trajectory, h.pullback, h.snapshot].map((f) => f.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it("KST 15:59:59 시작 → 16:00:01 저장 직전: 실행 중 창이 닫혀 저장하지 않는다", async () => {
    startAndAdvance("2026-10-30T06:59:59Z");
    const r = await call("?save=1");
    expect(r.status).toBe(200);
    expect({ persisted: r.body.persisted, reason: r.body.persistSkippedReason, unsaved: r.body.unsaved, pullback: r.body.pullback }).toEqual({
      persisted: false, reason: "after_hours_session", unsaved: { items: 9, day0: 8, closedDuringRun: true }, pullback: "skipped: after_hours_session",
    });
    // 시작 시각은 창 안이라 이미 저장 여부는 조회했지만 쓰지는 않는다
    expect([h.savedInfo, h.save, h.upsert, h.trajectory, h.pullback, h.snapshot].map((f) => f.mock.calls.length)).toEqual([1, 0, 0, 0, 0, 0]);
    expect(r.body.priceWarning).toBe("after_hours");
  });

  it("KST 15:40:00 시작·저장은 창 안 — 저장한다", async () => {
    vi.setSystemTime(new Date("2026-10-30T06:40:00Z"));
    const r = await call("?save=1");
    expect(r.body.persisted).toBe(true);
    expect(h.save).toHaveBeenCalledTimes(1);
  });
});
