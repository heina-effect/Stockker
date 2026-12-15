// 61-1 — 2026-12-11 궤적 행 1회 복구. 사용자가 16:10 이후 ~ 다음 날 15:35 전에 직접 실행한다:
//   node analysis/recover-20261211-trajectory.mjs           (기본 dry-run: KIS 조회·계산만, DB 쓰기 없음)
//   node analysis/recover-20261211-trajectory.mjs --apply   (12/14 행 백업 → 12/11 행 삽입 → 12/14 days_after 수정)
//
// 배경: 12/11 저장 실행 누락 → 12/14 실행 때 달력에 12/11 이 없어 12/11 행을 건너뛰고 12/14 행의 days_after 를 1 작게 저장했다.
// 달력은 12/14 저녁 손으로 채웠지만 trajectory-update 는 마지막 저장일 이후만 채우므로 12/11 은 다시 채워지지 않는다.
//
// 12/11 행은 trajectory-update 와 같은 값으로 만든다.
//  - 일봉: getDomesticStockDailyAround 와 같은 엔드포인트·tr_id·비수정주가(FID_ORG_ADJ_PRC=1). 지난 날짜 한 봉이라 12/11~12/11 한 페이지만 받는다
//  - 필드: symbol·name(포착 항목)·discovery_date·trade_date·days_after(달력 기준)·OHLCV·return_from_entry(포착 entry_close 기준, 소수 2자리)
//  - 지표: computeIndicatorSeries(같은 함수)를 그룹의 12/11 이하 행 + 새 행으로 돌린 마지막 값. 12/11 실행이 했을 재계산과 같고 look-ahead 가 없다.
//    trajectory-update 는 그룹 전체를 다시 계산해 덮지만, 여기서는 12/11 행에만 넣는다 — 12/14 행은 days_after 외 변경 금지라서다.
//    shortcut: 12/14 이후 행의 지표는 12/11 빠진 시계열로 계산된 채 남는다. 그 그룹을 다음에 trajectory-update 가 재계산하면 맞춰진다
// 12/14 행은 days_after 만 달력 값으로 고친다. 12/15 이후 행은 건드리지 않고 days_after 검산만 출력한다.
// KIS: 앱이 캐시한 시세 토큰만 쓰고 발급하지 않는다(u12-collect 의 readCachedToken). 호출마다 15:35~16:10 KST 이면 멈춘다.
import { register } from "node:module";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { TRACKING_WINDOW_DAYS_AFTER } from "../src/lib/screening/tracking-types.ts";

// indicators.ts 의 `import "server-only"` 는 Next 밖 node 에서 던진다 — 빈 모듈로 돌린다(vitest 는 alias 로 처리)
register("data:text/javascript,export async function resolve(s,c,n){return s==='server-only'?{url:'data:text/javascript,',shortCircuit:true}:n(s,c)}");
const { computeIndicatorSeries, MIN_ROWS_FOR_RECALC } = await import("../src/server/screening/indicators.ts");

export const DATE = "20261211";
export const FIX_DATE = "20261214";
const CHECK_DATE = "20261215";
const LAST_DAY = TRACKING_WINDOW_DAYS_AFTER - 1; // days_after 31
export const OUT_DIR = path.join(process.cwd(), ".work", "analysis", "recover-20261211-traj");
export const BACKUP_DIR = path.join(os.homedir(), "stockker-logs");
const KIS_BASE = "https://openapi.koreainvestment.com:9443";

export function inSaveWindow(now) {
  const hm = new Date(now.getTime() + 9 * 3600_000).toISOString().slice(11, 16);
  return hm >= "15:35" && hm < "16:10";
}

async function allPages(build) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build().range(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < 1000) return out;
  }
}

export async function loadInputs(db) {
  const { data: cal, error } = await db.from("trading_calendar").select("trade_date").lte("trade_date", CHECK_DATE).order("trade_date", { ascending: false }).limit(60);
  if (error) throw new Error(error.message);
  const calendar = (cal ?? []).map((c) => c.trade_date).reverse();
  if (!calendar.includes(DATE) || !calendar.includes(FIX_DATE)) throw new Error(`trading_calendar 에 ${DATE}·${FIX_DATE} 가 모두 있어야 한다`);
  // 12/11 이 days_after 31 이 되는 발굴일이 가장 이른 대상이다
  const from = calendar[Math.max(0, calendar.indexOf(DATE) - LAST_DAY)];
  const trajectory = await allPages(() =>
    db.from("stock_trajectory").select("*").gte("discovery_date", from).lte("discovery_date", DATE)
      .order("symbol", { ascending: true }).order("discovery_date", { ascending: true }).order("trade_date", { ascending: true })
  );
  const items = await allPages(() =>
    db.from("overnight_screening_items").select("symbol,name,date,entry_close").gte("date", from).lte("date", DATE)
      .order("date", { ascending: true }).order("symbol", { ascending: true })
  );
  return { calendar, trajectory, items };
}

const daysAfterOn = (calendar, disc, day) => (calendar.includes(disc) && calendar.includes(day) ? calendar.indexOf(day) - calendar.indexOf(disc) : null);

/** 대상 그룹과 각 그룹의 12/14 수정값·12/15 검산. KIS 를 부르기 전 단계 */
export function planGroups({ calendar, trajectory, items }) {
  const groups = new Map();
  for (const r of trajectory) {
    if (r.discovery_date > DATE) continue;
    const k = `${r.symbol}|${r.discovery_date}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  const targets = [];
  const skipped = [];
  for (const [k, rows] of groups) {
    const [symbol, disc] = k.split("|");
    if (!rows.some((r) => r.trade_date < DATE)) continue;
    const d1211 = daysAfterOn(calendar, disc, DATE);
    if (d1211 === null) { skipped.push({ symbol, disc, reason: "disc_not_in_calendar" }); continue; }
    if (d1211 > LAST_DAY) continue; // 12/11 기준 추적 창 밖
    const d1214 = daysAfterOn(calendar, disc, FIX_DATE);
    const row1214 = rows.find((r) => r.trade_date === FIX_DATE) ?? null;
    const has1211 = rows.some((r) => r.trade_date === DATE);
    // 12/11 행이 이미 있고 12/14 도 맞으면 할 일이 없다. 12/11 만 들어가고 12/14 수정이 실패한 뒤 다시 돌려도 12/14 는 고친다
    if (has1211 && (!row1214 || row1214.days_after === d1214)) continue;
    const item = items.find((i) => i.symbol === symbol && i.date === disc);
    if (!item) { skipped.push({ symbol, disc, reason: "no_item" }); continue; }
    const row1215 = rows.find((r) => r.trade_date === CHECK_DATE) ?? null;
    targets.push({ symbol, disc, item, rows, has1211, d1211, d1214, row1214, row1215 });
  }
  return { targets, skipped };
}

/** trajectory-update 의 upsert 행 + recalculateIndicatorsForDiscovery 가 그 행에 쓸 지표 */
export function buildRow(t, candle) {
  const close = Number(candle.stck_clpr || 0);
  const entryClose = Number(t.item.entry_close || 0);
  const base = {
    symbol: t.symbol,
    name: t.item.name,
    discovery_date: t.disc,
    trade_date: DATE,
    days_after: t.d1211,
    open: Number(candle.stck_oprc || 0),
    high: Number(candle.stck_hgpr || 0),
    low: Number(candle.stck_lwpr || 0),
    close,
    volume: Number(candle.acml_vol || 0),
    return_from_entry: entryClose > 0 ? Number((((close - entryClose) / entryClose) * 100).toFixed(2)) : 0,
  };
  const series = [...t.rows.filter((r) => r.trade_date < DATE), base];
  if (series.filter((r) => Number(r.close) > 0).length < MIN_ROWS_FOR_RECALC) return base; // 재계산도 이때는 건너뛴다
  const ind = computeIndicatorSeries(
    series.map((r) => ({
      tradeDate: r.trade_date,
      close: Number(r.close || 0),
      volume: Number(r.volume || 0),
      high: r.high != null ? Number(r.high) : undefined,
      low: r.low != null ? Number(r.low) : undefined,
    }))
  ).at(-1);
  return {
    ...base,
    rsi14: ind.rsi14, macd: ind.macd, macd_signal: ind.macdSignal, macd_hist: ind.macdHist,
    bb_upper: ind.bbUpper, bb_mid: ind.bbMid, bb_lower: ind.bbLower, bb_pct_b: ind.bbPctB,
    ma5: ind.ma5, ma20: ind.ma20, ma60: ind.ma60, vol_ratio_5: ind.volRatio5, vol_ratio_20: ind.volRatio20,
    stoch_slow_k: ind.stochSlowK, stoch_slow_d: ind.stochSlowD, williams_r: ind.williamsR, is_halted: ind.isHalted,
  };
}

/**
 * kisDaily(symbol) → 12/11 일봉(KIS output2 한 행) 또는 null. 던지면 그 종목만 건너뛴다.
 * writeBackup(file, json) 은 --apply 때 쓰기 전에 부른다. 실패하면 아무것도 쓰지 않고 던진다.
 */
export async function run({ db, kisDaily, apply = false, now = new Date(), outDir = OUT_DIR, backupDir = BACKUP_DIR, writeBackup = writeFile, log = console.log }) {
  const inputs = await loadInputs(db);
  const { targets, skipped } = planGroups(inputs);

  const candles = new Map();
  for (const symbol of [...new Set(targets.filter((t) => !t.has1211).map((t) => t.symbol))]) {
    try {
      candles.set(symbol, await kisDaily(symbol));
    } catch (e) {
      candles.set(symbol, { error: e?.code || e?.message || String(e) });
    }
  }
  const newRows = [];
  const fixes = [];
  const check1215 = [];
  for (const t of targets) {
    const c = candles.get(t.symbol);
    if (!t.has1211) {
      if (!c) skipped.push({ symbol: t.symbol, disc: t.disc, reason: "no_candle" });
      else if (c.error) skipped.push({ symbol: t.symbol, disc: t.disc, reason: `kis_failed ${c.error}` });
      else newRows.push(buildRow(t, c));
    }
    // 12/14 days_after 는 달력으로 정해지므로 12/11 봉 유무와 상관없이 고친다
    if (t.row1214 && t.d1214 !== null && t.row1214.days_after !== t.d1214) {
      fixes.push({ symbol: t.symbol, disc: t.disc, from: t.row1214.days_after, to: t.d1214, outOfWindow: t.d1214 > LAST_DAY });
    }
    if (t.row1215 && t.d1214 !== null && t.row1215.days_after !== t.d1214 + 1) {
      check1215.push({ symbol: t.symbol, disc: t.disc, days_after_1215: t.row1215.days_after, expected: t.d1214 + 1 });
    }
  }

  let inserted = [];
  let updated = 0;
  let backupFile = null;
  if (apply && (newRows.length || fixes.length)) {
    backupFile = path.join(backupDir, `backup-trajectory-1214-${now.toISOString().replace(/[:.]/g, "-")}.json`);
    const backupRows = targets.filter((t) => t.row1214).map((t) => t.row1214);
    await mkdir(backupDir, { recursive: true });
    await writeBackup(backupFile, JSON.stringify(backupRows, null, 2)); // 실패하면 여기서 던져 쓰기 전에 멈춘다
    if (newRows.length) {
      // ON CONFLICT DO NOTHING — 이미 있는 12/11 행은 덮지 않고, RETURNING 은 실제 삽입된 행만 준다
      const { data, error } = await db.from("stock_trajectory").upsert(newRows, { onConflict: "symbol,discovery_date,trade_date", ignoreDuplicates: true }).select("symbol,discovery_date");
      if (error) throw new Error(`12/11 삽입 실패: ${error.message}`);
      inserted = data ?? [];
    }
    for (const f of fixes) {
      // days_after 한 열만, 백업 때 본 값일 때만 바꾼다(그 사이 다른 실행이 고쳤으면 건드리지 않음)
      const { data, error } = await db.from("stock_trajectory").update({ days_after: f.to })
        .eq("symbol", f.symbol).eq("discovery_date", f.disc).eq("trade_date", FIX_DATE).eq("days_after", f.from).select("symbol");
      if (error) throw new Error(`12/14 수정 실패 ${f.symbol} ${f.disc}: ${error.message}`);
      updated += (data ?? []).length;
    }
  }

  const reasons = {};
  for (const s of skipped) reasons[s.reason] = (reasons[s.reason] ?? 0) + 1;
  const summary = {
    mode: apply ? "apply" : "dry-run",
    at: now.toISOString(),
    targets: targets.length,
    rows1211: newRows.length,
    inserted1211: inserted.length,
    fixes1214: fixes.length,
    updated1214: updated,
    fixesOutOfWindow: fixes.filter((f) => f.outOfWindow).length,
    check1215Mismatch: check1215.length,
    skippedByReason: reasons,
    backupFile,
  };
  log(`[recover ${DATE} 궤적] ${JSON.stringify(summary)}`);
  await mkdir(outDir, { recursive: true });
  await writeFile(path.join(outDir, "targets.json"), JSON.stringify(targets.map(({ symbol, disc, d1211, d1214 }) => ({ symbol, disc, d1211, d1214 })), null, 2));
  await writeFile(path.join(outDir, `result-${summary.mode}.json`), JSON.stringify({ ...summary, rows: newRows, inserted, fixes, check1215, skipped }, null, 2));
  return { ...summary, rows: newRows, inserted, fixes, check1215, skipped };
}

/** getDomesticStockDailyAround 와 같은 요청(비수정주가)을 12/11 하루로 좁힌 것. 510ms 간격, EGW00201 이면 1.2초 뒤 1회 재시도 */
export function makeKisDaily({ env, getToken, request = fetch, now = () => new Date(), wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  let last = 0;
  const call = async (symbol) => {
    if (inSaveWindow(now())) throw Object.assign(new Error("save_window"), { code: "save_window" });
    const gap = Date.now() - last;
    if (last && gap < 510) await wait(510 - gap);
    const token = await getToken(env);
    if (!token) throw Object.assign(new Error("no_cached_token"), { code: "no_cached_token" });
    last = Date.now();
    const params = new URLSearchParams({ FID_COND_MRKT_DIV_CODE: "J", FID_INPUT_ISCD: symbol, FID_INPUT_DATE_1: DATE, FID_INPUT_DATE_2: DATE, FID_PERIOD_DIV_CODE: "D", FID_ORG_ADJ_PRC: "1" });
    const res = await request(`${KIS_BASE}/uapi/domestic-stock/v1/quotations/inquire-daily-itemchartprice?${params}`, {
      redirect: "error",
      headers: { "content-type": "application/json; charset=utf-8", authorization: `Bearer ${token}`, appkey: env.KIS_APP_KEY_PROD, appsecret: env.KIS_APP_SECRET_PROD, tr_id: "FHKST03010100" },
    });
    return res.json().catch(() => null);
  };
  return async (symbol) => {
    let body = await call(symbol);
    if (body?.msg_cd === "EGW00201") {
      await wait(1200);
      body = await call(symbol);
    }
    if (!body || body.rt_cd !== "0") throw Object.assign(new Error("kis_error"), { code: `kis_error ${body?.msg_cd ?? ""}`.trim() });
    return (body.output2 ?? []).find((c) => String(c.stck_bsop_date) === DATE) ?? null;
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  if (inSaveWindow(new Date())) {
    console.error("15:35~16:10 KST 에는 실행하지 않는다(저장 실행 시간대). 16:10 이후 다시 실행한다");
    process.exit(1);
  }
  const { loadEnvFile } = await import("../scripts/lib/load-env.mjs");
  loadEnvFile();
  const env = process.env;
  if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY || !env.KIS_APP_KEY_PROD || !env.KIS_APP_SECRET_PROD || !env.KIS_TOKEN_ENCRYPTION_KEY) {
    console.error("Supabase·KIS 환경값이 없다(.env.local)");
    process.exit(1);
  }
  const { readCachedToken } = await import("./u12-collect.mjs");
  const { createClient } = await import("@supabase/supabase-js");
  const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  try {
    const r = await run({ db, kisDaily: makeKisDaily({ env, getToken: readCachedToken }), apply: process.argv.includes("--apply"), log: () => {} });
    const { rows, inserted, fixes, check1215, skipped, ...summary } = r;
    console.log(summary);
    for (const f of fixes) console.log(`  12/14 ${f.symbol} ${f.disc} days_after ${f.from} → ${f.to}${f.outOfWindow ? " (창 밖 32)" : ""}`);
    for (const c of check1215) console.log(`  12/15 검산 불일치 ${c.symbol} ${c.disc}: ${c.days_after_1215} (기대 ${c.expected})`);
    console.log(`결과: ${OUT_DIR}`);
  } catch (e) {
    // 메시지만 쓴다 — 응답 본문·설정값은 출력하지 않는다
    console.error(`중단: ${e?.message ?? e}`);
    process.exitCode = 1;
  }
}
