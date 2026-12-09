import { test, afterAll } from "vitest";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
// 등록안 원본을 읽지 않도록 동일 코드의 임시 사본에 가짜 문서 해시만 주입한다.
const tempModuleDir = await mkdtemp(path.join(process.cwd(), ".work/u12-module-"));
const modulePath = path.join(tempModuleDir, "measure.mjs");
const source = await (await import("node:fs/promises")).readFile(path.join(process.cwd(), "analysis/u12-measure.mjs"), "utf8");
const originalHash = "ba903f7f40b0631f240cbf731cb14d35689169acf69d9b6ae16728ed617c539c";
const originalAddendumHash = "ed8fda04273dc58927bc1087d10aa8694f6c0c8ee11694076791aaa4b9251139";
const originalAddendum2Hash = "bddc239163e35e5916cbaaf5fe29461ce0ae9b4326434e76233852b8f7a3473c";
assert.ok(source.includes(originalHash) && source.includes(originalAddendumHash) && source.includes(originalAddendum2Hash));
const hashOf = (s) => createHash("sha256").update(s).digest("hex");
await writeFile(modulePath, source.replace(originalHash, hashOf("가짜 등록안")).replace(originalAddendumHash, hashOf("가짜 추가 정의")).replace(originalAddendum2Hash, hashOf("가짜 추가 정의 2")).replace('const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");', 'const ROOT = process.cwd();').replace('import("typescript")', `import(${JSON.stringify(pathToFileURL(path.join(process.cwd(), "node_modules/typescript/lib/typescript.js")).href)})`));
const { PREREG_HASH, ADDENDUM_HASH, ADDENDUM2_HASH, assembleMeasurements, canonicalBars, canonicalCloses, checkGroups, compareGroups, companionGroup, correlation, errorCode, indexBars, investorByDate, isCompanion, flow, loadCorporateActions, loadRawFile, main, outcome, parseRaw, prepareDatabase, refuseExistingResult, runCheckGroups, runResult, selectAll, securityGrouping, stats, summarizeMeasurements, tertiles, verifyPrereg, writeResult } = await import(/* @vite-ignore */ pathToFileURL(modulePath).href);
afterAll(async () => { await rm(tempModuleDir, { recursive: true, force: true }); });

async function fixtureRoot() {
  const root = await mkdtemp(path.join(os.tmpdir(), "u12-fixture-"));
  const fs = await import("node:fs/promises");
  await fs.mkdir(path.join(root, ".work/prereg"), { recursive: true });
  await writeFile(path.join(root, ".work/prereg/u1-u2.md"), "가짜 등록안");
  await writeFile(path.join(root, ".work/prereg/u1-u2-addendum-1.md"), "가짜 추가 정의");
  await writeFile(path.join(root, ".work/prereg/u1-u2-addendum-2.md"), "가짜 추가 정의 2");
  return root;
}

const days = Array.from({ length: 35 }, (_, i) => `D${String(i).padStart(2, "0")}`);
function prices(returns) {
  let v = 100;
  return new Map(days.map((d, i) => { if (i) v *= 1 + returns[(i - 1) % returns.length]; return [d, v]; }));
}

test("상관 0.5 경계, 유효 짝 14와 15개 및 D 이후 무시", () => {
  const a = prices([-0.01, 0, 0.01, 0]);
  const b = prices([0, -0.01, 0.01, 0]);
  const result = correlation(a, b, days, "D21");
  assert.ok(Math.abs(result.rho - 0.5) < 1e-12);
  const data = new Map([["a", a], ["b", b]]);
  const items = [{ symbol: "a", date: "D21" }, { symbol: "b", date: "D21" }];
  assert.equal(isCompanion(0.5), true);
  assert.equal(isCompanion(0.5 - 1e-10), false);
  const first = companionGroup(items[0], items, days, data);
  a.set("D21", 100000); b.set("D22", 1);
  assert.deepEqual(companionGroup(items[0], items, days, data), first);
  const subset = new Map([...a].filter(([d]) => Number(d.slice(1)) <= 14));
  assert.equal(correlation(subset, b, days, "D21").pairs, 14);
  subset.set("D15", prices([-0.01, 0, 0.01, 0]).get("D15"));
  assert.equal(correlation(subset, b, days, "D21").pairs, 15);
});

test("후보 없음은 T0, 후보 전부 결측은 분류 불가", () => {
  const one = { symbol: "a", date: "D25" };
  assert.deepEqual(companionGroup(one, [one], days, new Map()), { group: "T0", t: 0 });
  assert.equal(companionGroup(one, [one, { symbol: "b", date: "D24" }], days, new Map()).group, null);
});

test("순매수 백만원을 원 거래대금과 맞추고 0·결측을 제외", () => {
  assert.equal(flow(2, -1, 10000000).value, 0.1);
  assert.equal(flow(1, -1, 10000000).reason, "zero");
  assert.equal(flow(null, 1, 10000000).reason, "missing");
  assert.equal(flow(1, 1, 0).reason, "missing");
  assert.equal(flow(-1, -2, 10000000).group, "F-");
});

test("표본 SD와 행·종목 30개 및 양방향 2.24 기준", () => {
  assert.equal(stats([1, 2, 3]).sd, 1);
  const build = (offset, n = 30, symbols = 30) => Array.from({ length: n }, (_, i) => ({ symbol: String(i % symbols), date: String(i % 5), day3: offset + (i % 2 ? 1 : -1) }));
  assert.equal(compareGroups(build(5, 29), build(0)).verdict, "판별 불가");
  assert.equal(compareGroups(build(5, 30, 29), build(0)).verdict, "판별 불가");
  assert.equal(compareGroups(build(5), build(0)).verdict, "구분된다");
  assert.equal(compareGroups(build(-5), build(0)).verdict, "반대 방향");
  const se = stats(build(0).map((r) => r.day3)).se;
  assert.equal(compareGroups(build(2.24 * Math.SQRT2 * se + 1e-8), build(0)).verdict, "구분된다");
  assert.equal(compareGroups(build(2.24 * Math.SQRT2 * se - 1e-8), build(0)).verdict, "구분되지 않음");
  assert.equal(compareGroups(build(-2.24 * Math.SQRT2 * se - 1e-8), build(0)).verdict, "반대 방향");
  assert.equal(compareGroups(build(-2.24 * Math.SQRT2 * se + 1e-8), build(0)).verdict, "구분되지 않음");
});

test("중복 종가 불일치와 거래정지·자본변동·지수 결측", () => {
  assert.equal(canonicalCloses([{ date: "D", close: 1 }, { date: "D", close: 2 }]).has("D"), false);
  assert.equal(canonicalCloses([{ date: "D", close: 1, halted: true }]).has("D"), false);
  const bars = canonicalBars([{ date: "D", open: 10, close: 11, halted: false, is_pre_discovery: true }, { date: "D", open: 10, close: 12, halted: false }]);
  assert.deepEqual(bars.get("D"), { open: 10, close: null, halted: false });
  const calendar = ["0", "1", "2", "3", "4", "5"];
  const stock = new Map(calendar.map((d) => [d, { close: 100, open: 100, halted: false }]));
  const index = new Map(calendar.map((d) => [d, { close: 100, open: 100 }]));
  const item = { symbol: "a", date: "0" };
  stock.get("3").close = 110;
  assert.ok(Math.abs(outcome(item, calendar, stock, index, [], "day3").value - 9.743) < 1e-10);
  assert.equal(outcome(item, calendar, stock, index, [{ symbol: "a", date: "5" }], "day1").reason, "corporate_action");
  stock.get("2").halted = true;
  assert.equal(outcome(item, calendar, stock, index, [], "day3").reason, "halted_or_missing");
  stock.get("2").halted = false; index.get("3").close = null;
  assert.equal(outcome(item, calendar, stock, index, [], "day3").reason, "price_missing");
});

test("그룹 점검은 수익률 결과를 노출하지 않는다", () => {
  const check = checkGroups([], days, new Map());
  assert.equal(check.pairs.length, 15);
  assert.deepEqual(check.counts, { T0: 0, "T1+": 0, unclassified: 0 });
  assert.doesNotMatch(JSON.stringify(check), /day3|day1|excess|return|수익률/);
});

test("집계에 U-1·교차가 없고, 제외 사유와 빈 삼분위는 남는다(추가 정의 2)", () => {
  const result = summarizeMeasurements([{ symbol: "a", date: "d", u2: "F+", day3: 1, exclusions: { day1: "halted" } }]);
  assert.equal(result.u1, undefined);
  assert.equal(result.cross, undefined);
  assert.equal(result.classification.u1, undefined);
  assert.equal(result.auxiliary.T1, undefined);
  assert.equal(result.classification.u2.positive, 1);
  assert.equal(result.exclusions.day1.halted, 1);
  assert.equal(result.fTertiles.n, 0);
});

test("사전 등록 해시 불일치와 모든 기존 결과를 거절", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "u12-test-"));
  try {
    const file = path.join(dir, "prereg.md");
    await writeFile(file, "변조");
    await assert.rejects(verifyPrereg(file), /해시 불일치/);
    await refuseExistingResult(dir);
    await writeFile(path.join(dir, "result-20261201.json"), "{}");
    await assert.rejects(refuseExistingResult(dir), /기존 결과/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});


test("수집기 원문 형식과 누락·불일치를 검증한다", () => {
  const common = { status: "complete", prereg: { sha256: PREREG_HASH }, coverage: { from: "20260708", to: "20261120" } };
  const investor = { ...common, schema: "u12-investor/1", symbol: "090710", neededDates: ["20260708"], coverage: { ...common.coverage, neededFrom: "20260708", neededTo: "20260708", missingNeeded: [] }, rows: [{ stck_bsop_date: "20260708", frgn_ntby_tr_pbmn: "2", orgn_ntby_tr_pbmn: "-1", acml_tr_pbmn: "10000000" }] };
  assert.equal(flow(...investorByDate(parseRaw(investor, "investor", "090710")).get("20260708")).value, 0.1);
  const index = { ...common, schema: "u12-index/1", code: "1001", requested: { from: "20260701", to: "20261207" }, fields: { open: "bstp_nmix_oprc", close: "bstp_nmix_prpr" }, rows: [{ stck_bsop_date: "20260708", bstp_nmix_oprc: "100", bstp_nmix_prpr: "102" }] };
  assert.equal(indexBars(parseRaw(index, "index", "1001")).get("20260708").close, 102);
  assert.throws(() => parseRaw({ ...index, status: "failed" }, "index", "1001"));
  assert.throws(() => parseRaw(index, "index", "0001"));
  assert.equal(parseRaw({ ...investor, coverage: { ...investor.coverage, missingNeeded: ["20260708"] } }, "investor", "090710").length, 0);
  const duplicate = [...investor.rows, { ...investor.rows[0], frgn_ntby_tr_pbmn: "3" }];
  assert.equal(investorByDate(duplicate).has("20260708"), false);
});

test("영문이 섞인 종목코드는 수급 파일을 읽고 경로 문자는 거절한다", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "u12-symbol-"));
  try {
    const row = { stck_bsop_date: "20260708", frgn_ntby_tr_pbmn: "2" };
    const raw = { status: "complete", schema: "u12-investor/1", prereg: { sha256: PREREG_HASH }, symbol: "0035S0", neededDates: ["20260708"], coverage: { from: "20260708", to: "20260708", neededFrom: "20260708", neededTo: "20260708", missingNeeded: [] }, rows: [row] };
    await writeFile(path.join(dir, "investor-0035S0.json"), JSON.stringify(raw));
    assert.deepEqual(await loadRawFile(dir, "investor", "0035S0"), [row]);
    await assert.rejects(loadRawFile(dir, "investor", "../x"), (error) => errorCode(error) === "raw_invalid");
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("Supabase는 select만 페이지네이션하고 오류 원문을 감춘다", async () => {
  const env = { NEXT_PUBLIC_SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "fake-secret" };
  let calls = 0;
  const fetchFake = async (url, opts) => {
    const parsed = new URL(url);
    assert.equal(parsed.pathname, "/rest/v1/stock_master");
    assert.equal(parsed.searchParams.get("select"), "symbol,market");
    assert.equal(opts.method, undefined);
    assert.equal(opts.redirect, "error");
    assert.equal(opts.headers.Range, calls === 0 ? "0-999" : "1000-1999");
    calls++;
    return { ok: true, json: async () => calls === 1 ? Array.from({ length: 1000 }, () => ({})) : [{}] };
  };
  assert.equal((await selectAll(env, "stock_master", "symbol,market", {}, "symbol.asc", fetchFake)).length, 1001);
  await assert.rejects(selectAll(env, "stock_master", "symbol", {}, "symbol.asc", async () => { throw new Error("fake-secret"); }), (e) => !e.message.includes("fake-secret"));
});

test("정규화된 원본으로 표본과 지수·수급 결측을 집계한다", () => {
  const calendar = ["20260708", "20260709", "20260710", "20260713", "20260714", "20260715"];
  const db = prepareDatabase({ items: [{ symbol: "090710", date: calendar[0], change_rate: "2", volume_ratio: "3" }], calendar: calendar.map((trade_date) => ({ trade_date })), master: [{ symbol: "090710", market: "KOSDAQ" }], trajectory: calendar.map((trade_date) => ({ symbol: "090710", trade_date, open: 100, close: 100, is_halted: false, is_pre_discovery: false })) });
  const investors = new Map([["090710", new Map([[calendar[0], [2, -1, 10000000]]])]]);
  const indexes = new Map([["1001", new Map(calendar.map((d) => [d, { open: 100, close: 100 }]))]]);
  const rows = assembleMeasurements(db, investors, indexes, []);
  assert.equal(rows[0].u2, "F+");
  assert.ok(!("u1" in rows[0]) && !("t" in rows[0]));
  assert.ok(Math.abs(rows[0].day3 + 0.257) < 1e-10);
  assert.equal(assembleMeasurements(db, investors, new Map(), [])[0].exclusions.day3, "price_missing");
});

test("결과 충돌·계산 실패·동시 실행 순서가 안전하다", async () => {
  const dir = await fixtureRoot();
  const prereg = path.join(dir, ".work/prereg/u1-u2.md");
  try {
    await assert.rejects(writeResult(dir, "20261207", async () => { throw new Error("failed"); }, prereg), /failed/);
    await refuseExistingResult(dir);
    let finish;
    const first = writeResult(dir, "20261207", () => new Promise((resolve) => { finish = resolve; }), prereg);
    while (!finish) await new Promise((resolve) => setTimeout(resolve, 1));
    await assert.rejects(writeResult(dir, "20261207", async () => ({}), prereg), /잠금/);
    finish({ ok: true });
    const file = await first;
    assert.equal(JSON.parse(await (await import("node:fs/promises")).readFile(file, "utf8")).ok, true);
    let called = false;
    await assert.rejects(writeResult(dir, "20261208", async () => { called = true; return {}; }, prereg), /기존 결과/);
    assert.equal(called, false);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("실행 모드가 등록안 불일치를 먼저 확인하고 DB 요청을 하지 않는다", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "u12-hash-"));
  try {
    await (await import("node:fs/promises")).mkdir(path.join(root, ".work/prereg"), { recursive: true });
    await writeFile(path.join(root, ".work/prereg/u1-u2.md"), "가짜");
    let called = false;
    await assert.rejects(runCheckGroups({ root, resultDir: root, env: {}, request: async () => { called = true; } }), /해시 불일치/);
    assert.equal(called, false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("자본변동 앱 목록을 실행하지 않고 읽는다", async () => {
  const actions = await loadCorporateActions();
  assert.ok(actions.some((a) => a.symbol === "001210" && a.date === "20260731"));
});


test("가짜 DB로 사전 점검은 쌍 상관과 분류 건수만 반환한다", async () => {
  const dir = await fixtureRoot();
  try {
    const tables = {
      overnight_screening_items: [{ id: 1, symbol: "090710", date: "20260708" }],
      stock_trajectory: [], trading_calendar: [{ trade_date: "20260708" }], stock_master: [],
    };
    const fake = async (url) => ({ ok: true, json: async () => tables[new URL(url).pathname.split("/").at(-1)] });
    const check = await runCheckGroups({ env: { NEXT_PUBLIC_SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "fake-secret" }, root: dir, resultDir: dir, request: fake });
    assert.equal(check.counts.unclassified, 1);
    assert.equal(check.pairs.length, 15);
    assert.doesNotMatch(JSON.stringify(check), /day3|day1|excess|return|수익률|fake-secret/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("main은 가짜 루트의 .env.local을 읽고 설정값을 출력하지 않는다", async () => {
  const root = await fixtureRoot();
  try {
    await writeFile(path.join(root, ".env.local"), "NEXT_PUBLIC_SUPABASE_URL=https://fake.test\nSUPABASE_SERVICE_ROLE_KEY='secret-test-value'\n");
    const output = [], headers = [];
    await main({ root, args: ["--check-groups"], resultDir: root, output: (s) => output.push(s), request: async (_, options) => { headers.push(options.headers); return { ok: true, json: async () => [] }; } });
    assert.equal(headers.length, 4);
    assert.equal(headers[0].apikey, "secret-test-value");
    assert.doesNotMatch(output.join(""), /secret-test-value/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("오류 사유는 고정 코드만 반환하고 외부 메시지와 비밀값을 노출하지 않는다", async () => {
  const root = await fixtureRoot();
  const codeOf = async (fn) => { try { await fn(); assert.fail("오류가 필요합니다"); } catch (e) { return errorCode(e); } };
  try {
    const opts = { root, args: ["--check-groups"], resultDir: root };
    assert.equal(await codeOf(() => main(opts)), "supabase_env_missing");
    await writeFile(path.join(root, ".env.local"), "NEXT_PUBLIC_SUPABASE_URL=https://fake.test\nSUPABASE_SERVICE_ROLE_KEY=secret-test-value\n");
    assert.equal(await codeOf(() => main({ ...opts, request: async () => ({ ok: false, status: 403 }) })), "supabase_http_403");
    assert.equal(await codeOf(() => main({ ...opts, request: async () => { throw new Error("secret-test-value"); } })), "supabase_request_failed");
    assert.equal(errorCode(new Error("secret-test-value")), "unexpected_error");
    assert.equal(await codeOf(async () => parseRaw({}, "index", "0001")), "raw_invalid");
    await writeFile(path.join(root, ".work/prereg/u1-u2-addendum-2.md"), "변조 secret-test-value");
    assert.equal(await codeOf(() => main(opts)), "addendum2_hash_mismatch");
    await writeFile(path.join(root, ".work/prereg/u1-u2-addendum-1.md"), "변조 secret-test-value");
    assert.equal(await codeOf(() => main(opts)), "addendum_hash_mismatch");
    await writeFile(path.join(root, ".work/prereg/u1-u2.md"), "변조 secret-test-value");
    assert.equal(await codeOf(() => main(opts)), "prereg_hash_mismatch");
    await writeFile(path.join(root, ".work/prereg/u1-u2.md"), "가짜 등록안");
    await writeFile(path.join(root, ".work/prereg/u1-u2-addendum-1.md"), "가짜 추가 정의");
    await writeFile(path.join(root, ".work/prereg/u1-u2-addendum-2.md"), "가짜 추가 정의 2");
    await writeFile(path.join(root, "result-20261208.json"), "{}");
    assert.equal(await codeOf(() => main(opts)), "result_exists");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("보안주 점검(A1) 미통과여도 U-2 를 산출하고, 결과·보고서에 U-1 필드가 없다(추가 정의 2)", async () => {
  const root = await fixtureRoot();
  try {
    const fs = await import("node:fs/promises");
    await fs.mkdir(path.join(root, "src/server/screening"), { recursive: true });
    await writeFile(path.join(root, "src/server/screening/corporate-actions.ts"), "export const CORPORATE_ACTIONS = [];\n");
    const calendar = ["20260708", "20260709", "20260710", "20260713", "20260714", "20260715"];
    const item = { id: 1, symbol: "090710", date: calendar[0], change_rate: "2", volume_ratio: "3" };
    // 보안주 궤적이 없어 A1 은 미통과다
    const tables = {
      overnight_screening_items: [item],
      stock_trajectory: calendar.map((trade_date, i) => ({ symbol: "090710", trade_date, open: 100, close: i === 3 ? 110 : 100, is_halted: false })),
      trading_calendar: calendar.map((trade_date) => ({ trade_date })),
      stock_master: [{ symbol: "090710", market: "KOSDAQ" }],
    };
    const db = prepareDatabase({ items: tables.overnight_screening_items, trajectory: tables.stock_trajectory, calendar: tables.trading_calendar, master: tables.stock_master });
    assert.equal(checkGroups(db.items, db.calendar, db.prices).pass, false);
    const resultDir = path.join(root, "output");
    await fs.mkdir(path.join(resultDir, "raw"), { recursive: true });
    const common = { status: "complete", prereg: { sha256: PREREG_HASH } };
    await writeFile(path.join(resultDir, "raw/investor-090710.json"), JSON.stringify({ ...common, schema: "u12-investor/1", symbol: "090710", neededDates: [calendar[0]], coverage: { from: calendar[0], to: calendar[0], neededFrom: calendar[0], neededTo: calendar[0], missingNeeded: [] }, rows: [{ stck_bsop_date: calendar[0], frgn_ntby_tr_pbmn: "2", orgn_ntby_tr_pbmn: "-1", acml_tr_pbmn: "10000000" }] }));
    await writeFile(path.join(resultDir, "raw/index-1001.json"), JSON.stringify({ ...common, schema: "u12-index/1", code: "1001", requested: { from: "20260701", to: "20261207" }, fields: { open: "bstp_nmix_oprc", close: "bstp_nmix_prpr" }, coverage: { from: calendar[0], to: calendar.at(-1) }, rows: calendar.map((d) => ({ stck_bsop_date: d, bstp_nmix_oprc: "100", bstp_nmix_prpr: "100" })) }));
    const fake = async (url) => ({ ok: true, json: async () => tables[new URL(url).pathname.split("/").at(-1)] });
    const output = await runResult({ root, resultDir, now: new Date("2026-12-08T00:00:00Z"), env: { NEXT_PUBLIC_SUPABASE_URL: "https://fake.test", SUPABASE_SERVICE_ROLE_KEY: "fake" }, request: fake });
    const result = JSON.parse(await fs.readFile(output.file, "utf8"));
    assert.equal(result.classification.u2.positive, 1);
    assert.equal(result.u2.day3.positive.rows.n, 1);
    assert.equal(result.addendum2Hash, ADDENDUM2_HASH);
    for (const key of ["u1", "cross", "groupCheck"]) assert.equal(result[key], undefined);
    assert.equal(result.classification.u1, undefined);
    assert.ok(!("T1" in result.auxiliary) && !("T2plus" in result.auxiliary));
    const report = await fs.readFile(output.report, "utf8");
    assert.equal(report.split("\n")[0], "U-1: 점검 미통과로 종료, 결과 미산출");
    assert.doesNotMatch(report, /"u1"|"cross"|"groupCheck"|T1\+|T2plus/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("추가 정의 2 해시 불일치면 사전 점검·결과 실행 모두 DB 접근 전 중단", async () => {
  const root = await fixtureRoot();
  try {
    await writeFile(path.join(root, ".work/prereg/u1-u2-addendum-2.md"), "변조");
    let calls = 0;
    const opts = { root, resultDir: root, env: {}, request: async () => { calls++; } };
    await assert.rejects(runCheckGroups(opts), /추가 정의 2 해시 불일치/);
    await assert.rejects(runResult(opts), /추가 정의 2 해시 불일치/);
    await assert.rejects(main({ ...opts, args: [] }), (e) => errorCode(e) === "addendum2_hash_mismatch");
    assert.equal(calls, 0);
    await refuseExistingResult(root);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("보안주 연결 성분: 3개는 실패, 선으로 이어진 4개는 통과, 두 쌍은 실패", () => {
  const [a, b, c, d, e, f] = ["263860", "053800", "356680", "158430", "203650", "456010"];
  const edge = (x, y, rho = 0.5, validReturns = 15) => ({ a: x, b: y, rho, validReturns });
  const three = securityGrouping([edge(a, b), edge(b, c)], [e, f]);
  assert.equal(three.pass, false);
  assert.equal(three.largestGroup.length, 3);
  assert.deepEqual(three.insufficient, [e, f].sort());
  const four = securityGrouping([edge(a, b), edge(b, c), edge(c, d)], [e, f]);
  assert.equal(four.pass, true);
  assert.deepEqual(four.largestGroup, [a, b, c, d].sort());
  assert.equal(securityGrouping([edge(a, b), edge(c, d)], [e, f]).pass, false);
  assert.equal(securityGrouping([edge(a, b), edge(b, c), edge(c, d, 0.5, 14)], [e, f]).pass, false);
});

test("F 삼분위: 3배수가 아닌 표본과 경계 동점을 아래 분위로", () => {
  const rows = [-3, -2, -2, 1, 2, 2, 3, null, 0].map((f) => ({ f, day3: 1 }));
  const result = tertiles(rows);
  assert.equal(result.n, 7);
  assert.equal(result.q1, -2);
  assert.equal(result.q2, 2);
  assert.deepEqual([result.lower.count, result.middle.count, result.upper.count], [3, 3, 1]);
  assert.equal(tertiles([{ f: 1 }, { f: 1 }, { f: 1 }, { f: 1 }]).lower.count, 4);
});

test("추가 정의 해시 불일치면 사전 점검·결과 실행 모두 DB 접근 전 중단", async () => {
  const root = await fixtureRoot();
  try {
    await writeFile(path.join(root, ".work/prereg/u1-u2-addendum-1.md"), "변조");
    let calls = 0;
    const opts = { root, resultDir: root, env: {}, request: async () => { calls++; } };
    await assert.rejects(runCheckGroups(opts), /추가 정의 해시 불일치/);
    await assert.rejects(runResult(opts), /추가 정의 해시 불일치/);
    assert.equal(calls, 0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("결과와 U-2 집계가 포함된 보고서만 저장한다", async () => {
  const root = await fixtureRoot();
  try {
    const fs = await import("node:fs/promises");
    await fs.mkdir(path.join(root, "src/server/screening"), { recursive: true });
    await writeFile(path.join(root, "src/server/screening/corporate-actions.ts"), "export const CORPORATE_ACTIONS = [];\n");
    const calendar = Array.from({ length: 34 }, (_, i) => new Date(Date.UTC(2026, 9, 25 + i)).toISOString().slice(0, 10).replaceAll("-", ""));
    const symbols = ["263860", "053800", "356680", "158430"];
    const trajectory = symbols.flatMap((symbol) => calendar.map((trade_date, i) => ({ symbol, trade_date, open: 100 + i + i % 2, close: 100 + i + i % 2, is_halted: false })));
    const tables = { overnight_screening_items: [], stock_trajectory: trajectory, trading_calendar: calendar.map((trade_date) => ({ trade_date })), stock_master: [] };
    const fake = async (url) => ({ ok: true, json: async () => tables[new URL(url).pathname.split("/").at(-1)] });
    const output = await runResult({ root, resultDir: path.join(root, "output"), now: new Date("2026-12-08T00:00:00Z"), env: { NEXT_PUBLIC_SUPABASE_URL: "https://fake.test", SUPABASE_SERVICE_ROLE_KEY: "fake" }, request: fake });
    const result = JSON.parse(await fs.readFile(output.file, "utf8"));
    const report = await fs.readFile(output.report, "utf8");
    assert.equal(result.addendumHash, ADDENDUM_HASH);
    assert.equal(result.addendum2Hash, ADDENDUM2_HASH);
    assert.ok(report.includes('"exclusions"') && report.includes('"fTertiles"') && report.includes('"u2"'));
    assert.ok(!report.includes('"cross"') && !report.includes('"groupCheck"'));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("계산 중 추가 정의가 바뀌면 결과 파일을 만들지 않는다", async () => {
  const root = await fixtureRoot();
  const prereg = path.join(root, ".work/prereg/u1-u2.md");
  try {
    await assert.rejects(writeResult(root, "20261208", async () => {
      await writeFile(path.join(root, ".work/prereg/u1-u2-addendum-1.md"), "변조");
      return { value: 1 };
    }, prereg), /추가 정의 해시 불일치/);
    await refuseExistingResult(root);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("보고서 저장 실패 시 결과를 남기고 재실행을 금지한다", async () => {
  const root = await fixtureRoot();
  try {
    const fs = await import("node:fs/promises");
    await fs.mkdir(path.join(root, "src/server/screening"), { recursive: true });
    await writeFile(path.join(root, "src/server/screening/corporate-actions.ts"), "export const CORPORATE_ACTIONS = [];\n");
    await fs.mkdir(path.join(root, ".work/reports"), { recursive: true });
    await writeFile(path.join(root, ".work/reports/2026-12-08-0900-u12-measure.md"), "기존 보고서");
    const calendar = Array.from({ length: 34 }, (_, i) => new Date(Date.UTC(2026, 9, 25 + i)).toISOString().slice(0, 10).replaceAll("-", ""));
    const symbols = ["263860", "053800", "356680", "158430"];
    const trajectory = symbols.flatMap((symbol) => calendar.map((trade_date, i) => ({ symbol, trade_date, close: 100 + i + i % 2, is_halted: false })));
    const tables = { overnight_screening_items: [], stock_trajectory: trajectory, trading_calendar: calendar.map((trade_date) => ({ trade_date })), stock_master: [] };
    const fake = async (url) => ({ ok: true, json: async () => tables[new URL(url).pathname.split("/").at(-1)] });
    const opts = { root, resultDir: path.join(root, "output"), now: new Date("2026-12-08T00:00:00Z"), env: { NEXT_PUBLIC_SUPABASE_URL: "https://fake.test", SUPABASE_SERVICE_ROLE_KEY: "fake" }, request: fake };
    await assert.rejects(runResult(opts), /결과 재실행 금지/);
    await assert.rejects(refuseExistingResult(opts.resultDir), /기존 결과/);
    assert.equal(await fs.readFile(path.join(root, ".work/reports/2026-12-08-0900-u12-measure.md"), "utf8"), "기존 보고서");
  } finally { await rm(root, { recursive: true, force: true }); }
});
