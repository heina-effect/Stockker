// @vitest-environment node
// 56 수집기 가짜 응답 테스트. 실제 KIS·Supabase·.env 를 쓰지 않고, 파일은 모두 tmp 아래에만 만든다.
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { cachedToken, collectIndex, collectInvestor, isCompleteFile, LIMITS, PREREG, prevDay, runCollect } from "./u12-collect.mjs";

const PREREG_TEXT = await readFile(path.join(process.cwd(), PREREG.file)); // 원문은 읽기만 한다
expect(createHash("sha256").update(PREREG_TEXT).digest("hex")).toBe(PREREG.sha256);

const env = {
  KIS_APP_KEY_PROD: "secret-appkey-123",
  KIS_APP_SECRET_PROD: "secret-appsecret-456",
  KIS_TOKEN_ENCRYPTION_KEY: "secret-enc-789",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_abc",
};
const TOKEN = "secret-token-xyz";
const EARLY = () => new Date("2026-12-08T05:00:00Z"); // 14:00 KST
const AT_1535 = () => new Date("2026-12-08T06:35:00Z");

// 평일만 거래일로 둔 가짜 달력
const TRADING = (() => {
  const out = [];
  for (let t = Date.UTC(2026, 3, 1); t <= Date.UTC(2026, 11, 31); t += 864e5) {
    const d = new Date(t);
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) out.push(d.toISOString().slice(0, 10).replaceAll("-", ""));
  }
  return out;
})();

async function setup({ prereg = PREREG_TEXT, snapshot = null } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "u12-root-"));
  await mkdir(path.join(root, ".work", "prereg"), { recursive: true });
  await writeFile(path.join(root, PREREG.file), prereg);
  if (snapshot) {
    await mkdir(path.join(root, ".work", "daily"), { recursive: true });
    await writeFile(path.join(root, ".work", "daily", "20261208.json"), JSON.stringify(snapshot));
  }
  const rawDir = path.join(root, "out", "u12", "raw");
  return { root, rawDir, runsDir: path.join(root, "out", "u12", "runs") };
}

const ITEMS = [
  { id: 1, symbol: "000001", name: "가", date: "20260703", classification: "exclude", change_rate: 20, volume_ratio: 300, entry_close: 1000 },
  { id: 2, symbol: "000001", name: "가", date: "20260710", classification: "normal", change_rate: 10, volume_ratio: 250, entry_close: 1100 },
  { id: 3, symbol: "000001", name: "가", date: "20261120", classification: "exclude", change_rate: 5, volume_ratio: 200, entry_close: 1200 },
  { id: 4, symbol: "000002", name: "나", date: "20261015", classification: "aggressive", change_rate: 8, volume_ratio: 180, entry_close: 500 },
  { id: 5, symbol: "000003", name: "다", date: "20260706", classification: "exclude", change_rate: 9, volume_ratio: 150, entry_close: 700 }, // 07-08 전 — 수급 대상 아님
];

/** 가짜 KIS: 투자자는 기준일부터 30거래일, 지수는 [date1, date2] 안 최근 50거래일(최신순). 호출을 기록한다. */
function fakeKis({ onInvestor, onIndex, leak = false } = {}) {
  const calls = [];
  const request = async (url, init) => {
    calls.push({ url, init });
    const u = new URL(url);
    const p = Object.fromEntries(u.searchParams);
    const tr = init.headers.tr_id;
    let body;
    if (tr === "FHPTJ04160001") {
      const custom = onInvestor?.(p, calls.length);
      if (custom) return custom;
      const days = TRADING.filter((d) => d <= p.FID_INPUT_DATE_1).slice(-30).reverse();
      body = {
        rt_cd: "0", msg_cd: "MCA00000", msg1: "정상처리 되었습니다.",
        output1: { stck_prpr: "1000", ...(leak ? { note: `토큰 ${TOKEN} 앱키 ${env.KIS_APP_KEY_PROD}`, appsecret: env.KIS_APP_SECRET_PROD } : {}) },
        output2: days.map((d) => ({ stck_bsop_date: d, stck_clpr: "1000", acml_vol: "10", acml_tr_pbmn: "10000", frgn_ntby_qty: "1", frgn_ntby_tr_pbmn: "2", orgn_ntby_qty: "-1", orgn_ntby_tr_pbmn: "-3" })),
      };
    } else if (tr === "FHKUP03500100") {
      const custom = onIndex?.(p, calls.length);
      if (custom) return custom;
      const days = TRADING.filter((d) => d >= p.FID_INPUT_DATE_1 && d <= p.FID_INPUT_DATE_2).slice(-50).reverse();
      body = { rt_cd: "0", msg_cd: "MCA00000", msg1: "정상", output1: { bstp_nmix_prpr: "900" }, output2: days.map((d) => ({ stck_bsop_date: d, bstp_nmix_oprc: "880", bstp_nmix_prpr: "900", acml_vol: "1" })) };
    } else throw new Error(`unexpected tr ${tr}`);
    return { ok: true, status: 200, json: async () => body };
  };
  return { request, calls };
}

const base = (dirs, extra = {}) => ({
  ...dirs,
  env,
  getToken: async () => TOKEN,
  selectItems: async () => ITEMS,
  now: EARLY,
  wait: async () => {},
  log: () => {},
  ...extra,
});

// 앱 auth.ts 의 encrypt 와 같은 방식으로 만든 캐시 문자열
const encrypt = (token, key = env.KIS_TOKEN_ENCRYPTION_KEY) => {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", createHash("sha256").update(key, "utf8").digest(), iv);
  const data = Buffer.concat([c.update(JSON.stringify(token), "utf8"), c.final()]);
  return JSON.stringify({ iv: iv.toString("base64"), authTag: c.getAuthTag().toString("base64"), data: data.toString("base64") });
};

describe("u12-collect 토큰 캐시 (56, 54 와 같은 규칙)", () => {
  const t0 = Date.parse("2026-12-08T05:00:00Z");
  it("유효기간이 5분 넘게 남은 토큰만, 정확히 5분이면 쓰지 않는다", () => {
    expect(cachedToken(encrypt({ accessToken: TOKEN, expiresAt: "2026-12-08T05:05:00Z" }), env.KIS_TOKEN_ENCRYPTION_KEY, t0)).toBeNull();
    expect(cachedToken(encrypt({ accessToken: TOKEN, expiresAt: "2026-12-08T05:05:01Z" }), env.KIS_TOKEN_ENCRYPTION_KEY, t0)).toBe(TOKEN);
  });
  it("키가 다르거나 형식이 깨지면 null(발급하지 않고 중단)", () => {
    expect(cachedToken(encrypt({ accessToken: TOKEN, expiresAt: "2026-12-09T00:00:00Z" }, "other-key"), env.KIS_TOKEN_ENCRYPTION_KEY, t0)).toBeNull();
    expect(cachedToken("", env.KIS_TOKEN_ENCRYPTION_KEY, t0)).toBeNull();
    expect(cachedToken(encrypt({ accessToken: "", expiresAt: "2026-12-09T00:00:00Z" }), env.KIS_TOKEN_ENCRYPTION_KEY, t0)).toBeNull();
  });
});

describe("u12-collect 가드 (56)", () => {
  it("사전 등록 해시가 다르면 아무것도 호출하지 않는다", async () => {
    const dirs = await setup({ prereg: Buffer.concat([PREREG_TEXT, Buffer.from(" ")]) });
    const k = fakeKis();
    let selected = 0;
    await expect(runCollect(base(dirs, { request: k.request, selectItems: async () => (selected++, ITEMS) }))).rejects.toMatchObject({ code: "prereg_hash_mismatch" });
    expect(k.calls).toHaveLength(0);
    expect(selected).toBe(0);
  });

  it("15:35 KST 부터는 오늘 save_run 스냅샷이 있어야 한다(없거나 script 면 호출 0)", async () => {
    for (const snapshot of [null, { date: "20261208", source: "script" }, { date: "20261207", source: "save_run" }]) {
      const dirs = await setup({ snapshot });
      const k = fakeKis();
      await expect(runCollect(base(dirs, { request: k.request, now: AT_1535 }))).rejects.toMatchObject({ code: "save_run_not_confirmed" });
      expect(k.calls).toHaveLength(0);
    }
    const dirs = await setup({ snapshot: { date: "20261208", source: "save_run" } });
    const k = fakeKis();
    const s = await runCollect(base(dirs, { request: k.request, now: AT_1535 }));
    expect(s.aborted).toBeNull();
  });

  it("실행 중 15:35 를 넘기면 다음 호출 전에 멈추고, 그 대상은 완료 파일이 없다", async () => {
    const dirs = await setup();
    let t = Date.parse("2026-12-08T06:34:58Z");
    const k = fakeKis();
    const s = await runCollect(base(dirs, { request: async (u, i) => ((t += 1000), k.request(u, i)), now: () => new Date(t) }));
    expect(s.aborted).toBe("save_run_not_confirmed");
    const files = await readdir(dirs.rawDir);
    expect(files.filter((f) => f.endsWith(".json") && !f.endsWith(".error.json") && f !== "items.json")).toEqual([]);
    expect(files).toContain("index-0001.error.json");
  });

  it("캐시 토큰이 없으면 호출하지 않고, 실행 중 사라지면 멈춘다", async () => {
    const dirs = await setup();
    const k = fakeKis();
    await expect(runCollect(base(dirs, { request: k.request, getToken: async () => null }))).rejects.toMatchObject({ code: "no_cached_token" });
    expect(k.calls).toHaveLength(0);
    let n = 0;
    const s = await runCollect(base(dirs, { request: k.request, getToken: async () => (++n <= 2 ? TOKEN : null) }));
    expect(s.aborted).toBe("no_cached_token");
    expect(s.complete).toEqual([]);
    expect(k.calls).toHaveLength(1);
  });

  it("HTTPS 만 쓰고 리다이렉트는 따르지 않는다(redirect: error)", async () => {
    const dirs = await setup();
    const k = fakeKis();
    await runCollect(base(dirs, { request: k.request }));
    expect(k.calls.every((c) => c.url.startsWith("https://openapi.koreainvestment.com:9443/") && c.init.redirect === "error")).toBe(true);
  });
});

describe("u12-collect 수집 (56)", () => {
  it("투자자: 마지막 포착일을 기준일로 30거래일씩 거슬러 07-10 까지, 기준일은 가장 오래된 날 전날", async () => {
    const k = fakeKis();
    const kisGet = async (ep, params) => {
      const r = await k.request(`https://x${ep.endpoint}?${new URLSearchParams(params)}`, { headers: { tr_id: ep.tr } });
      return { status: 200, body: await r.json() };
    };
    const f = await collectInvestor({ symbol: "000001", neededDates: ["20260710", "20261120"] }, kisGet);
    const anchors = f.pages.map((p) => p.anchor);
    expect(anchors[0]).toBe("20261120");
    for (let i = 1; i < anchors.length; i++) expect(anchors[i]).toBe(prevDay(f.pages[i - 1].output2.at(-1).stck_bsop_date));
    expect(f.coverage.from <= "20260710").toBe(true);
    expect(f.coverage).toMatchObject({ to: "20261120", firstAnchor: "20261120", neededFrom: "20260710", missingNeeded: [] });
    expect(new Set(f.rows.map((r) => r.stck_bsop_date)).size).toBe(f.rows.length);
    expect(f.calls).toBe(anchors.length);
    expect(f.units["*_ntby_tr_pbmn"]).toMatch(/^백만원/);
  });

  it("지수: 12-07 부터 90일 창으로 거슬러 07-01 까지, 07-01 행을 받으면 끝(범위 밖 행은 버림)", async () => {
    const k = fakeKis();
    const kisGet = async (ep, params) => {
      const r = await k.request(`https://x${ep.endpoint}?${new URLSearchParams(params)}`, { headers: { tr_id: ep.tr } });
      return { status: 200, body: await r.json() };
    };
    const f = await collectIndex("1001", kisGet);
    expect(f.pages[0]).toMatchObject({ date2: "20261207" });
    expect(f.pages.every((p) => p.date1 >= "20260701")).toBe(true);
    expect(f.coverage).toEqual({ from: "20260701", to: "20261207" });
    expect(f.rows.length).toBe(TRADING.filter((d) => d >= "20260701" && d <= "20261207").length);
    expect(f.fields).toMatchObject({ open: "bstp_nmix_oprc", close: "bstp_nmix_prpr" });
  });

  it("지수: 요청 시작일이 휴장이라 정확히 못 맞아도 시작일 창이 빈 응답이면 완료", async () => {
    const k = fakeKis({
      onIndex: (p) => {
        const days = TRADING.filter((d) => d >= p.FID_INPUT_DATE_1 && d <= p.FID_INPUT_DATE_2 && d !== "20260701").slice(-50).reverse();
        const body = { rt_cd: "0", output2: days.map((d) => ({ stck_bsop_date: d, bstp_nmix_prpr: "1" })) };
        return { ok: true, status: 200, json: async () => body };
      },
    });
    const kisGet = async (ep, params) => ({ status: 200, body: await (await k.request(`https://x${ep.endpoint}?${new URLSearchParams(params)}`, { headers: { tr_id: ep.tr } })).json() });
    const f = await collectIndex("0001", kisGet);
    expect(f.coverage.from).toBe("20260702");
    expect(f.pages.at(-1)).toMatchObject({ date1: "20260701", output2: [] });
  });

  it("전체 실행: 07-08~11-20 포착 종목만 수급 대상, 파일 이름·스키마·해시·단위 보존, items 는 DB 행 그대로", async () => {
    const dirs = await setup();
    const k = fakeKis();
    const s = await runCollect(base(dirs, { request: k.request }));
    expect(s.complete).toEqual(["0001", "1001", "000001", "000002"]);
    expect(s.calls).toBe(k.calls.length);
    const files = (await readdir(dirs.rawDir)).sort();
    expect(files).toEqual(["index-0001.json", "index-1001.json", "investor-000001.json", "investor-000002.json", "items.json"]);
    const items = JSON.parse(await readFile(path.join(dirs.rawDir, "items.json"), "utf8"));
    expect(items).toMatchObject({ schema: "u12-items/1", status: "complete", prereg: PREREG, range: { from: "20260702", to: "20261120" }, count: 5 });
    expect(items.rows).toEqual(ITEMS); // 07-03·07-06 행도 그대로(제외 규칙은 측정기가 적용)
    const inv = JSON.parse(await readFile(path.join(dirs.rawDir, "investor-000001.json"), "utf8"));
    expect(inv).toMatchObject({ schema: "u12-investor/1", status: "complete", symbol: "000001", neededDates: ["20260710", "20261120"], source: { tr: "FHPTJ04160001" } });
    const runs = await readdir(dirs.runsDir);
    expect(runs).toHaveLength(1);
  });

  it("이어받기: 완료 파일은 건너뛰고(호출 0), items 는 다시 조회하지 않으며, 완료 파일은 덮지 않는다", async () => {
    const dirs = await setup();
    await runCollect(base(dirs, { request: fakeKis().request }));
    const before = await readFile(path.join(dirs.rawDir, "investor-000001.json"), "utf8");
    const k = fakeKis();
    let selected = 0;
    const s = await runCollect(base(dirs, { request: k.request, selectItems: async () => (selected++, ITEMS) }));
    expect(k.calls).toHaveLength(0);
    expect(selected).toBe(0);
    expect(s.skipped).toEqual(["0001", "1001", "000001", "000002"]);
    expect(await readFile(path.join(dirs.rawDir, "investor-000001.json"), "utf8")).toBe(before);
  });

  it("오류: 실패 종목은 .error.json 만 남고 완료로 보이지 않으며, 다음 실행이 그 종목만 다시 받는다", async () => {
    const dirs = await setup();
    const bad = fakeKis({ onInvestor: (p) => (p.FID_INPUT_ISCD === "000002" ? { ok: false, status: 500, json: async () => ({ rt_cd: "1", msg_cd: "EGW00123", msg1: "기간이 만료된 token" }) } : null) });
    const s1 = await runCollect(base(dirs, { request: bad.request }));
    expect(s1.failed).toEqual([{ key: "000002", code: "kis_error" }]);
    const files = await readdir(dirs.rawDir);
    expect(files).toContain("investor-000002.error.json");
    expect(files).not.toContain("investor-000002.json");
    const err = JSON.parse(await readFile(path.join(dirs.rawDir, "investor-000002.error.json"), "utf8"));
    expect(err).toMatchObject({ status: "failed", code: "kis_error" });

    const k = fakeKis();
    const s2 = await runCollect(base(dirs, { request: k.request }));
    expect(s2.complete).toEqual(["000002"]);
    expect(k.calls.every((c) => c.url.includes("FID_INPUT_ISCD=000002"))).toBe(true);
    expect(await readdir(dirs.rawDir)).not.toContain("investor-000002.error.json");
  });

  it("쓰다 만 .part 와 내용이 다른 기존 파일은 완료로 보지 않고, 기존 파일은 덮지 않는다", async () => {
    const dirs = await setup();
    await mkdir(dirs.rawDir, { recursive: true });
    await writeFile(path.join(dirs.rawDir, "investor-000001.json.part"), "{");
    await writeFile(path.join(dirs.rawDir, "investor-000002.json"), JSON.stringify({ schema: "u12-investor/1", status: "complete", prereg: PREREG, symbol: "000002", neededDates: [], coverage: { from: "20261101" } }));
    const s = await runCollect(base(dirs, { request: fakeKis().request }));
    expect(s.complete).toContain("000001");
    expect(s.failed).toEqual([{ key: "000002", code: "existing_file_mismatch" }]);
    expect(JSON.parse(await readFile(path.join(dirs.rawDir, "investor-000002.json"), "utf8")).neededDates).toEqual([]);
  });

  it("EGW00201(초당 건수)은 1.2초 기다려 한 번만 다시 부르고, 두 번 연속이면 실패", async () => {
    const dirs = await setup();
    const waits = [];
    let n = 0;
    const k = fakeKis({ onInvestor: (p) => (p.FID_INPUT_ISCD === "000001" && n++ < 1 ? { ok: false, status: 500, json: async () => ({ rt_cd: "1", msg_cd: "EGW00201", msg1: "초당 거래건수를 초과하였습니다." }) } : null) });
    const s = await runCollect(base(dirs, { request: k.request, wait: async (ms) => waits.push(ms) }));
    expect(waits).toContain(LIMITS.backoffMs);
    expect(s.complete).toContain("000001");
    const always = fakeKis({ onInvestor: () => ({ ok: false, status: 500, json: async () => ({ rt_cd: "1", msg_cd: "EGW00201" }) }) });
    const dirs2 = await setup();
    const s2 = await runCollect(base(dirs2, { request: always.request }));
    expect(s2.failed[0]).toEqual({ key: "000001", code: "kis_error" });
  });

  it("진행 없는 페이지(같은 날짜 반복)와 빈 페이지는 반복하지 않고 실패로 남긴다", async () => {
    const stuck = fakeKis({ onInvestor: () => ({ ok: true, status: 200, json: async () => ({ rt_cd: "0", output2: [{ stck_bsop_date: "20261001" }] }) }) });
    const kisGet = async (ep, params) => ({ status: 200, body: await (await stuck.request(`https://x${ep.endpoint}?${new URLSearchParams(params)}`, { headers: { tr_id: ep.tr } })).json() });
    await expect(collectInvestor({ symbol: "000001", neededDates: ["20260710", "20261120"] }, kisGet)).rejects.toMatchObject({ code: "no_progress" });
    expect(stuck.calls).toHaveLength(2);
    const empty = fakeKis({ onInvestor: () => ({ ok: true, status: 200, json: async () => ({ rt_cd: "0", output2: [] }) }) });
    const kisGet2 = async (ep, params) => ({ status: 200, body: await (await empty.request(`https://x${ep.endpoint}?${new URLSearchParams(params)}`, { headers: { tr_id: ep.tr } })).json() });
    await expect(collectInvestor({ symbol: "000001", neededDates: ["20261120"] }, kisGet2)).rejects.toMatchObject({ code: "empty_page" });
  });

  it("연속 3건 실패면 실행 전체를 멈춘다", async () => {
    const dirs = await setup();
    const k = fakeKis({ onIndex: () => ({ ok: false, status: 500, json: async () => ({ rt_cd: "1", msg_cd: "EGW00500" }) }), onInvestor: () => ({ ok: false, status: 500, json: async () => ({ rt_cd: "1", msg_cd: "EGW00500" }) }) });
    const s = await runCollect(base(dirs, { request: k.request }));
    expect(s.aborted).toBe("consecutive_failures");
    expect(s.failed).toHaveLength(3);
  });

  it("비밀값: 응답에 섞인 토큰·앱키·appsecret 은 파일에 남지 않고, 콘솔에는 건수·사유 코드만 쓴다", async () => {
    const dirs = await setup();
    const logs = [];
    const s = await runCollect(base(dirs, { request: fakeKis({ leak: true }).request, log: (m) => logs.push(m) }));
    expect(s.failed).toEqual([]);
    const all = [];
    for (const dir of [dirs.rawDir, dirs.runsDir]) for (const f of await readdir(dir)) all.push(await readFile(path.join(dir, f), "utf8"));
    for (const text of [...all, ...logs]) {
      for (const secret of [TOKEN, ...Object.values(env)]) expect(text).not.toContain(secret);
      expect(text).not.toMatch(/"appsecret"/);
    }
    expect(all.join("")).toContain("[REDACTED]");
    expect(logs.join("\n")).toMatch(/^대상 4 \(지수 2 \+ 종목 2\) \/ 완료 4/);
  });
});


describe("교차 리뷰 수정 검증", () => {
  it("동시 실행은 두 번째 실행을 조회 전에 거부하고 첫 실행의 결과를 보존한다", async () => {
    const dirs = await setup();
    const k = fakeKis();
    let release, started;
    const ready = new Promise((resolve) => { started = resolve; });
    const first = runCollect(base(dirs, { request: k.request, selectItems: async () => { started(); await new Promise((resolve) => { release = resolve; }); return ITEMS; } }));
    await ready;
    let selected = false;
    try {
      await expect(runCollect(base(dirs, { request: k.request, selectItems: async () => { selected = true; return ITEMS; } }))).rejects.toMatchObject({ code: "collect_locked" });
      expect(selected).toBe(false);
    } finally { release(); }
    expect((await first).failed).toEqual([]);
    expect(JSON.parse(await readFile(path.join(dirs.rawDir, "items.json"), "utf8")).rows).toEqual(ITEMS);
  });

  it("조회 중 외부에서 완료 파일이 생겨도 원자적 게시가 덮어쓰지 않는다", async () => {
    const dirs = await setup();
    const k = fakeKis();
    let made = false;
    const request = async (url, options) => {
      if (!made) { made = true; await writeFile(path.join(dirs.rawDir, "index-0001.json"), "보존"); }
      return k.request(url, options);
    };
    const result = await runCollect(base(dirs, { request }));
    expect(result.failed).toContainEqual({ key: "0001", code: "final_exists" });
    expect(await readFile(path.join(dirs.rawDir, "index-0001.json"), "utf8")).toBe("보존");
  });

  it("외부 오류 코드에 비밀이 있어도 요약·파일·콘솔에 남지 않는다", async () => {
    const dirs = await setup();
    const logs = [];
    const k = fakeKis({ onIndex: () => ({ ok: false, status: 500, json: async () => ({ rt_cd: "1", msg_cd: TOKEN, msg1: env.KIS_APP_SECRET_PROD }) }) });
    const result = await runCollect(base(dirs, { request: k.request, log: (line) => logs.push(line) }));
    expect(result.failed[0].code).toBe("kis_error");
    for (const dir of [dirs.rawDir, dirs.runsDir]) for (const f of await readdir(dir)) {
      const contents = await readFile(path.join(dir, f), "utf8");
      expect(contents).not.toContain(TOKEN);
      expect(contents).not.toContain(env.KIS_APP_SECRET_PROD);
    }
    expect(logs.join(" ")).not.toContain(TOKEN);
  });

  it("호출 간 대기 중 15:35가 되면 다음 요청을 보내지 않는다", async () => {
    const dirs = await setup();
    const clock = vi.spyOn(Date, "now").mockReturnValue(10000);
    let t = Date.parse("2026-12-08T06:34:59Z");
    const k = fakeKis();
    try {
      const s = await runCollect(base(dirs, { request: k.request, now: () => new Date(t), wait: async () => { t = Date.parse("2026-12-08T06:35:00Z"); } }));
      expect(s.aborted).toBe("save_run_not_confirmed");
      expect(k.calls).toHaveLength(1);
    } finally { clock.mockRestore(); }
  });

  it("기존 파일의 행·범위·포착일 누락 표시가 다르면 완료로 보지 않는다", async () => {
    const k = fakeKis();
    const get = async (ep, params) => ({ status: 200, body: await (await k.request(`https://x${ep.endpoint}?${new URLSearchParams(params)}`, { headers: { tr_id: ep.tr } })).json() });
    const expectInv = { symbol: "000001", neededDates: ["20260710", "20261120"] };
    const inv = await collectInvestor(expectInv, get);
    const idx = await collectIndex("1001", get);
    expect(isCompleteFile(inv, "investor", expectInv)).toBe(true);
    expect(isCompleteFile({ ...inv, rows: [] }, "investor", expectInv)).toBe(false);
    expect(isCompleteFile({ ...inv, rows: inv.rows.filter((_, i) => i !== 1) }, "investor", expectInv)).toBe(false);
    expect(isCompleteFile({ ...inv, coverage: { ...inv.coverage, to: "20261001" } }, "investor", expectInv)).toBe(false);
    expect(isCompleteFile({ ...inv, coverage: { ...inv.coverage, missingNeeded: ["20261120"] } }, "investor", expectInv)).toBe(false);
    expect(isCompleteFile(idx, "index", { code: "1001" })).toBe(true);
    expect(isCompleteFile({ ...idx, rows: [] }, "index", { code: "1001" })).toBe(false);
    expect(isCompleteFile({ ...idx, coverage: { ...idx.coverage, from: "20260801" } }, "index", { code: "1001" })).toBe(false);
  });

  it("같은 대상의 다음 페이지 전 캐시 토큰이 만료되면 호출을 멈춘다", async () => {
    const dirs = await setup();
    const k = fakeKis();
    let checks = 0;
    const result = await runCollect(base(dirs, { request: k.request, getToken: async () => ++checks <= 2 ? TOKEN : null }));
    expect(result.aborted).toBe("no_cached_token");
    expect(k.calls).toHaveLength(1);
    expect(result.complete).toEqual([]);
    expect((await readdir(dirs.rawDir)).includes("index-0001.json")).toBe(false);
  });
});


test("손상된 기존 JSON은 다시 조회하거나 덮어쓰지 않는다", async () => {
  const dirs = await setup();
  const k = fakeKis();
  await runCollect(base(dirs, { request: k.request }));
  const broken = path.join(dirs.rawDir, "investor-000001.json");
  await writeFile(broken, "{");
  const next = fakeKis();
  const result = await runCollect(base(dirs, { request: next.request }));
  expect(result.failed).toContainEqual({ key: "000001", code: "existing_file_mismatch" });
  expect(next.calls).toHaveLength(0);
  expect(await readFile(broken, "utf8")).toBe("{");
});
