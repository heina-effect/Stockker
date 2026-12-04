import "server-only";

import { getSupabaseAdmin } from "@/lib/supabase/client";
import { OBSERVATION_35A_START, OBSERVATION_35A_TARGET } from "@/server/screening/screening-tags";

// 일일 확인(2026-12-02, 46). 저장 실행 결과를 DB 에서 읽기만 한다 — KIS·DART 를 부르지 않고, 쓰지 않고, 캐시도 건드리지 않는다.
// 결과는 GET /api/ops/daily-check 와 .work/daily/YYYYMMDD.json(48)으로 나간다 — .env 없이 파일만 읽어 확인하려는 것이라 키·토큰·공시 원문은 싣지 않고 건수만 준다.

type ItemRow = {
  symbol: string;
  name: string;
  classification: string;
  recapture_gap: string | null;
  disclosure_status: string | null; // disclosures->>status. 태그가 없으면 null
};

const count = (xs: (string | null)[]) =>
  xs.reduce<Record<string, number>>((acc, x) => ((acc[x ?? "null"] = (acc[x ?? "null"] ?? 0) + 1), acc), {});

export function validDate(d: string): boolean {
  if (!/^\d{8}$/.test(d)) return false;
  const dt = new Date(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T00:00:00Z`);
  return !Number.isNaN(dt.getTime()) && dt.toISOString().slice(0, 10).replace(/-/g, "") === d;
}

/** 저장 실행 결과를 날짜별로 센다. route(GET /api/ops/daily-check)와 일일 스냅샷 파일이 같은 결과를 쓴다. */
export async function buildDailyCheck(date: string): Promise<{ status: number; body: Record<string, unknown> }> {
  if (!validDate(date)) return { status: 400, body: { ok: false, error: "date 는 YYYYMMDD" } };

  const db = getSupabaseAdmin();
  if (!db) return { status: 503, body: { ok: false, error: "Database not connected" } };

  const [record, items, observation, watch, events, trajectory] = await Promise.all([
    db.from("overnight_screening_records").select("created_at,reduce_weight,kosdaq_value").eq("date", date).maybeSingle(),
    db
      .from("overnight_screening_items")
      .select("symbol,name,classification,recapture_gap,disclosure_status:disclosures->>status")
      .eq("date", date),
    db
      .from("overnight_screening_items")
      .select("classification")
      .gte("date", OBSERVATION_35A_START)
      .lte("date", date)
      .in("classification", ["normal", "aggressive"]),
    db.from("pullback_watch").select("*", { count: "exact", head: true }).eq("date", date),
    db.from("pullback_events").select("type").eq("date", date),
    db.from("stock_trajectory").select("*", { count: "exact", head: true }).eq("trade_date", date),
  ]);

  const failed = Object.entries({ record, items, observation, watch, events, trajectory }).find(([, r]) => r.error);
  if (failed) return { status: 500, body: { ok: false, error: `${failed[0]} 조회 실패` } };

  const rows = (items.data ?? []) as unknown as ItemRow[];
  const byClass: Record<string, { rows: number; disclosuresFilled: number; disclosuresNull: number; gapFilled: number; gapNull: number }> = {};
  for (const r of rows) {
    const c = (byClass[r.classification] ??= { rows: 0, disclosuresFilled: 0, disclosuresNull: 0, gapFilled: 0, gapNull: 0 });
    c.rows++;
    if (r.disclosure_status === null) c.disclosuresNull++;
    else c.disclosuresFilled++;
    if (r.recapture_gap === null) c.gapNull++;
    else c.gapFilled++;
  }
  const obs = (observation.data ?? []) as { classification: string }[];
  const normal = obs.filter((r) => r.classification === "normal").length;
  const rec = record.data as { created_at: string; reduce_weight: boolean; kosdaq_value: number } | null;

  return {
    status: 200,
    body: {
    ok: true,
    date,
    record: rec ? { saved: true, savedAt: rec.created_at, reduceWeight: rec.reduce_weight, kosdaqValue: Number(rec.kosdaq_value) } : { saved: false },
    items: {
      total: rows.length,
      byClassification: byClass,
      disclosureStatus: count(rows.map((r) => r.disclosure_status)),
      recaptureGap: count(rows.map((r) => r.recapture_gap)),
      picks: rows
        .filter((r) => r.classification === "normal" || r.classification === "aggressive")
        .map((r) => ({ symbol: r.symbol, name: r.name, classification: r.classification, recaptureGap: r.recapture_gap, disclosureStatus: r.disclosure_status })),
    },
    observation35A: { start: OBSERVATION_35A_START, n: obs.length, target: OBSERVATION_35A_TARGET, normal, aggressive: obs.length - normal },
    pullback: { watchRows: watch.count ?? 0, events: count(((events.data ?? []) as { type: string }[]).map((e) => e.type)) },
    trajectoryRows: trajectory.count ?? 0,
    },
  };
}
