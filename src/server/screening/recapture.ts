import "server-only";

import { getSupabaseAdmin } from "@/lib/supabase/client";
import { describeRecapture, type PrevCapture, type RecaptureInfo } from "@/lib/screening/recapture";

/**
 * 종목별 재포착 정보(2026-11-23, 35). 표시 전용이라 조회가 실패하면 빈 맵을 돌려준다 — 화면·저장을 막지 않는다.
 * date 는 이번 포착일(YYYYMMDD). 그보다 앞선 items 행만 본다.
 */
export async function getRecaptureInfo(symbols: string[], date: string): Promise<Record<string, RecaptureInfo>> {
  const out: Record<string, RecaptureInfo> = {};
  if (symbols.length === 0) return out;
  try {
    const supabase = getSupabaseAdmin();
    if (!supabase) return out;
    const { data: rows, error } = await supabase
      .from("overnight_screening_items")
      .select("symbol,date,classification")
      .in("symbol", symbols)
      .lt("date", date)
      .order("date", { ascending: false });
    if (error) throw error;

    const prev = new Map<string, PrevCapture>();
    for (const r of (rows || []) as { symbol: string; date: string; classification: string }[]) {
      if (!prev.has(r.symbol)) prev.set(r.symbol, { date: r.date, classification: r.classification });
    }

    let calendar: string[] = [];
    const prevDates = [...prev.values()].map((p) => p.date).sort();
    if (prevDates.length > 0) {
      const { data: cal, error: calErr } = await supabase
        .from("trading_calendar")
        .select("trade_date")
        .gte("trade_date", prevDates[0])
        .lte("trade_date", date)
        .order("trade_date", { ascending: true });
      if (calErr) throw calErr;
      calendar = ((cal || []) as { trade_date: string }[]).map((c) => c.trade_date);
    }

    for (const s of symbols) out[s] = describeRecapture(prev.get(s) ?? null, date, calendar);
    return out;
  } catch (e) {
    console.error("[Recapture] 조회 실패 — 표시 생략:", (e as Error)?.message || e);
    return {};
  }
}
