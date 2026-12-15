// 56 — U-1·U-2 사전 등록(.work/prereg/u1-u2.md) 원자료 수집기. 사용자가 직접 실행한다:
//   node analysis/u12-collect.mjs
// 수익률·상관·F 는 계산하지 않는다(측정기 담당). 받은 응답을 원문 그대로(비밀값만 제거) 파일로 남긴다.
//
// 수집
//  1. Supabase overnight_screening_items 2026-07-02~11-20 (select 만) → raw/items.json
//  2. FHPTJ04160001 종목별 투자자매매동향(일별): 07-08~11-20 포착 종목마다 모든 포착일을 덮을 때까지 기준일을 거슬러 이동
//     → raw/investor-<종목>.json. 한 호출이 기준일부터 약 30거래일을 준다(collect-investor.cjs 와 같은 방식)
//  3. FHKUP03500100 업종기간별시세(일): 코스피 0001·코스닥 1001, 07-01~12-07 → raw/index-<코드>.json
//     경로는 앱(rest-client.ts getDomesticIndexDaily)과 collect-extra.cjs 가 쓰는 inquire-index-price 를 그대로 쓴다
//
// 안전장치(54 probe-pbar-investor.mjs 와 같은 규칙. 그 파일은 별도 작업이라 import 하지 않고 같은 동작을 여기 둔다)
//  - 사전 등록 파일 SHA256 이 고정값과 다르면 아무것도 호출하지 않고 멈춘다
//  - 토큰은 발급하지 않는다. 앱이 캐시한 시세 토큰(유효기간 5분 넘게 남음)만 쓴다
//  - KST 15:35 이후에는 그날 .work/daily/<오늘>.json 이 source=save_run 일 때만 호출한다(CLAUDE.md: 15:41 저장 실행과 동시 KIS 호출 금지).
//    호출마다 다시 확인하므로 실행 중 15:35 를 넘기면 멈춘다. 휴일 15:35 이후에도 스냅샷이 없으면 멈춘다(보수적)
//  - HTTPS 만, 리다이렉트는 따르지 않고 실패로 본다. 응답·오류 메시지의 비밀값을 지우고, 콘솔에는 건수·사유 코드만 쓴다
//  - 이어받기: 완료 파일(status=complete, 같은 해시·범위)은 건너뛴다. 쓰는 중에는 *.part, 실패는 *.error.json 이라 완료로 오인되지 않는다.
//    완료 파일은 덮어쓰지 않는다. 내용이 기대와 다르면 덮지 않고 실패 목록에 올린다
//  - 호출 간격 510ms, EGW00201(초당 건수 초과)이면 1.2초 뒤 1회만 재시도(collect-investor.cjs 와 같다).
//    페이지 상한·진행 없음 감지로 무한 반복을 막고, 연속 3건 실패면 실행 전체를 멈춘다
import { createDecipheriv, createHash } from "node:crypto";
import { link, mkdir, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const PREREG = { file: ".work/prereg/u1-u2.md", sha256: "ba903f7f40b0631f240cbf731cb14d35689169acf69d9b6ae16728ed617c539c" };
// 사용자 지시 날짜. 등록안·지시 없이 바꾸지 않는다
export const RANGE = {
  itemsFrom: "20260702", // U-1 의 [D−4, D] 상대 후보까지 포함
  itemsTo: "20261120",
  neededFrom: "20260708",
  neededTo: "20261120",
  indexFrom: "20260701",
  indexTo: "20261207",
};
export const INDEX_CODES = ["0001", "1001"];
export const DEFAULT_RAW_DIR = path.join(os.homedir(), "stockker-logs", "u12", "raw");
const KIS_BASE = "https://openapi.koreainvestment.com:9443";
const INV = { tr: "FHPTJ04160001", endpoint: "/uapi/domestic-stock/v1/quotations/investor-trade-by-stock-daily", provider: "KIS 종목별 투자자매매동향(일별)" };
const IDX = { tr: "FHKUP03500100", endpoint: "/uapi/domestic-stock/v1/quotations/inquire-index-price", provider: "KIS 국내업종 기간별시세(일)" };
const ITEM_COLUMNS = ["id", "symbol", "name", "date", "classification", "change_rate", "volume_ratio", "entry_close"];
export const LIMITS = { intervalMs: 510, backoffMs: 1200, investorMaxPages: 12, indexMaxPages: 12, indexWindowDays: 90, maxConsecutiveFailures: 3 };
const INV_UNITS = {
  stck_clpr: "원",
  acml_vol: "주",
  acml_tr_pbmn: "원",
  "*_ntby_qty": "주",
  "*_ntby_tr_pbmn": "백만원 (collect-investor.cjs 검산: 삼성 20250616 외국인 수량×가격과 일치)",
};
const IDX_UNITS = { "bstp_nmix_*": "지수 포인트", acml_vol: "미확인(원문 보존)", acml_tr_pbmn: "미확인(원문 보존)" };

export class CollectError extends Error {
  constructor(code, detail = null) {
    super(code);
    this.code = code;
    this.detail = detail; // 내부 기록용. 콘솔에 쓰지 않는다
  }
}

export function kst(now) {
  const d = new Date(now.getTime() + 9 * 3600000);
  return { date: d.toISOString().slice(0, 10).replaceAll("-", ""), minutes: d.getUTCHours() * 60 + d.getUTCMinutes() };
}

const ymd = (t) => t.toISOString().slice(0, 10).replaceAll("-", "");
const toDate = (d) => new Date(Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8)));
export const prevDay = (d) => ymd(new Date(toDate(d).getTime() - 86400000));
const addDays = (d, n) => ymd(new Date(toDate(d).getTime() + n * 86400000));

export async function verifyPrereg(root) {
  let text;
  try {
    text = await readFile(path.join(root, PREREG.file));
  } catch {
    throw new CollectError("prereg_missing");
  }
  if (createHash("sha256").update(text).digest("hex") !== PREREG.sha256) throw new CollectError("prereg_hash_mismatch");
}

export async function guard(root, now, runDate) {
  const cur = kst(now);
  if (cur.date !== runDate) throw new CollectError("date_changed");
  if (cur.minutes >= 15 * 60 + 35) {
    let snap = null;
    try {
      snap = JSON.parse(await readFile(path.join(root, ".work", "daily", `${runDate}.json`), "utf8"));
    } catch {
      // 저장 완료를 확인할 수 없다
    }
    if (snap?.date !== runDate || snap?.source !== "save_run") throw new CollectError("save_run_not_confirmed");
  }
}

// 응답 본문은 보존하되 헤더·인증 필드와 알려진 비밀값은 깊이와 관계없이 지운다(54 와 같은 규칙)
const SECRET_KEY = /^(?:headers?|authorization|proxy-authorization|app[_-]?key|app[_-]?secret|access[_-]?token|refresh[_-]?token|token|api[_-]?key|apikey|client[_-]?secret|password|cookie|set-cookie)$/i;
export function sanitize(value, secrets) {
  if (typeof value === "string") return secrets.reduce((t, s) => (s ? t.replaceAll(s, "[REDACTED]") : t), value);
  if (typeof value === "number" && secrets.some((s) => s && String(value).includes(s))) return "[REDACTED]";
  if (Array.isArray(value)) return value.map((v) => sanitize(v, secrets));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([k]) => !SECRET_KEY.test(k) && !secrets.some((s) => s && k.includes(s)))
        .map(([k, v]) => [k, sanitize(v, secrets)])
    );
  }
  return value;
}

const asRows = (o) => (Array.isArray(o) ? o : o && typeof o === "object" ? [o] : []);
const validDate = (r) => /^\d{8}$/.test(String(r?.stck_bsop_date ?? ""));

/**
 * 앱 토큰 캐시(src/server/kis/auth.ts) 복호화 — sha256(KIS_TOKEN_ENCRYPTION_KEY) 키, AES-256-GCM {iv, authTag, data}.
 * 유효기간이 5분 넘게 남은 accessToken 만 돌려준다. 복호화·형식 오류는 null(토큰 없음으로 보고 중단).
 */
export function cachedToken(raw, key, now = Date.now()) {
  try {
    const enc = JSON.parse(raw);
    const decipher = createDecipheriv("aes-256-gcm", createHash("sha256").update(key, "utf8").digest(), Buffer.from(enc.iv, "base64"));
    decipher.setAuthTag(Buffer.from(enc.authTag, "base64"));
    const token = JSON.parse(Buffer.concat([decipher.update(Buffer.from(enc.data, "base64")), decipher.final()]).toString("utf8"));
    return typeof token.accessToken === "string" && token.accessToken && Date.parse(token.expiresAt) > now + 300000 ? token.accessToken : null;
  } catch {
    return null;
  }
}

export async function readCachedToken(env) {
  let raw;
  if (env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN) {
    const { Redis } = await import("@upstash/redis");
    raw = await new Redis({ url: env.UPSTASH_REDIS_REST_URL, token: env.UPSTASH_REDIS_REST_TOKEN }).get("stockker:kis:token:quote");
  }
  if (!raw) {
    try {
      raw = await readFile(path.join(os.tmpdir(), "kis_token_cache_quote.json"), "utf8");
    } catch {
      return null;
    }
  }
  return cachedToken(typeof raw === "string" ? raw : JSON.stringify(raw), env.KIS_TOKEN_ENCRYPTION_KEY || "");
}

// HTTPS·리다이렉트 거부를 Supabase 호출에도 건다
const strictFetch = (request) => (url, init = {}) => {
  if (!String(url).startsWith("https://")) throw new CollectError("non_https_url");
  return request(url, { ...init, redirect: "error" });
};

async function selectItemsFromSupabase(env, request) {
  if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) throw new CollectError("supabase_env_missing");
  const { createClient } = await import("@supabase/supabase-js");
  const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false },
    global: { fetch: strictFetch(request) },
  });
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db
      .from("overnight_screening_items")
      .select(ITEM_COLUMNS.join(","))
      .gte("date", RANGE.itemsFrom)
      .lte("date", RANGE.itemsTo)
      .order("date", { ascending: true })
      .order("symbol", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + 999);
    if (error) throw new CollectError("supabase_select_failed");
    rows.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  return rows;
}

/** 완성 전 임시 파일은 분리하고 link로 기존 완료 파일을 원자적으로 보호한다. */
async function writeFinal(file, obj) {
  const part = `${file}.${process.pid}-${Math.random().toString(36).slice(2)}.part`;
  await writeFile(part, JSON.stringify(obj, null, 1) + "\n", { mode: 0o600, flag: "wx" });
  try {
    await link(part, file);
  } catch (e) {
    if (e.code === "EEXIST") throw new CollectError("final_exists");
    throw e;
  } finally {
    await rm(part, { force: true });
  }
}

async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (e) {
    return e.code === "ENOENT" ? undefined : null;
  }
}

function commonMeta(schema, source) {
  return { schema, status: "complete", prereg: { ...PREREG }, collectedAt: new Date().toISOString(), source };
}

/** 완료 파일인지: 스키마·상태·해시와 범위가 이번 실행 기대와 같은가. */
export function isCompleteFile(obj, kind, expect) {
  if (!obj || obj.status !== "complete" || obj.prereg?.sha256 !== PREREG.sha256 || !Array.isArray(obj.rows)) return false;
  if (kind === "items") return obj.schema === "u12-items/1" && obj.range?.from === RANGE.itemsFrom && obj.range?.to === RANGE.itemsTo && obj.count === obj.rows.length;
  const dates = obj.rows.map((r) => r?.stck_bsop_date);
  if (!dates.length || dates.some((d, i) => !/^\d{8}$/.test(String(d ?? "")) || (i > 0 && d <= dates[i - 1])) || obj.coverage?.from !== dates[0] || obj.coverage?.to !== dates.at(-1) || !Array.isArray(obj.pages) || obj.pages.length === 0) return false;
  const pageRows = new Map();
  for (const page of obj.pages) for (const row of asRows(page?.output2)) {
    if (!validDate(row) || (kind === "index" && (row.stck_bsop_date < RANGE.indexFrom || row.stck_bsop_date > RANGE.indexTo))) continue;
    if (!pageRows.has(row.stck_bsop_date)) pageRows.set(row.stck_bsop_date, row);
  }
  if (pageRows.size !== dates.length || obj.rows.some((row) => JSON.stringify(pageRows.get(row.stck_bsop_date)) !== JSON.stringify(row))) return false;
  if (kind === "investor") {
    if (obj.schema !== "u12-investor/1" || obj.symbol !== expect.symbol || !Array.isArray(obj.neededDates) || !Array.isArray(obj.coverage.missingNeeded)) return false;
    const needed = obj.neededDates;
    if (!needed.length || needed.some((d, i) => !/^\d{8}$/.test(String(d)) || (i > 0 && d <= needed[i - 1])) || !expect.neededDates.every((d) => needed.includes(d))) return false;
    const missing = needed.filter((d) => !dates.includes(d));
    return obj.coverage.from <= needed[0] && obj.coverage.neededFrom === needed[0] && obj.coverage.neededTo === needed.at(-1) && obj.coverage.firstAnchor === needed.at(-1) && JSON.stringify(obj.coverage.missingNeeded) === JSON.stringify(missing);
  }
  return kind === "index" && obj.schema === "u12-index/1" && obj.code === expect.code && obj.requested?.from === RANGE.indexFrom && obj.requested?.to === RANGE.indexTo && dates[0] >= RANGE.indexFrom && dates.at(-1) <= RANGE.indexTo && obj.pages.at(-1)?.date1 === RANGE.indexFrom && (dates[0] === RANGE.indexFrom || (obj.pages.at(-1)?.output2 === null || (Array.isArray(obj.pages.at(-1)?.output2) && obj.pages.at(-1).output2.length === 0)));
}

export async function runCollect({
  root,
  rawDir = DEFAULT_RAW_DIR,
  runsDir = path.join(path.dirname(rawDir), "runs"),
  env,
  getToken = readCachedToken,
  request = fetch,
  selectItems = selectItemsFromSupabase,
  now = () => new Date(),
  wait = (ms) => new Promise((r) => setTimeout(r, ms)),
  log = console.log,
}) {
  await verifyPrereg(root);
  const runDate = kst(now()).date;
  await guard(root, now(), runDate);
  if (!env.KIS_APP_KEY_PROD || !env.KIS_APP_SECRET_PROD || !env.KIS_TOKEN_ENCRYPTION_KEY) throw new CollectError("kis_env_missing");
  await mkdir(rawDir, { recursive: true });
  const lock = path.join(rawDir, ".collect-lock");
  try { await mkdir(lock); } catch (e) { if (e.code === "EEXIST") throw new CollectError("collect_locked"); throw e; }
  try {
    let token = await getToken(env);
    if (!token) throw new CollectError("no_cached_token");
    const seenTokens = new Set([token]);
    const secrets = () =>
      [...seenTokens, env.KIS_APP_KEY_PROD, env.KIS_APP_SECRET_PROD, env.KIS_TOKEN_ENCRYPTION_KEY, env.UPSTASH_REDIS_REST_TOKEN, env.SUPABASE_SERVICE_ROLE_KEY].filter(Boolean);

    const summary = { startedAt: now().toISOString(), runDate, calls: 0, items: null, complete: [], skipped: [], failed: [], aborted: null };
    let lastCall = 0;

    // KIS 호출 하나. 비정상 응답은 사유 코드로 던진다(본문·헤더는 메시지에 넣지 않는다)
    const kisGet = async (ep, params) => {
      const call = async () => {
        const gap = Date.now() - lastCall;
        if (lastCall && gap < LIMITS.intervalMs) await wait(LIMITS.intervalMs - gap);
        try { token = await getToken(env); } catch { throw new CollectError("no_cached_token"); }
        if (!token) throw new CollectError("no_cached_token");
        seenTokens.add(token);
        await guard(root, now(), runDate);
        lastCall = Date.now();
        summary.calls++;
        let res;
        try {
          res = await strictFetch(request)(`${KIS_BASE}${ep.endpoint}?${new URLSearchParams(params)}`, {
            headers: {
              "content-type": "application/json; charset=utf-8",
              authorization: `Bearer ${token}`,
              appkey: env.KIS_APP_KEY_PROD,
              appsecret: env.KIS_APP_SECRET_PROD,
              tr_id: ep.tr,
            },
          });
        } catch (e) {
          if (e instanceof CollectError) throw e;
          throw new CollectError("network_error"); // 리다이렉트 거부 포함
        }
        let body = null;
        try {
          body = await res.json();
        } catch {
          // 본문이 JSON 이 아니다
        }
        return { status: res.status, ok: res.ok, body };
      };
      let r = await call();
      if (r.body?.msg_cd === "EGW00201") {
        await wait(LIMITS.backoffMs);
        r = await call();
      }
      if (!r.body) throw new CollectError(`bad_body_http_${r.status}`);
      if (!r.ok || r.body.rt_cd !== "0") throw new CollectError("kis_error");
      return { status: r.status, body: sanitize(r.body, secrets()) };
    };

    // 1. 포착 목록 — 있으면 그대로 써서 이어받는 동안 대상이 바뀌지 않게 한다
    const itemsFile = path.join(rawDir, "items.json");
    let items = await readJson(itemsFile);
    if (items !== undefined && !isCompleteFile(items, "items")) throw new CollectError("items_file_invalid"); // 덮지 않는다
    if (items === undefined) {
      const rows = await selectItems(env, request);
      items = {
        ...commonMeta("u12-items/1", { provider: "Supabase overnight_screening_items (select)", columns: ITEM_COLUMNS, order: "date,symbol,id" }),
        range: { from: RANGE.itemsFrom, to: RANGE.itemsTo },
        note: "등록 제외 규칙(07-03 소급 시드 등)은 적용하지 않은 DB 행 그대로",
        count: rows.length,
        rows: sanitize(rows, secrets()),
      };
      await writeFinal(itemsFile, items);
    }
    summary.items = items.count;

    const needed = new Map();
    for (const r of items.rows) {
      if (r.date < RANGE.neededFrom || r.date > RANGE.neededTo) continue;
      if (!needed.has(r.symbol)) needed.set(r.symbol, new Set());
      needed.get(r.symbol).add(r.date);
    }

    const targets = [
      ...INDEX_CODES.map((code) => ({ kind: "index", key: code, file: path.join(rawDir, `index-${code}.json`), expect: { code } })),
      ...[...needed.keys()].sort().map((symbol) => ({
        kind: "investor",
        key: symbol,
        file: path.join(rawDir, `investor-${symbol}.json`),
        expect: { symbol, neededDates: [...needed.get(symbol)].sort() },
      })),
    ];

    let consecutive = 0;
    for (const t of targets) {
      const prev = await readJson(t.file);
      if (prev !== undefined) {
        if (isCompleteFile(prev, t.kind, t.expect)) summary.skipped.push(t.key);
        else summary.failed.push({ key: t.key, code: "existing_file_mismatch" }); // 덮지 않는다
        continue;
      }
      try {
        const obj = t.kind === "index" ? await collectIndex(t.expect.code, kisGet) : await collectInvestor(t.expect, kisGet);
        await writeFinal(t.file, obj);
        await rm(t.file.replace(/\.json$/, ".error.json"), { force: true });
        summary.complete.push(t.key);
        consecutive = 0;
      } catch (e) {
        const code = e instanceof CollectError ? e.code : "write_error";
        const abort = ["date_changed", "save_run_not_confirmed", "no_cached_token", "prereg_hash_mismatch"].includes(code);
        await writeFile(
          t.file.replace(/\.json$/, ".error.json"),
          JSON.stringify({ schema: `u12-${t.kind}/1`, status: "failed", key: t.key, code, partial: e?.detail?.partial ?? null, prereg: { ...PREREG }, at: now().toISOString() }, null, 1) + "\n",
          { mode: 0o600 }
        ).catch(() => {});
        summary.failed.push({ key: t.key, code });
        if (abort) {
          summary.aborted = code;
          break;
        }
        if (++consecutive >= LIMITS.maxConsecutiveFailures) {
          summary.aborted = "consecutive_failures";
          break;
        }
      }
    }

    summary.finishedAt = now().toISOString();
    summary.targets = targets.length;
    await mkdir(runsDir, { recursive: true });
    await writeFile(path.join(runsDir, `run-${summary.startedAt.replace(/[:.]/g, "-")}.json`), JSON.stringify(summary, null, 1) + "\n", { mode: 0o600 });
    log(
      `대상 ${targets.length} (지수 ${INDEX_CODES.length} + 종목 ${needed.size}) / 완료 ${summary.complete.length} 건너뜀 ${summary.skipped.length} 실패 ${summary.failed.length} / 호출 ${summary.calls}` +
        (summary.aborted ? ` / 중단 ${summary.aborted}` : "")
    );
    for (const f of summary.failed.slice(0, 30)) log(`  실패 ${f.key} ${f.code}`);
    return summary;
  } finally { await rmdir(lock); }
}

/** 기준일을 거슬러 이동하며 모든 포착일(neededDates)을 덮는다. */
export async function collectInvestor({ symbol, neededDates }, kisGet) {
  const neededFrom = neededDates[0];
  const neededTo = neededDates.at(-1);
  const byDate = new Map();
  const pages = [];
  let anchor = neededTo;
  let prevOldest = null;
  const partial = () => ({ pages: pages.length, from: [...byDate.keys()].sort()[0] ?? null, anchor });
  for (let page = 0; page < LIMITS.investorMaxPages; page++) {
    let res;
    try {
      res = await kisGet(INV, { FID_COND_MRKT_DIV_CODE: "J", FID_INPUT_ISCD: symbol, FID_INPUT_DATE_1: anchor, FID_ORG_ADJ_PRC: "", FID_ETC_CLS_CODE: "" });
    } catch (e) {
      e.detail = { partial: partial() };
      throw e;
    }
    const b = res.body;
    pages.push({ anchor, fetchedAt: new Date().toISOString(), httpStatus: res.status, rt_cd: b.rt_cd, msg_cd: b.msg_cd ?? null, msg1: b.msg1 ?? null, output1: b.output1 ?? null, output2: b.output2 ?? null });
    const rows = asRows(b.output2).filter(validDate);
    if (!rows.length) throw new CollectError("empty_page", { partial: partial() });
    const oldest = rows.map((r) => String(r.stck_bsop_date)).sort()[0];
    if (prevOldest !== null && oldest >= prevOldest) throw new CollectError("no_progress", { partial: partial() });
    prevOldest = oldest;
    for (const r of rows) if (!byDate.has(String(r.stck_bsop_date))) byDate.set(String(r.stck_bsop_date), r);
    if (oldest <= neededFrom) {
      const dates = [...byDate.keys()].sort();
      return {
        ...commonMeta("u12-investor/1", { provider: INV.provider, tr: INV.tr, endpoint: INV.endpoint, params: { FID_COND_MRKT_DIV_CODE: "J", FID_ORG_ADJ_PRC: "", FID_ETC_CLS_CODE: "" } }),
        symbol,
        neededDates,
        coverage: { from: dates[0], to: dates.at(-1), firstAnchor: neededTo, neededFrom, neededTo, missingNeeded: neededDates.filter((d) => !byDate.has(d)) },
        units: INV_UNITS,
        rows: dates.map((d) => byDate.get(d)),
        pages,
        calls: pages.length,
      };
    }
    anchor = prevDay(oldest);
  }
  throw new CollectError("max_pages", { partial: partial() });
}

/** 07-01~12-07 일별. 창(90일) 끝에서 가장 오래된 날 전날로 옮기며, 요청 시작일까지 더 이전 행이 없음을 확인하면 끝낸다. */
export async function collectIndex(code, kisGet) {
  const byDate = new Map();
  const pages = [];
  let end = RANGE.indexTo;
  let prevOldest = null;
  const partial = () => ({ pages: pages.length, from: [...byDate.keys()].sort()[0] ?? null, end });
  for (let page = 0; page < LIMITS.indexMaxPages; page++) {
    const date1 = addDays(end, -LIMITS.indexWindowDays) < RANGE.indexFrom ? RANGE.indexFrom : addDays(end, -LIMITS.indexWindowDays);
    let res;
    try {
      res = await kisGet(IDX, { FID_COND_MRKT_DIV_CODE: "U", FID_INPUT_ISCD: code, FID_INPUT_DATE_1: date1, FID_INPUT_DATE_2: end, FID_PERIOD_DIV_CODE: "D" });
    } catch (e) {
      e.detail = { partial: partial() };
      throw e;
    }
    const b = res.body;
    pages.push({ date1, date2: end, fetchedAt: new Date().toISOString(), httpStatus: res.status, rt_cd: b.rt_cd, msg_cd: b.msg_cd ?? null, msg1: b.msg1 ?? null, output1: b.output1 ?? null, output2: b.output2 ?? null });
    const rows = asRows(b.output2).filter(validDate).filter((r) => r.stck_bsop_date >= RANGE.indexFrom && r.stck_bsop_date <= RANGE.indexTo);
    if (!rows.length) {
      if (date1 === RANGE.indexFrom && byDate.size) {
        end = null; // 요청 시작일까지 더 이전 행이 없다 — 완료
        break;
      }
      throw new CollectError("empty_page", { partial: partial() });
    }
    const oldest = rows.map((r) => String(r.stck_bsop_date)).sort()[0];
    if (prevOldest !== null && oldest >= prevOldest) throw new CollectError("no_progress", { partial: partial() });
    prevOldest = oldest;
    for (const r of rows) if (!byDate.has(String(r.stck_bsop_date))) byDate.set(String(r.stck_bsop_date), r);
    if (oldest === RANGE.indexFrom) {
      end = null;
      break;
    }
    end = prevDay(oldest);
  }
  if (end !== null) throw new CollectError("max_pages", { partial: partial() });
  const dates = [...byDate.keys()].sort();
  return {
    ...commonMeta("u12-index/1", { provider: IDX.provider, tr: IDX.tr, endpoint: IDX.endpoint, params: { FID_COND_MRKT_DIV_CODE: "U", FID_PERIOD_DIV_CODE: "D" } }),
    code,
    requested: { from: RANGE.indexFrom, to: RANGE.indexTo },
    coverage: { from: dates[0], to: dates.at(-1) },
    units: IDX_UNITS,
    fields: { open: "bstp_nmix_oprc", close: "bstp_nmix_prpr", high: "bstp_nmix_hgpr", low: "bstp_nmix_lwpr" },
    rows: dates.map((d) => byDate.get(d)),
    pages,
    calls: pages.length,
  };
}

/** .env.local 만 읽는다(다른 env 파일은 보지 않는다). 값은 반환만 하고 출력하지 않는다. */
async function readEnvLocal(root) {
  const env = {};
  const raw = await readFile(path.join(root, ".env.local"), "utf8");
  for (const line of raw.split("\n")) {
    const m = line.match(/^([A-Za-z0-9_]+)=(.*)$/);
    if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
  return env;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const root = process.cwd();
    const env = await readEnvLocal(root);
    const s = await runCollect({ root, env });
    if (s.aborted || s.failed.length) process.exitCode = 1;
  } catch (e) {
    // 사유 코드만 쓴다 — 메시지·스택에 응답이나 설정값이 섞일 수 있다
    console.error(`수집 중단: ${e instanceof CollectError ? e.code : "unexpected_error"}`);
    process.exitCode = 1;
  }
}
