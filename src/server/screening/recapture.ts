import "server-only";

import { getSupabaseAdmin } from "@/lib/supabase/client";
import {
  describeCaptureHistory,
  describeRecapture,
  type PastCaptureRow,
  type RecaptureInfo,
} from "@/lib/screening/recapture";
import { findCorporateActionsInRange, priceAdjustmentFactor } from "@/server/screening/corporate-actions";

/**
 * 종목별 재포착 정보(2026-11-23, 35)와 첫 포착 이후 맥락(2026-11-25, 41). 표시 전용이라 조회가 실패하면 빈 맵을 돌려준다 — 화면·저장을 막지 않는다.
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
      .select("symbol,date,classification,entry_close,reasons")
      .in("symbol", symbols)
      .lt("date", date)
      .order("date", { ascending: false });
    if (error) throw error;

    const past = new Map<string, PastCaptureRow[]>(); // 종목별 최신순
    for (const r of (rows || []) as { symbol: string; date: string; classification: string; entry_close: number | null; reasons: string[] | null }[]) {
      const list = past.get(r.symbol) ?? [];
      list.push({
        date: r.date,
        classification: r.classification,
        entryClose: r.entry_close == null ? null : Number(r.entry_close),
        reasons: r.reasons,
      });
      past.set(r.symbol, list);
    }

    let calendar: string[] = [];
    const prevDates = [...past.values()].map((l) => l[0].date).sort();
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

    for (const s of symbols) {
      const list = past.get(s) ?? [];
      const info = describeRecapture(list[0] ?? null, date, calendar);
      out[s] =
        info.kind === "recapture"
          ? { ...info, history: describeCaptureHistory([...list], (firstDate) => adjustFactor(s, firstDate, date)) }
          : info;
    }
    return out;
  } catch (e) {
    console.error("[Recapture] 조회 실패 — 표시 생략:", (e as Error)?.message || e);
    return {};
  }
}

/** 첫 포착일 가격을 이번 날짜 가격 기준으로 옮기는 배율. 비율을 모르는 자본변동이 끼면 null(수익률을 만들지 않는다). */
function adjustFactor(symbol: string, firstDate: string, date: string): number | null {
  if (findCorporateActionsInRange(symbol, firstDate, date).some((a) => a.adjustment === null)) return null;
  return priceAdjustmentFactor(symbol, firstDate) / priceAdjustmentFactor(symbol, date);
}
