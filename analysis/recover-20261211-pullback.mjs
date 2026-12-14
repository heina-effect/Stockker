// 60-1 — 2026-12-11 저장 실행 누락분 box_break 1회 복구. 사용자가 12/14 16:10 이후 직접 실행한다:
//   node analysis/recover-20261211-pullback.mjs           (기본 dry-run: 계산만, 쓰기 없음)
//   node analysis/recover-20261211-pullback.mjs --apply   (pullback_events 에 넣고 장부에 manual_recover 를 남김)
//
// 판정은 저장 실행과 같은 순수 함수(src/lib/screening/pullback.ts 의 closesByDate·firstBoxBreak·depthOf)를 그대로 쓴다.
// 저장 실행(evaluateBoxBreak)과 다른 점 하나: 상승 구간을 KIS 일봉으로 다시 걷지 않고, 12/10 저장 실행이 남긴
// pullback_watch(12/10 스냅샷)·pullback_rallies 를 쓴다. 둘 다 "12/10 까지 봉으로 걸은 결과"라 look-ahead 가 없고 KIS 를 부르지 않는다.
// 박스 범위(고점 +2 거래일 ~ 12/11, 30거래일 달력)·종가 소스(stock_trajectory)는 저장 실행과 같다.
// depth 는 12/10 스냅샷의 눌림 최저가와 12/11 궤적 저가 중 낮은 값으로 낸다(저장 실행의 boxBreakEvent 와 같은 정의).
//
// 다루는 것은 "기준일 20261211 에 첫 박스 돌파였던 구간"뿐이다. 더 이른 돌파·보류·다른 사건 타입은 건드리지 않는다.
// 모든 조회는 trade_date/date ≤ 20261211 로 묶고, 계산에서도 한 번 더 거른다(12/12 이후 자료 미사용).
// 두 번 실행해도 결과가 같다 — 이미 있는 (symbol, rally_id, box_break) 는 건너뛰고, 장부는 실제 삽입된 행만 적는다.
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { closesByDate, depthOf, firstBoxBreak } from "../src/lib/screening/pullback.ts";

export const DATE = "20261211";
const WINDOW = 30; // PULLBACK_UNIVERSE_TRADING_DAYS 와 같다
const CHUNK = 200;
export const LEDGER_FILE = path.join(process.cwd(), ".work", "pullback", "box-break-ledger.jsonl");
export const OUT_DIR = path.join(process.cwd(), ".work", "analysis", "recover-20261211");

async function allPages(build) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build().range(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < 1000) return out;
  }
}

async function inChunks(symbols, fetch) {
  const out = [];
  for (let i = 0; i < symbols.length; i += CHUNK) out.push(...(await fetch(symbols.slice(i, i + CHUNK))));
  return out;
}

export async function loadInputs(db) {
  const { data: cal, error } = await db.from("trading_calendar").select("trade_date").lte("trade_date", DATE).order("trade_date", { ascending: false }).limit(WINDOW);
  if (error) throw new Error(error.message);
  const calendar = (cal ?? []).map((c) => c.trade_date).reverse();
  if (calendar.at(-1) !== DATE || calendar.length < 2) throw new Error(`trading_calendar 에 ${DATE} 또는 전 거래일이 없다`);
  const from = calendar[0];
  const prev = calendar.at(-2);
  const items = await allPages(() => db.from("overnight_screening_items").select("symbol,date").gte("date", from).lte("date", DATE).order("date", { ascending: true }).order("symbol", { ascending: true }));
  const symbols = [...new Set(items.map((i) => i.symbol))].sort();
  const watch = await inChunks(symbols, (c) => allPages(() => db.from("pullback_watch").select("symbol,date,rally_id,state,pullback_low").eq("date", prev).in("symbol", c).order("symbol", { ascending: true })));
  const rallies = await inChunks(symbols, (c) => allPages(() => db.from("pullback_rallies").select("symbol,rally_id,peak_date,start_low,peak,atr20").in("symbol", c).order("symbol", { ascending: true }).order("rally_id", { ascending: true })));
  const trajectory = await inChunks(symbols, (c) => allPages(() => db.from("stock_trajectory").select("symbol,trade_date,close,low").in("symbol", c).gte("trade_date", from).lte("trade_date", DATE).order("symbol", { ascending: true }).order("trade_date", { ascending: true }).order("discovery_date", { ascending: true })));
  const existing = await inChunks(symbols, (c) => allPages(() => db.from("pullback_events").select("symbol,rally_id").eq("type", "box_break").in("symbol", c).order("symbol", { ascending: true }).order("rally_id", { ascending: true })));
  return { calendar, prev, symbols, watch, rallies, trajectory, existing };
}

export function planRecovery({ calendar, prev, symbols, watch, rallies, trajectory, existing }) {
  const cal = calendar.filter((d) => d <= DATE);
  const existingKeys = new Set(existing.map((e) => `${e.symbol}|${e.rally_id}`));
  const missingClose = [];
  const skipped = [];
  const rows = [];
  for (const symbol of symbols) {
    const traj = trajectory.filter((t) => t.symbol === symbol && t.trade_date <= DATE);
    const { closes } = closesByDate(traj);
    const today = closes.find((c) => c.date === DATE);
    if (!today) {
      missingClose.push(symbol); // 없음·발굴일별 종가 불일치 모두 여기 — 이 종목만 건너뛴다
      continue;
    }
    const w = watch.find((x) => x.symbol === symbol && x.date === prev);
    if (!w) { skipped.push({ symbol, reason: "no_prev_snapshot" }); continue; }
    if (w.state === "broken" || w.state === "expired") { skipped.push({ symbol, reason: "not_watching" }); continue; }
    const r = rallies.find((x) => x.symbol === symbol && x.rally_id === w.rally_id);
    if (!r) { skipped.push({ symbol, reason: "no_rally" }); continue; }
    const res = firstBoxBreak(closes, cal, r.peak_date, DATE);
    if (res.status !== "break") {
      if (res.status !== "none") skipped.push({ symbol, reason: res.status, ...(res.missingDate ? { missingDate: res.missingDate } : {}) });
      continue;
    }
    if (res.date !== DATE) { skipped.push({ symbol, reason: "earlier_break", date: res.date }); continue; }
    if (existingKeys.has(`${symbol}|${r.rally_id}`)) { skipped.push({ symbol, reason: "duplicate" }); continue; }
    const lows = new Set(traj.filter((t) => t.trade_date === DATE && Number(t.low) > 0).map((t) => Number(t.low)));
    if (lows.size !== 1) { skipped.push({ symbol, reason: "low_conflict" }); continue; }
    const low = Math.min(w.pullback_low == null ? Infinity : Number(w.pullback_low), [...lows][0]);
    const rally = { peak: Number(r.peak), startLow: Number(r.start_low) };
    rows.push({ symbol, rally_id: r.rally_id, type: "box_break", date: DATE, close: res.close, depth: depthOf(rally, low), atr20: Number(r.atr20), price: res.boxHigh });
  }
  return { rows, missingClose, skipped };
}

function kstCompact(now) {
  return new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 10).replace(/-/g, "");
}

export async function run({ db, apply = false, now = new Date(), ledgerFile = LEDGER_FILE, outDir = OUT_DIR, log = console.log }) {
  const inputs = await loadInputs(db);
  const plan = planRecovery(inputs);
  log(`[recover ${DATE}] 대상 ${inputs.symbols.length} / ${DATE} 종가 누락 ${plan.missingClose.length} / 복구 후보 ${plan.rows.length} / 건너뜀 ${plan.skipped.length}`);
  let inserted = [];
  if (apply && plan.rows.length) {
    const runAt = now.toISOString();
    // ON CONFLICT DO NOTHING — append-only 트리거에 걸리지 않고, RETURNING 은 실제 삽입된 행만 준다
    const { data, error } = await db
      .from("pullback_events")
      .upsert(plan.rows.map((r) => ({ ...r, run_at: runAt })), { onConflict: "symbol,rally_id,type", ignoreDuplicates: true })
      .select("symbol,rally_id,type,date");
    if (error) throw new Error(`pullback_events 쓰기 실패: ${error.message}`);
    inserted = data ?? [];
    if (inserted.length) {
      const runDate = kstCompact(now);
      await mkdir(path.dirname(ledgerFile), { recursive: true });
      await appendFile(ledgerFile, inserted.map((x) => JSON.stringify({ kind: "manual_recover", runDate, date: DATE, symbol: x.symbol, rallyId: x.rally_id })).join("\n") + "\n", "utf8");
    }
    log(`[recover ${DATE}] 삽입 ${inserted.length} (중복으로 건너뜀 ${plan.rows.length - inserted.length})`);
  }
  await mkdir(outDir, { recursive: true });
  await writeFile(path.join(outDir, "targets.json"), JSON.stringify({ date: DATE, calendar: inputs.calendar, prevSnapshot: inputs.prev, symbols: inputs.symbols, ...plan }, null, 2));
  await writeFile(path.join(outDir, `result-${apply ? "apply" : "dry-run"}.json`), JSON.stringify({ mode: apply ? "apply" : "dry-run", at: now.toISOString(), candidates: plan.rows, inserted }, null, 2));
  return { ...plan, inserted };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const hm = new Date(Date.now() + 9 * 3600_000).toISOString().slice(11, 16);
  if (hm >= "15:35" && hm < "16:10") {
    console.error("15:35~16:10 KST 에는 실행하지 않는다(저장 실행 시간대). 16:10 이후 다시 실행한다");
    process.exit(1);
  }
  const { loadEnvFile } = await import("../scripts/lib/load-env.mjs");
  loadEnvFile();
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    console.error("NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY 가 없다");
    process.exit(1);
  }
  const { createClient } = await import("@supabase/supabase-js");
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  const r = await run({ db, apply: process.argv.includes("--apply") });
  for (const x of r.rows) console.log(`  후보 ${x.symbol} ${x.rally_id} 종가 ${x.close} > 박스 상단 ${x.price}`);
  if (r.missingClose.length) console.log(`  ${DATE} 종가 누락: ${r.missingClose.join(", ")}`);
  console.log(`결과: ${OUT_DIR}`);
}
