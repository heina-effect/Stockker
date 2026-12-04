"use client";

import { Fragment, useEffect, useState } from "react";
import { nextFibLevel, splitWatchGroups, type WatchTag } from "@/lib/screening/pullback";

// 재돌파 대기(2026-11-23, 36). 오버나이트 분류와 별개다 — 최근 30거래일 포착 종목 중 눌림 구간에 있는 종목.
// 저장된 스냅샷만 읽는다(15:41 저장 실행 뒤 이어 돈 결과, 41). 판정·권유가 아니라 관찰 목록이다.
// 49: 기본 칸을 줄이고 나머지는 줄을 눌러 펼친다. 꼬리표·손절 폭 큼이 있으면 "주의" 묶음(기본 접힘)으로 보낸다.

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
  tags: WatchTag[];
  recent?: { date: string; state: string; depth: number | null; close: number }[];
  latestEvent: { type: string; date: string } | null;
}

const CLASS_LABEL: Record<string, string> = { normal: "정석", aggressive: "공격형", exclude: "제외", excludedNotice: "분석 보류" };
const TAG_LABEL: Record<WatchTag, string> = { falling: "하락 지속", long_sideways: "장기 횡보", stale_capture: "포착 오래됨" };
const STATE_LABEL: Record<string, string> = { rally: "상승", pullback: "눌림", deep: "깊음", broken: "이탈", expired: "만료" };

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
const sub = "text-[10px] text-slate-400 dark:text-zinc-500";
// 모바일 폭에서는 종목·재돌파가·손절가 3칸만 보인다
const wideOnly = "hidden sm:table-cell";

function Detail({ it }: { it: WatchItem }) {
  const next = nextFibLevel(it);
  const rows: [string, string][] = [
    [
      "마지막 포착",
      it.lastCapture
        ? `${mmdd(it.lastCapture.date)} · ${won(it.lastCapture.price)} · ${CLASS_LABEL[it.lastCapture.classification] ?? it.lastCapture.classification}`
        : mmdd(it.lastCaptureDate),
    ],
    ["상승폭", `ATR ${it.atrMultiple.toFixed(1)}배`],
    ["깊이", it.depth == null ? "—" : `${(it.depth * 100).toFixed(1)}%`],
    ["다음 선", next ? `${next.level}% ${won(next.price)}` : "—"],
    ["반등 확인가(B)", it.triggers && !it.stopLoss?.bHidden ? `${won(it.triggers.rebound)} (${pct(it.triggers.reboundPct)})` : "—"],
  ];
  return (
    <div className="grid gap-x-6 gap-y-1 sm:grid-cols-2 py-2 px-1 text-[11px] text-slate-600 dark:text-zinc-400">
      {rows.map(([k, v]) => (
        <div key={k}>
          <span className={sub}>{k}</span> {v}
        </div>
      ))}
      <div className="sm:col-span-2">
        <span className={sub}>최근 저장일</span>{" "}
        {it.recent?.length
          ? it.recent.map((h) => `${mmdd(h.date)} ${STATE_LABEL[h.state] ?? h.state} ${h.depth == null ? "—" : `${(h.depth * 100).toFixed(0)}%`} ${won(h.close)}`).join(" · ")
          : "—"}
      </div>
    </div>
  );
}

function WatchTable({ items, label }: { items: WatchItem[]; label: string }) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (s: string) =>
    setOpen((prev) => {
      const n = new Set(prev);
      if (n.has(s)) n.delete(s);
      else n.add(s);
      return n;
    });
  return (
    <div className="overflow-x-auto -mx-1">
      <table className="w-full text-xs" aria-label={label}>
        <thead>
          <tr className="text-[10px] text-slate-400 dark:text-zinc-500 text-left">
            <th className="px-1 py-1 font-medium">종목</th>
            <th className={`px-1 py-1 font-medium text-right ${wideOnly}`}>종가</th>
            <th className="px-1 py-1 font-medium text-right">재돌파가(A)</th>
            <th className="px-1 py-1 font-medium text-right">손절가</th>
            <th className={`px-1 py-1 font-medium ${wideOnly}`}>최근 사건</th>
          </tr>
        </thead>
        <tbody>
          {items.map((it) => {
            const expanded = open.has(it.symbol);
            const detailId = `pullback-detail-${it.symbol}`;
            return (
              <Fragment key={it.symbol}>
                <tr className="border-t border-slate-100 dark:border-zinc-800/80 text-slate-700 dark:text-zinc-300">
                  <td className="px-1 py-1.5">
                    <button
                      type="button"
                      aria-expanded={expanded}
                      aria-controls={detailId}
                      onClick={() => toggle(it.symbol)}
                      className="text-left font-semibold rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                    >
                      <span aria-hidden="true" className="inline-block w-3 text-slate-400">{expanded ? "▾" : "▸"}</span>
                      {it.name ?? it.symbol}
                    </button>
                    {it.state === "deep" && <span className="ml-1 text-[10px] text-amber-600 dark:text-amber-400">깊음</span>}
                    {it.tags.map((t) => (
                      <span key={t} className="ml-1 text-[10px] text-slate-500 dark:text-zinc-400">{TAG_LABEL[t] ?? t}</span>
                    ))}
                  </td>
                  <td className={`px-1 py-1.5 text-right ${wideOnly}`}>{won(it.close)}</td>
                  <td className="px-1 py-1.5 text-right">
                    {it.triggers ? (
                      <>
                        {won(it.triggers.rebreak)} <span className={sub}>{pct(it.triggers.rebreakPct)}</span>
                      </>
                    ) : (
                      won(it.pullbackHigh)
                    )}
                  </td>
                  <td className="px-1 py-1.5 text-right">
                    {it.stopLoss ? (
                      <>
                        {won(it.stopLoss.price)} <span className={sub}>A {pct(it.stopLoss.vsA)}</span>
                        {it.stopLoss.wide && <span className="ml-1 text-[10px] text-amber-600 dark:text-amber-400">손절 폭 큼</span>}
                      </>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className={`px-1 py-1.5 ${wideOnly}`}>
                    {it.latestEvent ? `${mmdd(it.latestEvent.date)} ${EVENT_LABEL[it.latestEvent.type] ?? it.latestEvent.type}` : "—"}
                  </td>
                </tr>
                {expanded && (
                  <tr id={detailId} className="bg-slate-50/60 dark:bg-zinc-900/40">
                    <td colSpan={5}>
                      <Detail it={it} />
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function PullbackWatchSection() {
  const [data, setData] = useState<{ date: string | null; items: WatchItem[]; unavailable?: string } | null>(null);
  const [failed, setFailed] = useState(false);
  const [cautionOpen, setCautionOpen] = useState(false);

  useEffect(() => {
    fetch("/api/screening/pullback")
      .then((r) => r.json())
      .then((j) => (j?.ok ? setData(j) : setFailed(true)))
      .catch(() => setFailed(true));
  }, []);

  const groups = data && !data.unavailable ? splitWatchGroups(data.items) : null;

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
        <>
          <h3 className="text-xs font-semibold text-slate-600 dark:text-zinc-300 mb-1">대기 {groups!.ready.length}건</h3>
          {groups!.ready.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-zinc-400">지금 바로 볼 종목 없음</p>
          ) : (
            <WatchTable items={groups!.ready} label="재돌파 대기 — 대기" />
          )}
          {groups!.caution.length > 0 && (
            <div className="mt-4">
              <button
                type="button"
                aria-expanded={cautionOpen}
                aria-controls="pullback-caution"
                onClick={() => setCautionOpen((v) => !v)}
                className="text-xs font-semibold text-slate-600 dark:text-zinc-300 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              >
                <span aria-hidden="true" className="inline-block w-3 text-slate-400">{cautionOpen ? "▾" : "▸"}</span>
                주의 {groups!.caution.length}건
              </button>
              {cautionOpen && (
                <div id="pullback-caution" className="mt-1">
                  <WatchTable items={groups!.caution} label="재돌파 대기 — 주의" />
                </div>
              )}
            </div>
          )}
        </>
      )}
      <p className="mt-3 text-[10px] text-slate-500 dark:text-zinc-400 leading-relaxed">
        가격 알림용. 거래량 조건(눌림 평균의 1.5배)은 직접 확인. 종목을 누르면 마지막 포착·상승폭·깊이·다음 선·반등 확인가·최근 저장일이 펼쳐집니다
      </p>
      <p className="mt-1 text-[10px] text-slate-400 dark:text-zinc-500 leading-relaxed">
        관찰용 목록이며 투자 권유나 매수 신호가 아닙니다. 재돌파가(A)는 눌림 구간 최고가이고 % 는 기준일 종가 대비입니다. 손절가는 눌림 최저가이고 % 는 A 대비이며, A 대비 −10% 보다 멀면 손절 폭 큼으로 표시합니다. 반등 확인가(B)는 눌림 최저가 + 1 ATR20 이고, B 가 A 이상이면(눌림 폭 1 ATR 미만) — 로 둡니다. 상승폭은 상승 구간 시작 전 20봉 ATR 의 배수, 깊이는 고점 이후 최저가까지의 되돌림 비율입니다. 대기는 꼬리표와 손절 폭 큼이 없는 종목(재돌파가까지 가까운 순), 주의는 나머지입니다. 꼬리표: 하락 지속(최근 3저장일 연속 종가 하락), 장기 횡보(고점 후 10거래일 이상), 포착 오래됨(마지막 포착 20거래일 이상).
      </p>
    </section>
  );
}
