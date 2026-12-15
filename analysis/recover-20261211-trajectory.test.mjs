// @vitest-environment node
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { computeIndicatorSeries } from "@/server/screening/indicators";
import { makeKisDaily, run } from "./recover-20261211-trajectory.mjs";

// supabase-js 체인 중 스크립트가 쓰는 것만 흉내 내는 메모리 DB
function fakeDb(tables) {
  const writes = [];
  const from = (table) => {
    const filters = [];
    let orderBy = null, limitN = null, rangeAB = null, upsertRows = null, patch = null;
    const match = (r) => filters.every(([op, c, v]) => (op === "eq" ? r[c] === v : op === "gte" ? r[c] >= v : r[c] <= v));
    const q = {
      select: () => q,
      eq: (c, v) => (filters.push(["eq", c, v]), q),
      gte: (c, v) => (filters.push(["gte", c, v]), q),
      lte: (c, v) => (filters.push(["lte", c, v]), q),
      order: (c, o) => ((orderBy ??= [c, o.ascending]), q),
      limit: (n) => ((limitN = n), q),
      range: (a, b) => ((rangeAB = [a, b]), q),
      upsert: (rows) => ((upsertRows = rows), q),
      update: (p) => ((patch = p), q),
      then: (res, rej) => {
        const t = tables[table];
        let data;
        if (upsertRows) {
          writes.push({ table, op: "upsert", rows: upsertRows });
          data = upsertRows.filter((r) => !t.some((x) => x.symbol === r.symbol && x.discovery_date === r.discovery_date && x.trade_date === r.trade_date));
          t.push(...data.map((r) => ({ ...r })));
        } else if (patch) {
          writes.push({ table, op: "update", patch, filters });
          data = t.filter(match);
          for (const r of data) Object.assign(r, patch);
        } else {
          data = t.filter(match).map((r) => ({ ...r }));
          if (orderBy) data.sort((x, y) => (orderBy[1] ? 1 : -1) * String(x[orderBy[0]]).localeCompare(String(y[orderBy[0]])));
          if (limitN != null) data = data.slice(0, limitN);
          if (rangeAB) data = data.slice(rangeAB[0], rangeAB[1] + 1);
        }
        return Promise.resolve({ data, error: null }).then(res, rej);
      },
    };
    return q;
  };
  return { from, writes };
}

// 2026-10-01 ~ 12-15 평일(휴장 없음)
const CAL = [];
for (let t = Date.UTC(2026, 9, 1); t <= Date.UTC(2026, 11, 15); t += 86400000) {
  const d = new Date(t);
  if (d.getUTCDay() % 6) CAL.push(d.toISOString().slice(0, 10).replaceAll("-", ""));
}
const idx = (d) => CAL.indexOf(d);

// 12/11 이 빠진 채 저장된 그룹: 12/14 는 1 작게, 12/15 는 12/11 있는 달력으로 계산돼 맞다
function group(symbol, disc, { has1211 = false } = {}) {
  const rows = [];
  for (const d of CAL.filter((x) => x >= disc && x <= "20261215")) {
    if (d === "20261211" && !has1211) continue;
    const right = idx(d) - idx(disc);
    const c = 1000 + (idx(d) % 7) * 10;
    rows.push({
      symbol, name: `종목${symbol}`, discovery_date: disc, trade_date: d,
      days_after: d === "20261214" && !has1211 ? right - 1 : right,
      open: c, high: c + 20, low: c - 20, close: c, volume: 1000 + idx(d), return_from_entry: 0, rsi14: 50, is_pre_discovery: false,
    });
  }
  return rows;
}

function tables() {
  return {
    trading_calendar: CAL.map((trade_date) => ({ trade_date })),
    stock_trajectory: [
      ...group("000001", "20261103"), // 12/11 → days_after 28, 지표 계산 가능
      ...group("000002", "20261201"), // KIS 봉 없음 — 12/14 만 고친다
      ...group("000003", "20261201", { has1211: true }), // 이미 정상
      ...group("000004", "20261001"), // 12/11 기준 창 밖
    ],
    overnight_screening_items: [
      { symbol: "000001", name: "가", date: "20261103", entry_close: 1000 },
      { symbol: "000002", name: "나", date: "20261201", entry_close: 1000 },
      { symbol: "000003", name: "다", date: "20261201", entry_close: 1000 },
      { symbol: "000004", name: "라", date: "20261001", entry_close: 1000 },
    ],
  };
}
const candle = { stck_bsop_date: "20261211", stck_oprc: "1100", stck_hgpr: "1150", stck_lwpr: "1090", stck_clpr: "1120", acml_vol: "5000" };
const kisDaily = async (s) => (s === "000001" ? candle : null);
const now = new Date("2026-12-15T09:30:00Z"); // 18:30 KST
const dirs = async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), "recover-traj-"));
  return { outDir: path.join(base, "out"), backupDir: path.join(base, "backup") };
};
const opts = async (db, extra = {}) => ({ db, kisDaily, now, log: () => {}, ...(await dirs()), ...extra });

describe("recover-20261211-trajectory (61-1)", () => {
  it("dry-run: 계산만 하고 DB·백업에 쓰지 않는다", async () => {
    const db = fakeDb(tables());
    let backups = 0;
    const r = await run(await opts(db, { writeBackup: async () => backups++ }));
    expect(r.targets).toBe(2);
    expect(r.rows.map((x) => x.symbol)).toEqual(["000001"]);
    expect(r.fixes.map((f) => [f.symbol, f.from, f.to])).toEqual([["000001", 28, 29], ["000002", 8, 9]]);
    expect(r.skippedByReason).toEqual({ no_candle: 1 });
    expect(r.check1215Mismatch).toBe(0);
    expect(db.writes).toEqual([]);
    expect(backups).toBe(0);
  });

  it("12/11 행: trajectory-update 와 같은 필드, 지표는 12/11 이하 시계열 재계산 값", async () => {
    const t = tables();
    const r = await run(await opts(fakeDb(t)));
    const row = r.rows[0];
    expect(row).toMatchObject({ symbol: "000001", name: "가", discovery_date: "20261103", trade_date: "20261211", days_after: 28, open: 1100, high: 1150, low: 1090, close: 1120, volume: 5000, return_from_entry: 12 });
    const series = [...t.stock_trajectory.filter((x) => x.symbol === "000001" && x.trade_date < "20261211"), row]
      .map((x) => ({ tradeDate: x.trade_date, close: x.close, volume: x.volume, high: x.high, low: x.low }));
    const ind = computeIndicatorSeries(series).at(-1);
    expect(row.rsi14).toBe(ind.rsi14);
    expect(row.ma20).toBe(ind.ma20);
    expect(row.is_halted).toBe(ind.isHalted);
  });

  it("--apply: 12/14 는 days_after 만 바뀌고 12/15 이후·다른 그룹은 그대로. 두 번 돌려도 중복 없음", async () => {
    const t = tables();
    const before = structuredClone(t.stock_trajectory);
    const first = await run(await opts(fakeDb(t), { apply: true }));
    expect([first.inserted1211, first.updated1214]).toEqual([1, 2]);
    const second = await run(await opts(fakeDb(t), { apply: true }));
    expect([second.targets, second.inserted1211, second.updated1214]).toEqual([1, 0, 0]); // 000002 는 봉이 없어 다시 대상이 되지만 쓸 것이 없다

    expect(t.stock_trajectory.filter((x) => x.symbol === "000001" && x.trade_date === "20261211")).toHaveLength(1);
    for (const b of before) {
      const a = t.stock_trajectory.find((x) => x.symbol === b.symbol && x.discovery_date === b.discovery_date && x.trade_date === b.trade_date);
      if (b.trade_date === "20261214" && ["000001", "000002"].includes(b.symbol)) expect(a).toEqual({ ...b, days_after: b.days_after + 1 });
      else expect(a).toEqual(b); // 12/15 이후·이미 정상인 그룹·창 밖 그룹 불변
    }
  });

  it("백업 쓰기가 실패하면 DB 에 아무것도 쓰지 않는다", async () => {
    const db = fakeDb(tables());
    const r = run(await opts(db, { apply: true, writeBackup: async () => { throw new Error("disk full"); } }));
    await expect(r).rejects.toThrow("disk full");
    expect(db.writes).toEqual([]);
  });

  it("KIS: getDomesticStockDailyAround 와 같은 요청(비수정주가)을 12/11 하루로, 15:35~16:10 에는 부르지 않는다", async () => {
    const urls = [];
    const request = async (url) => (urls.push(url), { json: async () => ({ rt_cd: "0", output2: [candle] }) });
    const env = { KIS_APP_KEY_PROD: "k", KIS_APP_SECRET_PROD: "s" };
    const ok = makeKisDaily({ env, getToken: async () => "t", request, now: () => now });
    expect(await ok("000001")).toEqual(candle);
    const q = new URL(urls[0]).searchParams;
    expect(Object.fromEntries(q)).toEqual({ FID_COND_MRKT_DIV_CODE: "J", FID_INPUT_ISCD: "000001", FID_INPUT_DATE_1: "20261211", FID_INPUT_DATE_2: "20261211", FID_PERIOD_DIV_CODE: "D", FID_ORG_ADJ_PRC: "1" });
    const blocked = makeKisDaily({ env, getToken: async () => "t", request, now: () => new Date("2026-12-15T06:40:00Z") }); // 15:40 KST
    await expect(blocked("000001")).rejects.toThrow("save_window");
    const noToken = makeKisDaily({ env, getToken: async () => null, request, now: () => now });
    await expect(noToken("000001")).rejects.toThrow("no_cached_token");
    expect(urls).toHaveLength(1);
  });
});
