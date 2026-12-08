import { createHash } from "node:crypto";
import { readFile, readdir, mkdir, open, rmdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const PREREG_HASH = "ba903f7f40b0631f240cbf731cb14d35689169acf69d9b6ae16728ed617c539c";
export const ADDENDUM_HASH = "ed8fda04273dc58927bc1087d10aa8694f6c0c8ee11694076791aaa4b9251139";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const COST = 0.257;
export const SECURITY_STOCKS = ["263860", "053800", "356680", "158430", "203650", "456010"];

class MeasureError extends Error {
  constructor(code, message = code) { super(message); this.code = code; }
}

export async function verifyPrereg(file = path.join(ROOT, ".work/prereg/u1-u2.md"), addendumFile = path.join(path.dirname(file), "u1-u2-addendum-1.md")) {
  const hash = createHash("sha256").update(await readFile(file)).digest("hex");
  if (hash !== PREREG_HASH) throw new MeasureError("prereg_hash_mismatch", "사전 등록 해시 불일치");
  const addendumHash = createHash("sha256").update(await readFile(addendumFile)).digest("hex");
  if (addendumHash !== ADDENDUM_HASH) throw new MeasureError("addendum_hash_mismatch", "추가 정의 해시 불일치");
}

export async function refuseExistingResult(dir) {
  let files;
  try { files = await readdir(dir); } catch (e) { if (e.code === "ENOENT") return; throw e; }
  if (files.some((f) => /^result-\d{8}\.json$/.test(f))) throw new MeasureError("result_exists", "기존 결과 파일이 있어 중단");
}

const positive = (x) => x !== null && x !== undefined && x !== "" && Number.isFinite(Number(x)) && Number(x) > 0;
const numeric = (x) => x !== null && x !== undefined && x !== "" && Number.isFinite(Number(x)) ? Number(x) : null;
const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;

// 같은 날짜의 서로 다른 유효 종가는 결측으로 취급한다.
export function canonicalCloses(rows) {
  const dates = new Map();
  const halted = new Set(rows.filter((r) => r.halted === true).map((r) => r.date));
  for (const row of rows) {
    if (!row.date || halted.has(row.date) || !positive(row.close)) continue;
    const values = dates.get(row.date) ?? new Set();
    values.add(Number(row.close));
    dates.set(row.date, values);
  }
  return new Map([...dates].filter(([, v]) => v.size === 1).map(([d, v]) => [d, [...v][0]]));
}

// 발굴 이전 행도 상관 계산에 쓴다. 동일 날짜의 가격이나 정지 여부가 다르면 확정하지 않는다.
export function canonicalBars(rows) {
  const grouped = new Map();
  for (const row of rows) {
    if (!row.date) continue;
    const list = grouped.get(row.date) ?? [];
    list.push(row); grouped.set(row.date, list);
  }
  const bars = new Map();
  for (const [date, list] of grouped) {
    const pick = (field) => {
      const values = new Set(list.map((r) => r[field]).filter(positive).map(Number));
      return values.size === 1 ? [...values][0] : null;
    };
    const halted = list.some((r) => r.halted === true) ? true : list.every((r) => r.halted === false) ? false : null;
    bars.set(date, { open: pick("open"), close: pick("close"), halted });
  }
  return bars;
}

export function correlation(closesA, closesB, calendar, date) {
  const i = calendar.indexOf(date);
  if (i < 21) return { rho: null, pairs: 0 };
  const a = [], b = [];
  for (let j = i - 20; j < i; j++) {
    const p = calendar[j - 1], d = calendar[j];
    const a0 = closesA.get(p), a1 = closesA.get(d), b0 = closesB.get(p), b1 = closesB.get(d);
    if ([a0, a1, b0, b1].every(positive)) { a.push(a1 / a0 - 1); b.push(b1 / b0 - 1); }
  }
  if (a.length < 15) return { rho: null, pairs: a.length };
  const ma = mean(a), mb = mean(b);
  let ab = 0, aa = 0, bb = 0;
  for (let j = 0; j < a.length; j++) { const x = a[j] - ma, y = b[j] - mb; ab += x * y; aa += x * x; bb += y * y; }
  return { rho: aa && bb ? ab / Math.sqrt(aa * bb) : null, pairs: a.length };
}

export const isCompanion = (rho) => rho !== null && rho >= 0.5;

export function companionGroup(item, items, calendar, prices) {
  const i = calendar.indexOf(item.date);
  if (i < 4) return { group: null, t: null };
  const dates = new Set(calendar.slice(i - 4, i + 1));
  const candidates = [...new Set(items.filter((r) => r.symbol !== item.symbol && dates.has(r.date)).map((r) => r.symbol))];
  if (!candidates.length) return { group: "T0", t: 0 };
  let valid = 0, t = 0;
  for (const symbol of candidates) {
    const result = correlation(prices.get(item.symbol) ?? new Map(), prices.get(symbol) ?? new Map(), calendar, item.date);
    if (result.rho === null) continue;
    valid++;
    if (isCompanion(result.rho)) t++;
  }
  if (!valid) return { group: null, t: null };
  return { group: t ? "T1+" : "T0", t };
}

export function flow(foreignMillion, institutionMillion, turnoverWon) {
  const f = numeric(foreignMillion), g = numeric(institutionMillion), v = numeric(turnoverWon);
  if (f === null || g === null || v === null || v <= 0) return { group: null, value: null, reason: "missing" };
  const value = (f + g) * 1e6 / v;
  if (value === 0) return { group: null, value: 0, reason: "zero" };
  return { group: value > 0 ? "F+" : "F-", value, direction: f > 0 && g > 0 ? "both_buy" : f < 0 && g < 0 ? "both_sell" : "one_side" };
}

export function stats(values) {
  const xs = values.filter((v) => typeof v === "number" && Number.isFinite(v));
  if (!xs.length) return { n: 0, mean: null, sd: null, se: null };
  const avg = mean(xs);
  const sd = xs.length > 1 ? Math.sqrt(xs.reduce((s, x) => s + (x - avg) ** 2, 0) / (xs.length - 1)) : null;
  return { n: xs.length, mean: avg, sd, se: sd === null ? null : sd / Math.sqrt(xs.length) };
}

function groupedMeans(rows, key, value) {
  const groups = new Map();
  for (const r of rows) {
    if (!Number.isFinite(r[value])) continue;
    const a = groups.get(r[key]) ?? [];
    a.push(r[value]); groups.set(r[key], a);
  }
  return [...groups.values()].map(mean);
}

export function compareGroups(positiveRows, negativeRows, horizon = "day3") {
  const unit = (rows) => {
    const valid = rows.filter((r) => Number.isFinite(r[horizon]));
    return { rows: stats(valid.map((r) => r[horizon])), symbols: stats(groupedMeans(valid, "symbol", horizon)), dates: stats(groupedMeans(valid, "date", horizon)) };
  };
  const a = unit(positiveRows), b = unit(negativeRows);
  const ratio = (x, y) => {
    if (x.se === null || y.se === null) return null;
    const d = x.mean - y.mean, se = Math.hypot(x.se, y.se);
    return se === 0 ? (d > 0 ? Infinity : d < 0 ? -Infinity : 0) : d / se;
  };
  const rowZ = ratio(a.rows, b.rows), symbolZ = ratio(a.symbols, b.symbols);
  const enough = a.rows.n >= 30 && b.rows.n >= 30 && a.symbols.n >= 30 && b.symbols.n >= 30;
  const verdict = !enough || rowZ === null || symbolZ === null ? "판별 불가" : rowZ >= 2.24 && symbolZ >= 2.24 ? "구분된다" : rowZ <= -2.24 && symbolZ <= -2.24 ? "반대 방향" : "구분되지 않음";
  return { positive: a, negative: b, rowZ, symbolZ, verdict };
}

// 입력은 어댑터가 검증한 정규화 값이며 D 이후의 캘린더 인덱스로만 결과를 계산한다.
export function outcome(item, calendar, stock, index, actions, horizon) {
  const i = calendar.indexOf(item.date), k = horizon === "RO" ? 1 : Number(horizon.slice(3));
  if (i < 0 || !calendar[i + 5] || !calendar[i + k]) return { value: null, reason: "calendar" };
  const end = calendar[i + k], limit = calendar[i + 5];
  if (actions.some((a) => a.symbol === item.symbol && a.date > item.date && a.date <= limit)) return { value: null, reason: "corporate_action" };
  const required = calendar.slice(i, i + k + 1);
  if (required.some((d) => stock.get(d)?.halted !== false)) return { value: null, reason: "halted_or_missing" };
  const field = horizon === "RO" ? "open" : "close";
  const c0 = stock.get(item.date)?.close, ck = stock.get(end)?.[field];
  const i0 = index.get(item.date)?.close, ik = index.get(end)?.[field];
  if (![c0, ck, i0, ik].every(positive)) return { value: null, reason: "price_missing" };
  return { value: (ck / c0 - 1) * 100 - (ik / i0 - 1) * 100 - COST, reason: null };
}

// 각 행은 독립 계산에서 얻은 묶음·호라이즌 값을 담는다. 원자료 입력 형식은 여기서 결정하지 않는다.
export function summarizeMeasurements(rows) {
  const horizons = ["RO", "day1", "day3", "day5"];
  const u1 = {}, u2 = {}, cross = {}, exclusions = {};
  for (const h of horizons) {
    const valid = rows.filter((r) => Number.isFinite(r[h]));
    u1[h] = compareGroups(valid.filter((r) => r.u1 === "T1+"), valid.filter((r) => r.u1 === "T0"), h);
    u2[h] = compareGroups(valid.filter((r) => r.u2 === "F+"), valid.filter((r) => r.u2 === "F-"), h);
    if (h !== "day3") { delete u1[h].verdict; delete u2[h].verdict; }
    exclusions[h] = {};
    for (const r of rows.filter((r) => !Number.isFinite(r[h]))) {
      const reason = r.exclusions?.[h] ?? "missing";
      exclusions[h][reason] = (exclusions[h][reason] ?? 0) + 1;
    }
  }
  for (const a of ["T0", "T1+"]) for (const b of ["F+", "F-"]) {
    const cell = rows.filter((r) => r.u1 === a && r.u2 === b);
    cross[`${a}|${b}`] = { count: cell.length, day3: stats(cell.map((r) => r.day3)) };
  }
  const auxiliary = {};
  for (const [name, predicate] of Object.entries({ T1: (r) => r.t === 1, T2plus: (r) => r.t >= 2, both_buy: (r) => r.direction === "both_buy", one_side: (r) => r.direction === "one_side", both_sell: (r) => r.direction === "both_sell" })) {
    const group = rows.filter(predicate);
    auxiliary[name] = { count: group.length, day3: stats(group.map((r) => r.day3)) };
  }
  const diagnostics = Object.fromEntries(["F+", "F-"].map((g) => {
    const r = rows.filter((row) => row.u2 === g);
    return [g, { change: stats(r.map((v) => v.change)), volumeRatio: stats(r.map((v) => v.volumeRatio)) }];
  }));
  const classification = {
    u1: { T0: rows.filter((r) => r.u1 === "T0").length, T1plus: rows.filter((r) => r.u1 === "T1+").length, unclassified: rows.filter((r) => r.u1 == null).length },
    u2: { positive: rows.filter((r) => r.u2 === "F+").length, negative: rows.filter((r) => r.u2 === "F-").length, zero: rows.filter((r) => r.flowReason === "zero").length, missing: rows.filter((r) => r.flowReason === "missing").length },
  };
  return { classification, u1, u2, exclusions, cross, auxiliary, diagnostics, fTertiles: tertiles(rows) };
}

export function tertiles(rows) {
  const valid = rows.filter((r) => typeof r.f === "number" && Number.isFinite(r.f) && r.f !== 0);
  const ordered = valid.map((r) => r.f).sort((a, b) => a - b);
  if (!ordered.length) return { n: 0, q1: null, q2: null, lower: { count: 0, day3: stats([]) }, middle: { count: 0, day3: stats([]) }, upper: { count: 0, day3: stats([]) } };
  const q1 = ordered[Math.ceil(ordered.length / 3) - 1], q2 = ordered[Math.ceil(2 * ordered.length / 3) - 1];
  const group = (predicate) => { const subset = valid.filter((r) => predicate(r.f)); return { count: subset.length, day3: stats(subset.map((r) => r.day3)) }; };
  return { n: ordered.length, q1, q2, lower: group((f) => f <= q1), middle: group((f) => f > q1 && f <= q2), upper: group((f) => f > q2) };
}

export function securityGrouping(pairs, insufficient = []) {
  const eligible = SECURITY_STOCKS.filter((symbol) => !insufficient.includes(symbol));
  const adjacency = new Map(eligible.map((symbol) => [symbol, []]));
  for (const pair of pairs) {
    if (!adjacency.has(pair.a) || !adjacency.has(pair.b) || pair.validReturns < 15 || !Number.isFinite(pair.rho) || pair.rho < 0.5) continue;
    adjacency.get(pair.a).push(pair.b); adjacency.get(pair.b).push(pair.a);
  }
  const seen = new Set(), components = [];
  for (const symbol of eligible) {
    if (seen.has(symbol)) continue;
    const stack = [symbol], component = [];
    seen.add(symbol);
    while (stack.length) {
      const current = stack.pop(); component.push(current);
      for (const next of adjacency.get(current)) if (!seen.has(next)) { seen.add(next); stack.push(next); }
    }
    components.push(component.sort());
  }
  components.sort((a, b) => b.length - a.length || a.join(",").localeCompare(b.join(",")));
  const largestGroup = components[0] ?? [];
  return { pass: largestGroup.length >= 4, largestGroup, insufficient: [...insufficient].sort() };
}

function validReturns(closes, calendar, date) {
  const i = calendar.indexOf(date);
  if (i < 21) return 0;
  let n = 0;
  for (let j = i - 20; j < i; j++) if (positive(closes.get(calendar[j - 1])) && positive(closes.get(calendar[j]))) n++;
  return n;
}

export function checkGroups(items, calendar, prices) {
  const counts = { T0: 0, "T1+": 0, unclassified: 0 };
  for (const item of items.filter((r) => r.date >= "20260708" && r.date <= "20261120")) {
    const { group } = companionGroup(item, items, calendar, prices);
    counts[group ?? "unclassified"]++;
  }
  const pairs = [];
  for (let i = 0; i < SECURITY_STOCKS.length; i++) for (let j = i + 1; j < SECURITY_STOCKS.length; j++) {
    const a = SECURITY_STOCKS[i], b = SECURITY_STOCKS[j];
    const { rho, pairs: n } = correlation(prices.get(a) ?? new Map(), prices.get(b) ?? new Map(), calendar, "20261127");
    pairs.push({ a, b, rho, validReturns: n, linked: rho === null ? null : isCompanion(rho) });
  }
  const insufficient = SECURITY_STOCKS.filter((symbol) => validReturns(prices.get(symbol) ?? new Map(), calendar, "20261127") < 15);
  return { pairs, counts, ...securityGrouping(pairs, insufficient) };
}

export function parseRaw(raw, kind, key) {
  const schema = kind === "investor" ? "u12-investor/1" : "u12-index/1";
  if (!raw || raw.schema !== schema || raw.status !== "complete" || raw.prereg?.sha256 !== PREREG_HASH || !Array.isArray(raw.rows) || !raw.coverage || (kind === "investor" ? raw.symbol !== key : raw.code !== key)) throw new MeasureError("raw_invalid", `raw ${kind} 형식 오류`);
  const validDate = (d) => /^\d{8}$/.test(String(d ?? ""));
  if (!validDate(raw.coverage.from) || !validDate(raw.coverage.to) || raw.coverage.from > raw.coverage.to || raw.rows.some((r) => !validDate(r?.stck_bsop_date) || r.stck_bsop_date < raw.coverage.from || r.stck_bsop_date > raw.coverage.to)) throw new MeasureError("raw_invalid", `raw ${kind} 범위 오류`);
  if (kind === "investor" && (!Array.isArray(raw.neededDates) || !Array.isArray(raw.coverage.missingNeeded) || !validDate(raw.coverage.neededFrom) || !validDate(raw.coverage.neededTo))) throw new MeasureError("raw_invalid", "raw investor 범위 오류");
  if (kind === "index" && (!validDate(raw.requested?.from) || !validDate(raw.requested?.to) || raw.fields?.open !== "bstp_nmix_oprc" || raw.fields?.close !== "bstp_nmix_prpr")) throw new MeasureError("raw_invalid", "raw index 필드 오류");
  return kind === "investor" ? raw.rows.filter((r) => !raw.coverage.missingNeeded.includes(r.stck_bsop_date)) : raw.rows;
}

export function indexBars(rows) {
  return canonicalBars(rows.map((r) => ({ date: r.stck_bsop_date, open: r.bstp_nmix_oprc, close: r.bstp_nmix_prpr, halted: false })));
}

export function investorByDate(rows) {
  const result = new Map();
  const conflicts = new Set();
  for (const r of rows) {
    const date = r.stck_bsop_date;
    if (!/^\d{8}$/.test(String(date ?? ""))) continue;
    const entry = [numeric(r.frgn_ntby_tr_pbmn), numeric(r.orgn_ntby_tr_pbmn), numeric(r.acml_tr_pbmn)];
    if (result.has(date) && JSON.stringify(result.get(date)) !== JSON.stringify(entry)) conflicts.add(date);
    else result.set(date, entry);
  }
  for (const date of conflicts) result.delete(date);
  return result;
}

// Supabase의 결과 상한에 닿지 않도록 정렬한 읽기 전용 SELECT만 쓴다.
export async function selectAll(env, table, columns, filters, order, request = fetch) {
  if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) throw new MeasureError("supabase_env_missing", "Supabase 설정 없음");
  let base;
  try {
    base = new URL(env.NEXT_PUBLIC_SUPABASE_URL);
    if (base.protocol !== "https:" || base.username || base.password || base.search || base.hash) throw new Error();
  } catch { throw new MeasureError("supabase_url_invalid", "Supabase URL 오류"); }
  const query = new URLSearchParams({ select: columns, ...filters, order });
  const rows = [];
  for (let offset = 0; ; offset += 1000) {
    let response, data;
    try {
      response = await request(`${base.href.replace(/\/$/, "")}/rest/v1/${table}?${query}`, { redirect: "error", headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`, Range: `${offset}-${offset + 999}` } });
      if (!response.ok) throw new MeasureError(Number.isInteger(response.status) && response.status >= 100 && response.status <= 599 ? `supabase_http_${response.status}` : "supabase_http_error");
      data = await response.json();
    } catch (e) { if (e instanceof MeasureError) throw e; throw new MeasureError("supabase_request_failed", "Supabase 조회 실패"); }
    if (!Array.isArray(data)) throw new MeasureError("supabase_response_invalid", "Supabase 응답 형식 오류");
    rows.push(...data);
    if (data.length < 1000) return rows;
  }
}

export async function loadDatabase(env, request = fetch) {
  const items = await selectAll(env, "overnight_screening_items", "id,symbol,date,name,classification,change_rate,volume_ratio", { date: "gte.20260702", and: "(date.lte.20261120)" }, "date.asc,symbol.asc,id.asc", request);
  const trajectory = await selectAll(env, "stock_trajectory", "id,symbol,discovery_date,trade_date,open,close,is_pre_discovery,is_halted", { trade_date: "gte.20260601", and: "(trade_date.lte.20261207)" }, "id.asc", request);
  const calendar = await selectAll(env, "trading_calendar", "trade_date", { trade_date: "gte.20260601", and: "(trade_date.lte.20261207)" }, "trade_date.asc", request);
  const master = await selectAll(env, "stock_master", "symbol,market", {}, "symbol.asc", request);
  return { items, trajectory, calendar, master };
}

export function prepareDatabase(db) {
  const calendar = db.calendar.map((r) => r.trade_date);
  if (calendar.some((d, i) => !/^\d{8}$/.test(d) || (i && d <= calendar[i - 1]))) throw new Error("거래일 달력 오류");
  const items = db.items.map((r) => ({ symbol: r.symbol, date: r.date, change: numeric(r.change_rate), volumeRatio: numeric(r.volume_ratio) }));
  const grouped = new Map();
  for (const row of db.trajectory) {
    const list = grouped.get(row.symbol) ?? [];
    list.push({ date: row.trade_date, open: row.open, close: row.close, halted: row.is_halted, is_pre_discovery: row.is_pre_discovery });
    grouped.set(row.symbol, list);
  }
  const bars = new Map([...grouped].map(([symbol, rows]) => [symbol, canonicalBars(rows)]));
  const prices = new Map([...bars].map(([symbol, data]) => [symbol, new Map([...data].filter(([, bar]) => bar.halted === false && positive(bar.close)).map(([date, bar]) => [date, bar.close]))]));
  return { items, calendar, bars, prices, markets: new Map(db.master.map((r) => [r.symbol, r.market])) };
}

// 수집 파일이 없거나 완성 전이면 그 종목의 수급은 결측으로 남긴다.
export async function loadRawFile(rawDir, kind, key) {
  if (!/^\d{4,6}$/.test(key)) throw new MeasureError("raw_invalid", "raw 코드 오류");
  let raw;
  try { raw = JSON.parse(await readFile(path.join(rawDir, `${kind}-${key}.json`), "utf8")); }
  catch (e) { if (e.code === "ENOENT") return null; throw new MeasureError("raw_invalid", "raw 파일 읽기 오류"); }
  return parseRaw(raw, kind, key);
}

// corporate-actions.ts의 선언을 AST로 읽어 앱과 같은 목록을 사용한다. 실행 코드는 평가하지 않는다.
export async function loadCorporateActions(file = path.join(ROOT, "src/server/screening/corporate-actions.ts")) {
  const ts = await import("typescript");
  const source = ts.createSourceFile(file, await readFile(file, "utf8"), ts.ScriptTarget.Latest, true);
  let array;
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    const declaration = statement.declarationList.declarations.find((d) => d.name.getText(source) === "CORPORATE_ACTIONS");
    if (declaration) array = declaration.initializer;
  }
  if (!array || !ts.isArrayLiteralExpression(array)) throw new Error("자본변동 목록 형식 오류");
  return array.elements.map((entry) => {
    if (!ts.isObjectLiteralExpression(entry)) throw new Error("자본변동 항목 형식 오류");
    const field = (name) => {
      const prop = entry.properties.find((p) => ts.isPropertyAssignment(p) && p.name.getText(source) === name);
      return prop && ts.isStringLiteral(prop.initializer) ? prop.initializer.text : null;
    };
    const symbol = field("symbol"), date = field("date");
    if (!/^\d{6}$/.test(symbol ?? "") || !/^\d{8}$/.test(date ?? "")) throw new Error("자본변동 항목 형식 오류");
    return { symbol, date };
  });
}

export function assembleMeasurements(db, investors, indexes, actions) {
  const result = [];
  for (const item of db.items.filter((r) => r.date >= "20260708" && r.date <= "20261120")) {
    const t = companionGroup(item, db.items, db.calendar, db.prices);
    const investor = investors.get(item.symbol)?.get(item.date);
    const f = investor ? flow(...investor) : { group: null, value: null, reason: "missing" };
    const code = db.markets.get(item.symbol) === "KOSPI" ? "0001" : db.markets.get(item.symbol) === "KOSDAQ" ? "1001" : null;
    const row = { ...item, u1: t.group, t: t.t, u2: f.group, flowReason: f.reason, direction: f.direction, f: f.value, exclusions: {} };
    for (const h of ["RO", "day1", "day3", "day5"]) {
      const value = code ? outcome(item, db.calendar, db.bars.get(item.symbol) ?? new Map(), indexes.get(code) ?? new Map(), actions, h) : { value: null, reason: "market_missing" };
      row[h] = value.value;
      if (value.reason) row.exclusions[h] = value.reason;
    }
    result.push(row);
  }
  return result;
}

export async function loadMeasurementInputs(db, rawDir, actions) {
  const investors = new Map(), indexes = new Map();
  for (const code of ["0001", "1001"]) {
    const rows = await loadRawFile(rawDir, "index", code);
    if (rows) indexes.set(code, indexBars(rows));
  }
  for (const symbol of new Set(db.items.filter((i) => i.date >= "20260708" && i.date <= "20261120").map((i) => i.symbol))) {
    const rows = await loadRawFile(rawDir, "investor", symbol);
    if (rows) investors.set(symbol, investorByDate(rows));
  }
  return assembleMeasurements(db, investors, indexes, actions);
}

// 시작 전에 확인하고 계산이 끝난 뒤 다시 확인한다. 잠금과 wx는 동시에 시작한 실행끼리 충돌을 막는다.
export async function writeResult(dir, date, calculate, preregFile) {
  if (!/^\d{8}$/.test(date)) throw new Error("결과 날짜 오류");
  await verifyPrereg(preregFile);
  await refuseExistingResult(dir);
  await mkdir(dir, { recursive: true });
  const lock = path.join(dir, ".result-lock");
  try { await mkdir(lock); } catch { throw new Error("결과 실행 중 또는 잠금 존재"); }
  try {
    await refuseExistingResult(dir);
    const result = await calculate();
    const json = JSON.stringify(result, (_, value) => typeof value === "number" && !Number.isFinite(value) ? String(value) : value, 2) + "\n";
    await verifyPrereg(preregFile);
    await refuseExistingResult(dir);
    const file = path.join(dir, `result-${date}.json`);
    const handle = await open(file, "wx", 0o600);
    try { await handle.writeFile(json); } finally { await handle.close(); }
    return file;
  } finally { await rmdir(lock).catch(() => {}); }
}

export async function runCheckGroups({ env, request = fetch, root = ROOT, resultDir = path.join(os.homedir(), "stockker-logs/u12") }) {
  await verifyPrereg(path.join(root, ".work/prereg/u1-u2.md"));
  await refuseExistingResult(resultDir);
  const data = prepareDatabase(await loadDatabase(env, request));
  return checkGroups(data.items, data.calendar, data.prices);
}

export async function runResult({ env, request = fetch, root = ROOT, resultDir = path.join(os.homedir(), "stockker-logs/u12"), now = new Date() }) {
  const preregFile = path.join(root, ".work/prereg/u1-u2.md");
  await verifyPrereg(preregFile);
  await refuseExistingResult(resultDir);
  const db = prepareDatabase(await loadDatabase(env, request));
  const groupCheck = checkGroups(db.items, db.calendar, db.prices);
  if (!groupCheck.pass) {
    const error = new MeasureError("security_group_failed", "보안주 사전 점검 미통과 — U-1·U-2 결과 중단");
    error.groupCheck = groupCheck;
    throw error;
  }
  const kst = new Date(now.getTime() + 9 * 3600000).toISOString();
  const date = kst.slice(0, 10).replaceAll("-", "");
  let result;
  const file = await writeResult(resultDir, date, async () => {
    const actions = await loadCorporateActions(path.join(root, "src/server/screening/corporate-actions.ts"));
    const rows = await loadMeasurementInputs(db, path.join(resultDir, "raw"), actions);
    result = { preregHash: PREREG_HASH, addendumHash: ADDENDUM_HASH, groupCheck, ...summarizeMeasurements(rows) };
    return result;
  }, preregFile);
  let report;
  try {
    const reports = path.join(root, ".work/reports");
    await mkdir(reports, { recursive: true });
    report = path.join(reports, `${kst.slice(0, 10)}-${kst.slice(11, 16).replace(":", "")}-u12-measure.md`);
    const handle = await open(report, "wx", 0o600);
    try { await handle.writeFile(`# U-1 · U-2 측정 결과\n\n결과 파일: ${path.basename(file)}\n\n\`\`\`json\n${JSON.stringify(result, (_, v) => typeof v === "number" && !Number.isFinite(v) ? String(v) : v, 2)}\n\`\`\`\n`); } finally { await handle.close(); }
  } catch {
    const error = new MeasureError("report_failed_after_result", "결과 파일 저장 후 보고서 작성 실패 — 결과 재실행 금지");
    error.reportFailedAfterResult = true;
    throw error;
  }
  return { file, report };
}

async function readEnvLocal(root) {
  let raw;
  try { raw = await readFile(path.join(root, ".env.local"), "utf8"); }
  catch { throw new MeasureError("supabase_env_missing"); }
  const env = {};
  for (const line of raw.split("\n")) {
    const m = line.match(/^([A-Za-z0-9_]+)=(.*)$/);
    if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
  return env;
}

export async function main({ root = ROOT, args = process.argv.slice(2), resultDir = path.join(os.homedir(), "stockker-logs/u12"), request = fetch, output = console.log } = {}) {
  await verifyPrereg(path.join(root, ".work/prereg/u1-u2.md"));
  if (args.length > 1 || (args.length === 1 && args[0] !== "--check-groups")) throw new MeasureError("invalid_mode");
  await refuseExistingResult(resultDir);
  const env = await readEnvLocal(root);
  if (args[0] === "--check-groups") {
    const result = await runCheckGroups({ env, root, resultDir, request });
    output(JSON.stringify(result, null, 2));
    return;
  }
  const result = await runResult({ env, root, resultDir, request });
  output(`결과 파일 저장: ${path.basename(result.file)} / 보고서: ${path.basename(result.report)}`);
}

export function errorCode(error) { return error instanceof MeasureError ? error.code : "unexpected_error"; }

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(errorCode(error));
    process.exitCode = 1;
  });
}
