import { afterEach, test } from "vitest";
import assert from "node:assert/strict";
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { mkdtemp, mkdir, readFile, writeFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { cachedToken, runProbe, safeError } from "./probe-pbar-investor.mjs";

const env = { KIS_APP_KEY_PROD: "secret-key", KIS_APP_SECRET_PROD: "secret-value", KIS_TOKEN_ENCRYPTION_KEY: "secret-encryption" };
const early = () => new Date("2026-12-07T06:34:59Z");
const late = () => new Date("2026-12-07T06:35:00Z");
const roots = [];
const root = async () => { const dir = await mkdtemp(path.join(os.tmpdir(), "probe-test-")); roots.push(dir); return dir; };
afterEach(async () => { await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });
const encrypt = (expiry) => {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", createHash("sha256").update(env.KIS_TOKEN_ENCRYPTION_KEY).digest(), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify({ accessToken: "secret-token", expiresAt: expiry })), cipher.final()]);
  return JSON.stringify({ iv: iv.toString("base64"), authTag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") });
};

test("캐시 토큰이 없거나 5분 이내 만료면 호출하지 않는다", async () => {
  const time = Date.parse("2026-12-07T06:00:00Z");
  assert.equal(cachedToken(encrypt("2026-12-07T06:05:00Z"), env.KIS_TOKEN_ENCRYPTION_KEY, time), null);
  assert.equal(cachedToken(encrypt("2026-12-07T06:05:01Z"), env.KIS_TOKEN_ENCRYPTION_KEY, time), "secret-token");
  assert.equal(cachedToken("", env.KIS_TOKEN_ENCRYPTION_KEY, time), null);
  let calls = 0;
  await assert.rejects(runProbe({ root: await root(), env, now: early, getToken: async () => null, request: async () => { calls++; } }));
  assert.equal(calls, 0);
});

test("15:35부터 오늘 저장 완료가 필요하다", async () => {
  const dir = await root();
  let calls = 0;
  const options = { root: dir, env, now: late, getToken: async () => "secret-token", request: async () => { calls++; return { ok: false }; }, wait: async () => {} };
  await assert.rejects(runProbe(options));
  await mkdir(path.join(dir, ".work", "daily"), { recursive: true });
  await writeFile(path.join(dir, ".work", "daily", "20261207.json"), JSON.stringify({ date: "20261207", source: "script" }));
  await assert.rejects(runProbe(options));
  assert.equal(calls, 0);
  await writeFile(path.join(dir, ".work", "daily", "20261207.json"), JSON.stringify({ date: "20261207", source: "save_run" }));
  await assert.rejects(runProbe(options), /HTTP/);
  assert.equal(calls, 1);
});

test("가짜 응답을 세 번만 조회하고 비밀을 제외하며 기존 파일을 보존한다", async () => {
  const dir = await root();
  let calls = 0;
  const expected = [
    ["pbar-tratio", "FHPST01130000", { FID_COND_MRKT_DIV_CODE: "J", FID_INPUT_ISCD: "090710", FID_COND_SCR_DIV_CODE: "20113", FID_INPUT_HOUR_1: "" }],
    ["investor-trend-estimate", "HHPTJ04160200", { MKSC_SHRN_ISCD: "090710" }],
    ["investor-trade-by-stock-daily", "FHPTJ04160001", { FID_COND_MRKT_DIV_CODE: "J", FID_INPUT_ISCD: "090710", FID_INPUT_DATE_1: "20261207", FID_ORG_ADJ_PRC: "", FID_ETC_CLS_CODE: "" }],
  ];
  let waits = 0;
  const request = async (url, options) => {
    const [endpoint, tr, params] = expected[calls];
    const parsed = new URL(url);
    assert.equal(parsed.origin, "https://quote.example.test");
    assert.equal(parsed.pathname, `/uapi/domestic-stock/v1/quotations/${endpoint}`);
    assert.deepEqual(Object.fromEntries(parsed.searchParams), params);
    assert.equal(options.headers.tr_id, tr);
    assert.equal(options.redirect, "error");
    calls++;
    assert.equal(options.headers.authorization, "Bearer secret-token");
    return { ok: true, json: async () => ({ rt_cd: "0", header: "secret-token", output1: { label: "유지", authorization: "secret-token" }, output2: [{ stck_prpr: "1000", acml_vol_rlim: "20", stck_bsop_date: "20261204", frgn_ntby_qty: "10", orgn_ntby_qty: "-4", frgn_fake_ntby_qty: "7", orgn_fake_ntby_qty: "-2", bsop_hour_gb: "1", extra: "일반 문자열", nested: { appsecret: "secret-value", note: "value secret-token end" } }] }) };
  };
  const options = { root: dir, env: { ...env, KIS_REST_BASE_URL_PROD: "https://quote.example.test" }, now: early, getToken: async () => "secret-token", request, wait: async () => { waits++; } };
  await runProbe(options);
  assert.equal(calls, 3);
  assert.equal(waits, 2);
  const result = path.join(dir, ".work", "analysis", "probe-20261207", "pbar.json");
  const before = await readFile(result, "utf8");
  assert.doesNotMatch(before, /secret|header|appsecret/);
  const body = JSON.parse(before);
  assert.equal(body.output1.label, "유지");
  assert.equal(body.output2[0].extra, "일반 문자열");
  assert.equal(body.output2[0].nested.note, "value [REDACTED] end");
  assert.match(await readFile(path.join(dir, ".work", "analysis", "probe-20261207", "summary.md"), "utf8"), /1000원, 누적거래량비중 20 \(단위 미확인\)/);
  await assert.rejects(runProbe(options), { code: "exists" });
  assert.equal(await readFile(result, "utf8"), before);
  assert.equal(calls, 3);
});


test("실패 후 잔여 파일 없이 재실행하고 일별 단일 객체를 요약한다", async () => {
  const dir = await root();
  let calls = 0;
  const options = { root: dir, env, now: early, getToken: async () => "secret-token", wait: async () => {}, request: async () => {
    calls++;
    if (calls === 2) return { ok: false };
    return { ok: true, json: async () => ({ rt_cd: "0", output1: { untouched: "텍스트" }, output2: { stck_bsop_date: "20261204", frgn_ntby_qty: "12", orgn_ntby_qty: "-3" } }) };
  } };
  await assert.rejects(runProbe(options), /HTTP/);
  assert.deepEqual(await readdir(path.join(dir, ".work", "analysis")), []);
  await runProbe(options);
  assert.equal(calls, 5);
  const folder = path.join(dir, ".work", "analysis", "probe-20261207");
  assert.match(await readFile(path.join(folder, "summary.md"), "utf8"), /20261204: 외국인 12주, 기관 -3주/);
  assert.equal(JSON.parse(await readFile(path.join(folder, "daily.json"), "utf8")).output1.untouched, "텍스트");
});


test("상위 세 비중과 당일 잠정 표시를 요약한다", async () => {
  const dir = await root();
  let n = 0;
  await runProbe({ root: dir, env, now: early, getToken: async () => "secret-token", wait: async () => {}, request: async () => {
    n++;
    const output2 = n === 1 ? [1, 4, 2, 3].map((v) => ({ stck_prpr: String(v * 100), acml_vol_rlim: String(v) })) : n === 2 ? [] : [{ stck_bsop_date: "20261207", frgn_ntby_qty: "1", orgn_ntby_qty: "-1" }];
    return { ok: true, json: async () => ({ rt_cd: "0", output2 }) };
  } });
  const text = await readFile(path.join(dir, ".work", "analysis", "probe-20261207", "summary.md"), "utf8");
  assert.match(text, /20261207 \(당일 수치는 장중 잠정치일 수 있음\)/);
  assert.ok(text.indexOf("400원") < text.indexOf("300원") && text.indexOf("300원") < text.indexOf("200원"));
  assert.doesNotMatch(text, /100원|당일 데이터|비중 4%/);
});

test("호출 사이 날짜 변경 또는 저장 시간 진입 시 중단한다", async () => {
  for (const after of [() => new Date("2026-12-08T00:00:00+09:00"), late]) {
    const dir = await root();
    let current = early;
    let calls = 0;
    await assert.rejects(runProbe({ root: dir, env, now: () => current(), getToken: async () => "secret-token", request: async () => { calls++; return { ok: true, json: async () => ({ rt_cd: "0", output2: [] }) }; }, wait: async () => { current = after; } }));
    assert.equal(calls, 1);
    assert.deepEqual(await readdir(path.join(dir, ".work", "analysis")), []);
  }
});

test("오류를 구분하되 외부 오류 본문이나 비밀은 노출하지 않는다", async () => {
  for (const [request, code] of [
    [async (url) => { assert.equal(new URL(url).origin, "https://openapi.koreainvestment.com:9443"); throw new Error("secret-token"); }, "network"],
    [async () => ({ ok: false }), "http"],
    [async () => ({ ok: true, json: async () => ({ rt_cd: "1", msg1: "secret-token" }) }), "api"],
    [async () => ({ ok: true, json: async () => { throw new Error("secret-token"); } }), "response"],
  ]) {
    const dir = await root();
    await assert.rejects(runProbe({ root: dir, env, now: early, getToken: async () => "secret-token", request }), (error) => {
      assert.equal(error.code, code);
      assert.doesNotMatch(safeError(error), /secret-token/);
      return true;
    });
  }
  assert.doesNotMatch(safeError(new Error("secret-token")), /secret-token/);
  await assert.rejects(runProbe({ root: await root(), env: { ...env, KIS_REST_BASE_URL_PROD: "http://example.test" }, now: early }), { code: "config" });
});
