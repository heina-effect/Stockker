// @vitest-environment node
import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { run } from "./recover-20261211-pullback.mjs";

// supabase-js 체인 중 스크립트가 쓰는 것만 흉내 내는 메모리 DB. 조회 필터를 기록해 12/12 이후 조회가 없는지도 본다
function fakeDb(tables) {
  const queries = [];
  const writes = [];
  const from = (table) => {
    const filters = [];
    let orderBy = null;
    let limitN = null;
    let rangeAB = null;
    let upsertRows = null;
    const q = {
      select: () => q,
      eq: (c, v) => (filters.push(["eq", c, v]), q),
      in: (c, v) => (filters.push(["in", c, v]), q),
      gte: (c, v) => (filters.push(["gte", c, v]), q),
      lte: (c, v) => (filters.push(["lte", c, v]), q),
      order: (c, o) => ((orderBy ??= [c, o.ascending]), q),
      limit: (n) => ((limitN = n), q),
      range: (a, b) => ((rangeAB = [a, b]), q),
      upsert: (rows) => ((upsertRows = rows), q),
      then: (res, rej) => {
        queries.push({ table, filters });
        if (upsertRows) {
          writes.push({ table, rows: upsertRows });
          const t = tables[table];
          const added = upsertRows.filter((r) => !t.some((x) => x.symbol === r.symbol && x.rally_id === r.rally_id && x.type === r.type));
          t.push(...added);
          return Promise.resolve({ data: added, error: null }).then(res, rej);
        }
        let rows = tables[table].filter((r) =>
          filters.every(([op, c, v]) => (op === "eq" ? r[c] === v : op === "in" ? v.includes(r[c]) : op === "gte" ? r[c] >= v : r[c] <= v))
        );
        if (orderBy) rows = [...rows].sort((x, y) => (orderBy[1] ? 1 : -1) * String(x[orderBy[0]]).localeCompare(String(y[orderBy[0]])));
        if (limitN != null) rows = rows.slice(0, limitN);
        if (rangeAB) rows = rows.slice(rangeAB[0], rangeAB[1] + 1);
        return Promise.resolve({ data: rows, error: null }).then(res, rej);
      },
    };
    return q;
  };
  return { from, queries, writes };
}

const CAL = ["20261201", "20261202", "20261203", "20261204", "20261207", "20261208", "20261209", "20261210", "20261211", "20261214"];
// 고점 12/02 → 박스 12/04~12/10(5일, 상단 1000). 12/11 종가가 1000 을 넘으면 첫 돌파
const traj = (symbol, closes) =>
  Object.entries(closes).map(([d, c]) => ({ symbol, trade_date: d, close: c, low: c - 10, discovery_date: "20261201" }));
const boxDays = { 20261204: 990, 20261207: 1000, 20261208: 980, 20261209: 995, 20261210: 985 };

function tables() {
  const syms = ["000001", "000002", "000003", "000004"];
  return {
    trading_calendar: CAL.map((trade_date) => ({ trade_date })),
    overnight_screening_items: syms.map((symbol) => ({ symbol, date: "20261202" })),
    pullback_watch: syms.map((symbol) => ({ symbol, date: "20261210", rally_id: "20261125-20261202", state: "pullback", pullback_low: 950 })),
    pullback_rallies: syms.map((symbol) => ({ symbol, rally_id: "20261125-20261202", peak_date: "20261202", start_low: 800, peak: 1100, atr20: 30 })),
    stock_trajectory: [
      ...traj("000001", { ...boxDays, 20261211: 1020, 20261214: 900 }), // 12/11 돌파
      ...traj("000002", { ...boxDays, 20261211: 1030 }), // 12/11 돌파지만 이미 사건 있음
      ...traj("000003", { ...boxDays, 20261214: 1200 }), // 12/11 종가 누락 — 12/14 종가가 있어도 쓰지 않는다
      ...traj("000004", { ...boxDays, 20261211: 999, 20261214: 1500 }), // 12/11 은 돌파 아님, 12/14 돌파는 다루지 않는다
    ],
    pullback_events: [{ symbol: "000002", rally_id: "20261125-20261202", type: "box_break", date: "20261211" }],
  };
}

async function dirs() {
  const base = await mkdtemp(path.join(os.tmpdir(), "recover-1211-"));
  return { ledgerFile: path.join(base, "ledger.jsonl"), outDir: path.join(base, "out") };
}
const now = new Date("2026-12-14T07:20:00Z"); // 16:20 KST

describe("recover-20261211-pullback (60-1)", () => {
  it("dry-run: 후보만 계산하고 DB·장부에 쓰지 않는다", async () => {
    const db = fakeDb(tables());
    const d = await dirs();
    const r = await run({ db, now, ...d, log: () => {} });
    expect(r.rows.map((x) => x.symbol)).toEqual(["000001"]);
    expect(r.rows[0]).toMatchObject({ type: "box_break", date: "20261211", close: 1020, price: 1000, atr20: 30, rally_id: "20261125-20261202" });
    expect(r.rows[0].depth).toBeCloseTo((1100 - 950) / 300); // 12/11 저가 1010 보다 12/10 눌림 최저 950 이 낮다
    expect(db.writes).toEqual([]);
    await expect(readFile(d.ledgerFile, "utf8")).rejects.toThrow();
  });

  it("12/11 종가 누락 종목은 건너뛰고, 이미 있는 사건은 중복으로 건너뛴다", async () => {
    const r = await run({ db: fakeDb(tables()), now, ...(await dirs()), log: () => {} });
    expect(r.missingClose).toEqual(["000003"]);
    expect(r.skipped).toContainEqual({ symbol: "000002", reason: "duplicate" });
  });

  it("12/12 이후 자료를 조회하지도 쓰지도 않는다", async () => {
    const db = fakeDb(tables());
    const r = await run({ db, now, ...(await dirs()), log: () => {} });
    for (const q of db.queries) {
      if (["trading_calendar", "stock_trajectory", "overnight_screening_items"].includes(q.table)) {
        expect(q.filters).toContainEqual(["lte", q.table === "trading_calendar" ? "trade_date" : q.table === "stock_trajectory" ? "trade_date" : "date", "20261211"]);
      }
      if (q.table === "pullback_watch") expect(q.filters).toContainEqual(["eq", "date", "20261210"]);
    }
    expect(r.rows.some((x) => x.symbol === "000004")).toBe(false); // 12/14 돌파는 후보가 아니다
  });

  it("--apply: 한 번만 넣고 장부에 manual_recover 를 남긴다. 두 번 실행해도 결과가 같다", async () => {
    const t = tables();
    const d = await dirs();
    const first = await run({ db: fakeDb(t), apply: true, now, ...d, log: () => {} });
    expect(first.inserted.map((x) => x.symbol)).toEqual(["000001"]);
    const second = await run({ db: fakeDb(t), apply: true, now, ...d, log: () => {} });
    expect(second.inserted).toEqual([]);
    expect(t.pullback_events.filter((e) => e.symbol === "000001")).toHaveLength(1);
    const ledger = (await readFile(d.ledgerFile, "utf8")).trim().split("\n").map((l) => JSON.parse(l));
    expect(ledger).toEqual([{ kind: "manual_recover", runDate: "20261214", date: "20261211", symbol: "000001", rallyId: "20261125-20261202" }]);
  });
});
