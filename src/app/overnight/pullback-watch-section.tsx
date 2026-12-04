"use client";

import { useEffect, useState } from "react";
import { nextFibLevel } from "@/lib/screening/pullback";

// 재돌파 대기(2026-11-23, 36). 오버나이트 분류와 별개다 — 최근 30거래일 포착 종목 중 눌림 구간에 있는 종목.
// 저장된 스냅샷만 읽는다(15:41 저장 실행 뒤 이어 돈 결과, 41). 판정·권유가 아니라 관찰 목록이다.

interface WatchItem {
  symbol: string;
  name: string | null;
  lastCaptureDate: string | null;
  lastCapture: { date: string; price: number | null; classification: string } | null;
  state: "pullback" | "deep";
  depth: number | null;
  atrMultiple: number;
  fibPrices: Record<string, number>;
  pullbackHigh: number | null;
  close: number;
  triggers: { rebound: number; reboundPct: number; rebreak: number; rebreakPct: number } | null;
  stopLoss: { price: number; vsA: number; vsB: number | null; wide: boolean; bHidden: boolean } | null;
  tags: string[];
  latestEvent: { type: string; date: string } | null;
}

const CLASS_LABEL: Record<string, string> = { normal: "정석", aggressive: "공격형", exclude: "제외", excludedNotice: "분석 보류" };
// 서버가 사실 기준으로 붙인 꼬리표(48). 정상 대기는 꼬리표가 없다
const TAG_LABEL: Record<string, string> = {
  long_sideways: "장기 횡보",
  falling: "하락 지속",
  stale_capture: "포착 오래됨",
  above_a: "이미 A 위",
};

const EVENT_LABEL: Record<string, string> = {
  "level_touch_23.6": "23.6% 선 닿음",
  "level_touch_38.2": "38.2% 선 닿음",
  "level_touch_50": "50% 선 닿음",
  "level_touch_61.8": "61.8% 선 닿음",
  "level_touch_78.6": "78.6% 선 닿음",
  rebound: "반등(B)",
  rebreak: "재돌파(A)",
  broken: "이탈",
  expired: "만료",
};

const mmdd = (d: string | null) => (d ? `${d.slice(4, 6)}/${d.slice(6, 8)}` : "—");
const won = (v: number | null | undefined) => (v == null ? "—" : `${Math.round(v).toLocaleString()}원`);
const pct = (v: number) => `${v >= 0 ? "+" : ""}${v.toFixed(1)}%`;

export function PullbackWatchSection() {
  const [data, setData] = useState<{ date: string | null; items: WatchItem[]; unavailable?: string } | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    fetch("/api/screening/pullback")
      .then((r) => r.json())
      .then((j) => (j?.ok ? setData(j) : setFailed(true)))
      .catch(() => setFailed(true));
  }, []);

  return (
    <section className="mb-8 border border-slate-200 dark:border-zinc-800 rounded-2xl p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3">
        <h2 className="text-sm font-bold text-slate-700 dark:text-zinc-200">재돌파 대기</h2>
        <span className="text-[10px] text-slate-400 dark:text-zinc-500">
          {data?.date ? `${mmdd(data.date)} 종가 기준 · ` : ""}최근 30거래일 포착 종목 중 눌림 구간 · 오버나이트 분류와 별개
        </span>
      </div>
      {failed ? (
        <p className="text-xs text-slate-500 dark:text-zinc-400">눌림 감시를 읽지 못했습니다</p>
      ) : !data ? (
        <p className="text-xs text-slate-500 dark:text-zinc-400">불러오는 중…</p>
      ) : data.unavailable ? (
        <p className="text-xs text-slate-500 dark:text-zinc-400">눌림 감시 저장소가 아직 없습니다</p>
      ) : data.items.length === 0 ? (
        <p className="text-xs text-slate-500 dark:text-zinc-400">눌림 구간에 있는 종목이 없습니다</p>
      ) : (
        <div className="overflow-x-auto -mx-1">
          <table className="w-full text-xs min-w-[900px]">
            <thead>
              <tr className="text-[10px] text-slate-400 dark:text-zinc-500 text-left">
                <th className="px-1 py-1 font-medium">종목</th>
                <th className="px-1 py-1 font-medium">마지막 포착</th>
                <th className="px-1 py-1 font-medium text-right">상승폭</th>
                <th className="px-1 py-1 font-medium text-right">깊이</th>
                <th className="px-1 py-1 font-medium text-right">다음 선</th>
                <th className="px-1 py-1 font-medium text-right">반등 확인가(B)</th>
                <th className="px-1 py-1 font-medium text-right">재돌파가(A)</th>
                <th className="px-1 py-1 font-medium text-right">손절가</th>
                <th className="px-1 py-1 font-medium">최근 사건</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((it) => {
                const next = nextFibLevel(it);
                return (
                  <tr key={it.symbol} className="border-t border-slate-100 dark:border-zinc-800/80 text-slate-700 dark:text-zinc-300">
                    <td className="px-1 py-1.5">
                      <span className="font-semibold">{it.name ?? it.symbol}</span>
                      {it.state === "deep" && <span className="ml-1 text-[10px] text-amber-600 dark:text-amber-400">깊음</span>}
                      {(it.tags ?? []).map((t) => (
                        <span key={t} className="ml-1 text-[10px] text-slate-500 dark:text-zinc-400">{TAG_LABEL[t] ?? t}</span>
                      ))}
                    </td>
                    <td className="px-1 py-1.5">
                      {it.lastCapture
                        ? `${mmdd(it.lastCapture.date)} · ${won(it.lastCapture.price)} · ${CLASS_LABEL[it.lastCapture.classification] ?? it.lastCapture.classification}`
                        : mmdd(it.lastCaptureDate)}
                    </td>
                    <td className="px-1 py-1.5 text-right">ATR {it.atrMultiple.toFixed(1)}배</td>
                    <td className="px-1 py-1.5 text-right">{it.depth == null ? "—" : `${(it.depth * 100).toFixed(1)}%`}</td>
                    <td className="px-1 py-1.5 text-right">{next ? `${next.level}% ${won(next.price)}` : "—"}</td>
                    <td className="px-1 py-1.5 text-right">
                      {it.triggers && !it.stopLoss?.bHidden ? (
                        <>
                          {won(it.triggers.rebound)} <span className="text-[10px] text-slate-400 dark:text-zinc-500">{pct(it.triggers.reboundPct)}</span>
                        </>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="px-1 py-1.5 text-right">
                      {it.triggers ? (
                        <>
                          {won(it.triggers.rebreak)} <span className="text-[10px] text-slate-400 dark:text-zinc-500">{pct(it.triggers.rebreakPct)}</span>
                        </>
                      ) : (
                        won(it.pullbackHigh)
                      )}
                    </td>
                    <td className="px-1 py-1.5 text-right">
                      {it.stopLoss ? (
                        <>
                          {won(it.stopLoss.price)}{" "}
                          <span className="text-[10px] text-slate-400 dark:text-zinc-500">
                            A {pct(it.stopLoss.vsA)}
                            {it.stopLoss.vsB != null && ` · B ${pct(it.stopLoss.vsB)}`}
                          </span>
                          {it.stopLoss.wide && <span className="ml-1 text-[10px] text-amber-600 dark:text-amber-400">손절 폭 큼</span>}
                        </>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="px-1 py-1.5">{it.latestEvent ? `${mmdd(it.latestEvent.date)} ${EVENT_LABEL[it.latestEvent.type] ?? it.latestEvent.type}` : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-3 text-[10px] text-slate-500 dark:text-zinc-400 leading-relaxed">
        가격 알림용. 거래량 조건(눌림 평균의 1.5배)은 직접 확인
      </p>
      <p className="mt-1 text-[10px] text-slate-400 dark:text-zinc-500 leading-relaxed">
        관찰용 목록이며 투자 권유나 매수 신호가 아닙니다. 상승폭은 상승 구간 시작 전 20봉 ATR 의 배수, 깊이는 고점 이후 최저가까지의 되돌림 비율입니다. 반등 확인가(B)는 눌림 최저가 + 1 ATR20, 재돌파가(A)는 눌림 구간 최고가이며, % 는 기준일 종가 대비입니다. B 가 A 이상이면(눌림 폭 1 ATR 미만) B 는 — 로 둡니다. 손절가는 눌림 최저가이고 % 는 A·B 대비, A 대비 −10% 보다 멀면 손절 폭 큼으로 표시합니다. 꼬리표: 장기 횡보(고점 후 10거래일 이상), 하락 지속(최근 3저장일 연속 종가 하락), 포착 오래됨(마지막 포착 20거래일 이상), 이미 A 위(종가가 A 위인데 재돌파 사건 없음).
      </p>
    </section>
  );
}
