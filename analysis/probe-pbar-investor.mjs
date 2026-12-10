import { createDecipheriv, createHash } from "node:crypto";
import { readFile, mkdir, open, unlink, rmdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const endpoints = [
  { name: "pbar", tr: "FHPST01130000", endpoint: "pbar-tratio", params: { FID_COND_MRKT_DIV_CODE: "J", FID_INPUT_ISCD: "090710", FID_COND_SCR_DIV_CODE: "20113", FID_INPUT_HOUR_1: "" } },
  { name: "estimate", tr: "HHPTJ04160200", endpoint: "investor-trend-estimate", params: { MKSC_SHRN_ISCD: "090710" } },
  { name: "daily", tr: "FHPTJ04160001", endpoint: "investor-trade-by-stock-daily", params: { FID_COND_MRKT_DIV_CODE: "J", FID_INPUT_ISCD: "090710", FID_ORG_ADJ_PRC: "", FID_ETC_CLS_CODE: "" } },
];

const errors = {
  date: "조회 중 날짜가 바뀌어 중단했습니다.",
  guard: "오늘의 저장 실행 완료를 확인할 수 없습니다.",
  config: "실전 시세 설정을 확인하세요.",
  token: "유효한 캐시 토큰을 확인하세요.",
  cache: "토큰 캐시를 읽지 못했습니다.",
  exists: "오늘 결과가 이미 있습니다. 미완성 결과라면 확인 후 수동 정리하세요.",
  network: "API 연결에 실패했습니다.",
  http: "API HTTP 요청에 실패했습니다.",
  api: "API가 오류 응답을 반환했습니다.",
  response: "API 응답을 읽지 못했습니다.",
  storage: "결과 파일 처리에 실패했습니다.",
};
class ProbeError extends Error {
  constructor(code) { super(errors[code]); this.code = code; }
}
export function safeError(error) {
  return error instanceof ProbeError ? errors[error.code] : "조회가 중단되었습니다. 설정과 실행 환경을 확인하세요.";
}

function kst(now) {
  const d = new Date(now.getTime() + 9 * 3600000);
  return { date: d.toISOString().slice(0, 10).replaceAll("-", ""), minutes: d.getUTCHours() * 60 + d.getUTCMinutes() };
}

async function guard(root, now, date) {
  const current = kst(now);
  if (current.date !== date) throw new ProbeError("date");
  // 거래일 여부가 불확실한 휴일에도 저장 실행이 확인되지 않으면 보수적으로 중단한다.
  if (current.minutes >= 15 * 60 + 35) {
    let snapshot;
    try { snapshot = JSON.parse(await readFile(path.join(root, ".work", "daily", `${date}.json`), "utf8")); } catch { /* 저장 완료를 확인할 수 없다. */ }
    if (snapshot?.date !== date || snapshot?.source !== "save_run") throw new ProbeError("guard");
  }
}

export function cachedToken(raw, key, now = Date.now()) {
  try {
    const encrypted = JSON.parse(raw);
    const decipher = createDecipheriv("aes-256-gcm", createHash("sha256").update(key, "utf8").digest(), Buffer.from(encrypted.iv, "base64"));
    decipher.setAuthTag(Buffer.from(encrypted.authTag, "base64"));
    const token = JSON.parse(Buffer.concat([decipher.update(Buffer.from(encrypted.data, "base64")), decipher.final()]).toString("utf8"));
    return typeof token.accessToken === "string" && token.accessToken && Date.parse(token.expiresAt) > now + 300000 ? token.accessToken : null;
  } catch { return null; }
}

async function readCachedToken(env) {
  let raw;
  if (env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN) {
    const { Redis } = await import("@upstash/redis");
    raw = await new Redis({ url: env.UPSTASH_REDIS_REST_URL, token: env.UPSTASH_REDIS_REST_TOKEN }).get("stockker:kis:token:quote");
  }
  if (!raw) {
    try { raw = await readFile(path.join(os.tmpdir(), "kis_token_cache_quote.json"), "utf8"); } catch { return null; }
  }
  return cachedToken(typeof raw === "string" ? raw : JSON.stringify(raw), env.KIS_TOKEN_ENCRYPTION_KEY || "");
}

// 응답 본문의 데이터는 보존하되 헤더와 인증 정보는 깊이에 관계없이 제외한다.
function sanitize(value, secrets) {
  if (typeof value === "string") {
    return secrets.reduce((text, secret) => secret ? text.replaceAll(secret, "[REDACTED]") : text, value);
  }
  if (typeof value === "number" && secrets.some((secret) => secret && String(value).includes(secret))) return "[REDACTED]";
  if (Array.isArray(value)) return value.map((item) => sanitize(item, secrets));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).filter(([key]) => !/^(?:headers?|authorization|proxy-authorization|app[_-]?key|app[_-]?secret|access[_-]?token|refresh[_-]?token|token|api[_-]?key|client[_-]?secret|password|cookie|set-cookie)$/i.test(key) && !secrets.some((secret) => secret && key.includes(secret))).map(([key, item]) => [key, sanitize(item, secrets)]));
  }
  return value;
}

function rows(output) {
  return Array.isArray(output) ? output : output && typeof output === "object" ? [output] : [];
}

function summary(data, timestamp, date) {
  const shown = (v) => /^-?\d+(?:\.\d+)?$/.test(String(v ?? "")) ? String(v) : "미확인";
  const pbar = data.pbar.slice().filter((r) => shown(r.stck_prpr) !== "미확인" && shown(r.acml_vol_rlim) !== "미확인").sort((a, b) => Number(b.acml_vol_rlim) - Number(a.acml_vol_rlim)).slice(0, 3);
  const daily = data.daily.slice().filter((r) => /^\d{8}$/.test(r.stck_bsop_date || "")).sort((a, b) => b.stck_bsop_date.localeCompare(a.stck_bsop_date)).slice(0, 5);
  return ["# 090710 휴림로봇", "", "매물대 기간 지정: 공식 예제에서 날짜·기간 파라미터 미확인", `매물대 구간 수: ${data.pbar.length}`, ...pbar.map((r) => `- 가격 ${r.stck_prpr}원, 누적거래량비중 ${r.acml_vol_rlim} (단위 미확인)`), "", `추정 수급 조회시각: ${timestamp} (KST)`, ...data.estimate.map((r) => `- 입력구분 ${shown(r.bsop_hour_gb)}: 외국인 ${shown(r.frgn_fake_ntby_qty)}주, 기관 ${shown(r.orgn_fake_ntby_qty)}주`), "", "일별 최근 5거래일:", ...daily.map((r) => `- ${r.stck_bsop_date}${r.stck_bsop_date === date ? " (당일 수치는 장중 잠정치일 수 있음)" : ""}: 외국인 ${shown(r.frgn_ntby_qty)}주, 기관 ${shown(r.orgn_ntby_qty)}주`), ""].join("\n");
}

export async function runProbe({ root, env, getToken = readCachedToken, request = fetch, now = () => new Date(), wait = () => new Promise((resolve) => setTimeout(resolve, 510)) }) {
  const date = kst(now()).date;
  await guard(root, now(), date);
  if (!env.KIS_APP_KEY_PROD || !env.KIS_APP_SECRET_PROD || !env.KIS_TOKEN_ENCRYPTION_KEY) throw new ProbeError("config");
  let baseUrl;
  try {
    baseUrl = new URL(env.KIS_REST_BASE_URL_PROD || "https://openapi.koreainvestment.com:9443");
    if (baseUrl.protocol !== "https:" || baseUrl.username || baseUrl.password || baseUrl.search || baseUrl.hash) throw new Error();
  } catch { throw new ProbeError("config"); }
  let token;
  try { token = await getToken(env); } catch { throw new ProbeError("cache"); }
  if (!token) throw new ProbeError("token");
  const parent = path.join(root, ".work", "analysis");
  const dir = path.join(parent, `probe-${date}`);
  // 결과 디렉터리가 있으면 API 호출도 하지 않는다.
  try {
    await mkdir(parent, { recursive: true });
    await mkdir(dir);
  } catch (error) { throw new ProbeError(error.code === "EEXIST" ? "exists" : "storage"); }
  const written = [];
  try {
    const data = {};
    const results = {};
    let timestamp;
    for (const [index, ep] of endpoints.entries()) {
      if (index) await wait();
      await guard(root, now(), date);
      if (ep.name === "estimate") timestamp = new Date(now().getTime() + 9 * 3600000).toISOString().replace("T", " ").slice(0, 19);
      const params = { ...ep.params, ...(ep.name === "daily" ? { FID_INPUT_DATE_1: date } : {}) };
      let response;
      try {
        response = await request(`${baseUrl.href.replace(/\/$/, "")}/uapi/domestic-stock/v1/quotations/${ep.endpoint}?${new URLSearchParams(params)}`, { redirect: "error", headers: { authorization: `Bearer ${token}`, appkey: env.KIS_APP_KEY_PROD, appsecret: env.KIS_APP_SECRET_PROD, tr_id: ep.tr } });
      } catch { throw new ProbeError("network"); }
      if (!response.ok) throw new ProbeError("http");
      let body;
      try { body = await response.json(); } catch { throw new ProbeError("response"); }
      if (body?.rt_cd !== "0") throw new ProbeError("api");
      const secrets = [token, env.KIS_APP_KEY_PROD, env.KIS_APP_SECRET_PROD, env.KIS_TOKEN_ENCRYPTION_KEY, env.UPSTASH_REDIS_REST_TOKEN].filter(Boolean);
      results[ep.name] = sanitize(body, secrets);
      data[ep.name] = rows(results[ep.name].output2);
    }
    const files = endpoints.map((ep) => [`${ep.name}.json`, JSON.stringify(results[ep.name], null, 2) + "\n"]);
    files.push(["summary.md", summary(data, timestamp, date)]);
    for (const [name, content] of files) {
      const file = path.join(dir, name);
      const handle = await open(file, "wx", 0o600);
      written.push(file);
      try { await handle.writeFile(content); } finally { await handle.close(); }
    }
  } catch (error) {
    await Promise.all(written.map((file) => unlink(file).catch(() => {})));
    await rmdir(dir).catch(() => {});
    throw error instanceof ProbeError ? error : new ProbeError("storage");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    console.log("저장 완료 표식 이후 시작된 수동 저장과 중복될 수 있습니다. 저장 실행이 진행 중이지 않은지 확인하세요.");
    const { default: nextEnv } = await import("@next/env");
    nextEnv.loadEnvConfig(process.cwd());
    await runProbe({ root: process.cwd(), env: process.env });
    console.log("조회 결과를 .work/analysis/probe-YYYYMMDD/에 저장했습니다.");
  } catch (error) {
    console.error(safeError(error));
    process.exitCode = 1;
  }
}
