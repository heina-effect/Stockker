"use client";

import { Fragment, useEffect, useState } from "react";
import { SignedValues } from "./signed-values";
import { CalendarDays, ListRestart } from "lucide-react";
import type { PullbackWatchItem as WatchItem, PullbackWatchChange as WatchChange, PullbackBreakout as Breakout } from "@/server/screening/pullback-run";
import { nextFibLevel, splitWatchGroups, WATCH_NOTE, PULLBACK_CRITERIA, PRICE_BOX, type WatchTag } from "@/lib/screening/pullback";

// 재돌파 대기(2026-11-23, 36). 오버나이트 분류와 별개다 — 최근 30거래일 포착 종목 중 눌림 구간에 있는 종목.
// 저장된 스냅샷만 읽는다(15:41 저장 실행 뒤 이어 돈 결과, 41). 판정·권유가 아니라 관찰 목록이다.
// 49: 기본 칸을 줄이고 나머지는 줄을 눌러 펼친다. 꼬리표·손절 폭 큼이 있으면 "주의" 묶음(기본 접힘)으로 보낸다.
// 직전 저장일의 분류와 현재 주의 사유는 서로 다른 시점의 정보다.
// 55: 기준가 칸은 종가 박스(고점 +2 거래일부터 저장 종가의 최고·최저)로 바꿨다. 옛 A(눌림 최고가)는 "고점 돌파가"로 펼침에만 둔다.

const CLASS_LABEL: Record<string, string> = { normal: "정석", aggressive: "공격형", exclude: "제외", excludedNotice: "분석 보류" };
const STATE_LABEL: Record<string, string> = { rally: "상승", pullback: "눌림", deep: "깊음", broken: "이탈", expired: "만료" };

const EVENT_LABEL: Record<string, string> = {
  "level_touch_23.6": "23.6% 선 닿음",
  "level_touch_38.2": "38.2% 선 닿음",
  "level_touch_50": "50% 선 닿음",
  "level_touch_61.8": "61.8% 선 닿음",
  "level_touch_78.6": "78.6% 선 닿음",
  rebound: "반등(B)",
  rebreak: "고점 재돌파",
  box_break: "박스 상단 돌파",
  broken: "이탈",
  expired: "만료",
};

// 박스가 없을 때 두 칸과 주의 사유에 쓰는 이름(55). 형성 중만 정상적인 부족이고 나머지는 판정 보류다
const BOX_LABEL: Record<string, string> = { forming: "박스 형성 중", incomplete: "종가 누락·불일치로 보류", unavailable: "박스 조회 실패" };

const DROP_REASON: Record<string, string> = { rally: "상승 구간 복귀", broken: "이탈", expired: "만료", out_of_window: "포착 30거래일 지남" };

// 깊은 눌림은 조정의 크기다. 대기·주의 분류에는 들어가지 않으므로 주의 사유와 분리한다.
function cautionReasons(it: WatchItem): string[] {
  const byTag: Record<WatchTag, string> = {
    falling: `저장일 종가가 ${WATCH_NOTE.fallingSavedDays}회 연속 하락했습니다. 다음 종가가 이번 종가 ${won(it.close)} 이상이면 연속 하락이 멈춥니다.`,
    long_sideways: `고점을 기록한 뒤 ${it.peakDays ?? WATCH_NOTE.longSidewaysDays}거래일${it.peakDays == null ? " 이상" : ""} 지났습니다. 다음 종가가 박스 상단을 넘는지 확인하세요.`,
    stale_capture: `마지막 선별 포착 후 ${it.captureDays ?? WATCH_NOTE.staleCaptureDays}거래일${it.captureDays == null ? " 이상" : ""} 지났습니다. 최근 선별 결과에 다시 등장하는지 확인하세요.`,
  };
  const reasons = it.tags.map((tag) => byTag[tag]);
  // 57-C: 저장된 박스 돌파 사건 뒤에는 박스를 돌파 전날까지로 고정하고 대기에서 뺀다 — 맨 앞 사유로 보인다
  if (it.boxBreak && it.boxHigh != null) {
    const where =
      it.boxBreak.position === "inside" ? ` 오늘 종가가 박스 하단 ${won(it.boxLow)} 이상, 상단 이하로 박스 안에 돌아왔습니다.`
        : it.boxBreak.position === "below" ? ` 오늘 종가가 박스 하단 ${won(it.boxLow)} 아래로 내려가 박스 하단 이탈(손절) 상태입니다.`
          : "";
    reasons.unshift(
      it.boxBreak.days === 0
        ? `오늘 종가가 박스 상단 ${won(it.boxHigh)}을 넘었습니다. 박스는 오늘 전날까지로 고정되며, 다음 거래일부터 돌파 후 거래일 수를 표시합니다.`
        : `${mmdd(it.boxBreak.date)} 종가가 박스 상단 ${won(it.boxHigh)}을 넘은 뒤 ${it.boxBreak.days}거래일째입니다. 박스는 돌파 전날까지로 고정했습니다.${where}`
    );
  }
  if (it.boxBreakUnconfirmed) {
    reasons.unshift(`오늘 종가가 박스 상단 ${won(it.boxHigh)}을 넘었지만 저장된 박스 돌파 사건이 없어 돌파로 확인하지 않았습니다. 저장 실행의 box_break 저장 실패·보류 기록을 확인하세요.`);
  }
  if (it.stopLoss?.wide) {
    reasons.push(`박스 상단에서 하단까지 ${pct(it.stopLoss.vsBox)}입니다. 다음 거래일 종가가 박스 하단 ${won(it.stopLoss.price)} 아래로 내려가는지 확인하세요.`);
  }
  if (!it.stopLoss) {
    reasons.push(
      it.boxStatus === "forming"
        ? `박스 형성 중입니다. 고점 이틀 뒤부터 저장된 종가가 ${it.boxDays}거래일이고, ${PRICE_BOX.minDays}거래일이 되면 박스 상단·하단을 표시합니다.`
        : it.boxStatus === "incomplete"
          ? "박스 구간에 저장 종가가 빠졌거나 같은 날 종가가 서로 달라 박스 판정을 보류했습니다. 궤적 저장 상태를 확인하세요."
          : "박스를 계산할 자료(달력·상승 구간·종가)를 불러오지 못했습니다."
    );
  }
  return reasons;
}

// 박스 상단 칸 아래 줄(57-C). 돌파 뒤 종가 위치: 상단 초과 = 돌파 후 N일, 하단~상단 = 박스 안 복귀, 하단 미만 = 박스 하단 이탈(손절)
function boxTopNote(it: WatchItem) {
  if (it.boxBreak) {
    if (it.boxBreak.days === 0) return "오늘 박스 돌파";
    const where = { above: "", inside: " · 박스 안 복귀", below: " · 박스 하단 이탈(손절)" } as const;
    return `돌파 후 ${it.boxBreak.days}일${it.boxBreak.position ? where[it.boxBreak.position] : " · 하단 보류"}`;
  }
  if (it.boxBreakUnconfirmed) return "돌파 확인 안 됨";
  return null;
}

const mmdd = (d: string | null) => (d ? `${d.slice(4, 6)}/${d.slice(6, 8)}` : "—");
const won = (v: number | null | undefined) => (v == null ? "—" : `${Math.round(v).toLocaleString()}원`);
const pct = (v: number) => `${v >= 0 ? "+" : ""}${v.toFixed(1)}%`;
const sub = "text-xs font-normal text-slate-500 dark:text-zinc-400";
// 모바일 폭에서는 종목·박스 상단·박스 하단 3칸만 보인다
const wideOnly = "hidden sm:table-cell";

function Detail({ it }: { it: WatchItem }) {
  const next = nextFibLevel(it);
  const showPct = it.boxStatus !== "incomplete";
  const rows: [string, string][] = [
    [
      "마지막 포착",
      it.lastCapture
        ? `${mmdd(it.lastCapture.date)} · ${won(it.lastCapture.price)} · ${CLASS_LABEL[it.lastCapture.classification] ?? it.lastCapture.classification}`
        : mmdd(it.lastCaptureDate),
    ],
    ["종목 코드", it.symbol],
    ["상승 구간", it.rally ? `${mmdd(it.rally.startDate)} 저점 ${won(it.rally.startLow)} → ${mmdd(it.rally.peakDate)} 고점 ${won(it.rally.peak)}` : "—"],
    ["평소 변동폭 대비 상승폭", `ATR ${it.atrMultiple.toFixed(1)}배`],
    ["상승분을 되돌린 비율", it.depth == null ? "—" : `${(it.depth * 100).toFixed(1)}%`],
    ["다음 되돌림선", next ? `${next.level}% · ${won(next.price)}` : "—"],
    // 보류(incomplete)면 표시 종가(궤적)와 % 계산 종가(감시 저장 당시)가 다를 수 있어 % 를 빼고 가격만 둔다(57-C)
    ["고점 돌파가 · 종가 대비", it.triggers ? `${won(it.triggers.peakBreak)}${showPct ? ` (${pct(it.triggers.peakBreakPct)})` : ""}` : won(it.peakBreak)],
    ["반등 확인가(B) · 종가 대비", it.triggers && !(it.stopLoss?.bHidden ?? it.triggers.rebound >= it.triggers.peakBreak) ? `${won(it.triggers.rebound)}${showPct ? ` (${pct(it.triggers.reboundPct)})` : ""}` : "—"],
    ["반등 확인가 대비 손절 폭", it.stopLoss?.vsB == null ? "—" : pct(it.stopLoss.vsB)],
    ["최근 사건", eventLabel(it)],
  ];
  return (
    <div className="space-y-4 rounded-xl bg-slate-50 p-4 dark:bg-zinc-800/60">
      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt className={sub}>{label}</dt>
            <dd className="mt-1 font-semibold"><SignedValues>{value}</SignedValues></dd>
          </div>
        ))}
      </dl>
      <div className="border-t border-slate-200 pt-3 dark:border-zinc-700">
        <p className="mb-2 font-semibold">최근 저장 기록</p>
        <ul className="flex flex-wrap gap-2">
          {it.recent?.length ? it.recent.map((h) => (
            <li key={h.date} className="rounded-lg bg-white px-2.5 py-2 dark:bg-zinc-900">
              <span className={sub}>{mmdd(h.date)} · {STATE_LABEL[h.state] ?? h.state}</span>
              <span className="block font-semibold">종가 {won(h.close)}</span>
              <span className={sub}>되돌림 {h.depth == null ? "—" : `${(h.depth * 100).toFixed(0)}%`}</span>
            </li>
          )) : <li>저장 기록 없음</li>}
        </ul>
      </div>
    </div>
  );
}

function eventLabel(it: WatchItem) {
  return it.latestEvent ? `${mmdd(it.latestEvent.date)} ${EVENT_LABEL[it.latestEvent.type] ?? it.latestEvent.type}` : "—";
}

function WatchTable({ items, group }: { items: WatchItem[]; group: "ready" | "caution" }) {
  const label = group === "ready" ? "재돌파 대기 — 대기" : "재돌파 대기 — 주의";
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (s: string) =>
    setOpen((prev) => {
      const n = new Set(prev);
      if (n.has(s)) n.delete(s);
      else n.add(s);
      return n;
    });
  return (
    <div className="overflow-x-auto">
      <table className="w-full table-fixed text-xs tabular-nums sm:text-sm" aria-label={label}>
        <thead>
          <tr className="bg-slate-50 text-xs text-slate-500 dark:bg-zinc-800/60 dark:text-zinc-400 text-left">
            <th scope="col" className="w-[34%] px-1 py-2.5 sm:px-2 text-left font-medium sm:w-[24%]">종목</th>
            <th scope="col" className={`w-[16%] px-1 py-2.5 sm:px-2 font-medium text-right ${wideOnly}`}>종가</th>
            <th scope="col" className="w-[33%] px-1 py-2.5 sm:px-2 font-medium text-right sm:w-[18%]">박스 상단</th>
            <th scope="col" className="w-[33%] px-1 py-2.5 sm:px-2 font-medium text-right sm:w-[18%]">박스 하단</th>
            <th scope="col" className={`px-1 py-2.5 sm:px-2 text-left font-medium ${wideOnly}`}>최근 사건</th>
          </tr>
        </thead>
        <tbody>
          {items.map((it) => {
            const expanded = open.has(it.symbol);
            const detailId = `pullback-detail-${it.symbol}`;
            const reasons = group === "caution" ? cautionReasons(it) : [];
            const previous = it.prevGroup;
            const changeLabel = previous === null ? "이번에 목록에 추가" : previous && previous !== group
              ? (previous === "ready" ? "직전 대기 · 이번 주의" : "직전 주의 · 이번 대기") : null;
            return (
              <Fragment key={it.symbol}>
                <tr className="align-top leading-5 border-t border-slate-200 dark:border-zinc-700 text-slate-700 dark:text-zinc-300">
                  <td className="px-1 py-3 sm:px-2">
                    <button
                      type="button"
                      aria-expanded={expanded}
                      aria-controls={detailId}
                      onClick={() => toggle(it.symbol)}
                      className="flex min-h-6 items-baseline gap-1 break-all text-left font-bold rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                    >
                      <span aria-hidden="true" className="shrink-0 text-slate-400">{expanded ? "▾" : "▸"}</span>
                      {it.name ?? it.symbol}
                    </button>
                    <span className="block text-xs text-slate-500 dark:text-zinc-400 sm:hidden">종가 <span className="whitespace-nowrap">{won(it.close)}</span></span>
                    {changeLabel && <span className={`mt-1 block ${sub}`}>{changeLabel}</span>}
                  </td>
                  <td className={`px-1 py-3 sm:px-2 text-right ${wideOnly}`}>{won(it.close)}</td>
                  <td className="px-1 py-3 sm:px-2 text-right align-top">
                    {it.boxHigh != null && (it.stopLoss || it.boxBreak) ? (
                      <>
                        <strong className="whitespace-nowrap">{won(it.boxHigh)}</strong>
                        {boxTopNote(it) ? (
                          <span className={`block ${sub}`}>{boxTopNote(it)}</span>
                        ) : (
                          <span className={`block ${sub}`}>종가 대비 <SignedValues>{pct((it.boxHigh / it.close - 1) * 100)}</SignedValues></span>
                        )}
                      </>
                    ) : (
                      <span className={sub}>{BOX_LABEL[it.boxStatus] ?? BOX_LABEL.unavailable}</span>
                    )}
                  </td>
                  <td className="px-1 py-3 sm:px-2 text-right align-top">
                    {it.stopLoss ? (
                      <>
                        <span className="whitespace-nowrap">{won(it.stopLoss.price)}</span> <span className={`block ${sub}`}>상단 대비 <SignedValues>{pct(it.stopLoss.vsBox)}</SignedValues></span>
                      </>
                    ) : (
                      <span className={sub}>{BOX_LABEL[it.boxStatus] ?? BOX_LABEL.unavailable}</span>
                    )}
                  </td>
                  <td className={`px-1 py-3 sm:px-2 ${wideOnly}`}>
                    {eventLabel(it)}
                  </td>
                </tr>
                {(reasons.length > 0 || it.state === "deep") && (
                  <tr>
                    <td colSpan={5} className="px-2 pb-3 text-left text-xs leading-relaxed text-slate-600 dark:text-zinc-300">
                      {reasons.length > 0 && (
                        <div className="rounded-lg bg-slate-50 px-3 py-2 dark:bg-zinc-800/60">
                          <strong>주의 이유와 확인할 점</strong>
                          <ul className="mt-1 list-disc space-y-1 pl-4">
                            {reasons.map((reason) => <li key={reason}><SignedValues>{reason}</SignedValues></li>)}
                          </ul>
                        </div>
                      )}
                      {it.state === "deep" && (
                        <p className="mt-1 px-3">조정 깊이 · 고점에서 눌림 최저가까지 되돌린 폭은 직전 상승폭의 {it.depth == null ? `${PULLBACK_CRITERIA.deepFrom * 100}% 초과` : `${(it.depth * 100).toFixed(1)}%`}입니다.</p>
                      )}
                    </td>
                  </tr>
                )}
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
  const [data, setData] = useState<{
    date: string | null;
    items: WatchItem[];
    change?: WatchChange | null;
    unavailable?: string;
    boxError?: string;
    breakouts?: Breakout[];
    breakoutsError?: string;
  } | null>(
    null
  );
  const [failed, setFailed] = useState(false);
  const [cautionOpen, setCautionOpen] = useState(false);

  useEffect(() => {
    fetch("/api/screening/pullback")
      .then((r) => r.json())
      .then((j) => (j?.ok ? setData(j) : setFailed(true)))
      .catch(() => setFailed(true));
  }, []);

  const groups = data && !data.unavailable ? splitWatchGroups(data.items) : null;
  const change = data?.change ?? null;
  const movedIn = groups ? groups.caution.filter((it) => it.prevGroup === "ready").length : 0;

  return (
    <section id="pullback" aria-labelledby="pullback-title" className="mb-8 scroll-mt-24 rounded-3xl border border-transparent bg-white p-4 shadow-sm dark:bg-zinc-900 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="pullback-title" className="flex items-center gap-2 text-xl font-bold tracking-tight">
          <ListRestart aria-hidden className="size-5 text-indigo-600 dark:text-indigo-400" /> 재돌파 대기
        </h2>
        {data?.date && <span className={`inline-flex items-center gap-1.5 ${sub}`}><CalendarDays aria-hidden className="size-4" />{mmdd(data.date)} 종가 기준</span>}
      </div>
      <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-zinc-300">
        최근 30거래일에 포착된 종목 중, 한 차례 상승한 뒤 가격이 되밀린 종목을 모았습니다.
        대기 종목은 다음 거래일 종가가 표의 박스 상단(고점 이틀 뒤부터 기록된 종가의 최고값)을 넘는지 관찰합니다.
        저장된 박스 돌파 사건이 있는 종목은 박스를 돌파 전날까지로 고정하고 주의로 옮깁니다.
      </p>
      <div className="mt-5">
        {failed ? (
          <p className="text-xs text-slate-500 dark:text-zinc-400">눌림 감시를 읽지 못했습니다</p>
        ) : !data ? (
          <p className="text-xs text-slate-500 dark:text-zinc-400">불러오는 중…</p>
        ) : data.unavailable ? (
          <p className="text-xs text-slate-500 dark:text-zinc-400">저장된 재돌파 대기 목록을 불러올 수 없습니다</p>
        ) : data.items.length === 0 ? (
          <p className="text-xs text-slate-500 dark:text-zinc-400">{data.date ? "이 기준일에는 눌림 구간에 있는 종목이 없습니다." : "아직 저장된 관찰 기록이 없습니다."}</p>
        ) : (
          <>
            {data.boxError && (
              <p role="status" className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                박스를 계산할 자료를 불러오지 못해 모든 종목을 주의로 표시했습니다. 직전 저장일 대비 변화도 이번에는 비교하지 않습니다.
              </p>
            )}
            <h3 className="text-base font-bold">대기 {groups!.ready.length}건</h3>
            <p className={`mb-3 mt-1 ${sub}`}>박스가 만들어졌고 주의 조건이 없는 종목입니다. 종가에서 박스 상단까지 가까운 순서입니다.</p>
            {groups!.ready.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-zinc-400">대기 그룹에 해당하는 종목이 없습니다.</p>
            ) : (
              <WatchTable items={groups!.ready} group="ready" />
            )}
            {groups!.caution.length > 0 && (
              <div className="mt-4 border-t border-slate-200 pt-3 dark:border-zinc-800">
                <button
                  type="button"
                  aria-expanded={cautionOpen}
                  aria-controls="pullback-caution"
                  onClick={() => setCautionOpen((v) => !v)}
                  className="py-2 text-sm font-bold text-amber-800 dark:text-amber-300 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                >
                  <span aria-hidden="true" className="inline-block w-3 text-slate-400">{cautionOpen ? "▾" : "▸"}</span>
                  주의 {groups!.caution.length}건
                </button>
                <p className={sub}>펼치면 종목별 주의 이유와 다음에 확인할 가격이나 선별 기록을 볼 수 있습니다.</p>
                {movedIn > 0 && (
                  <p className="mt-1 text-sm">현재 주의 {groups!.caution.length}종목 중 {movedIn}종목은 {change ? `${mmdd(change.prevDate)} 저장 당시` : "직전 저장 당시"} 대기였고, 이번에 주의 조건에 해당했습니다.</p>
                )}
                {cautionOpen && (
                  <div id="pullback-caution" className="mt-1">
                    <WatchTable items={groups!.caution} group="caution" />
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>
      {data && !data.unavailable && (data.breakouts?.length || data.breakoutsError) ? (
        // 고점을 갱신한 종목은 상승 상태라 위 목록에서 빠진다 — 그날 돌파 사건은 여기서 본다(55)
        <section className="mt-5 border-t border-slate-200 pt-4 dark:border-zinc-800" aria-labelledby="watch-breakouts">
          <h3 id="watch-breakouts" className="text-sm font-bold">{mmdd(data.date)} 실행에서 기록한 돌파</h3>
          {data.breakoutsError ? (
            <p className={`mt-1 ${sub}`}>돌파 사건을 불러오지 못했습니다</p>
          ) : (
            <ul className="mt-2 grid gap-x-5 sm:grid-cols-2">
              {data.breakouts!.map((b) => (
                <li key={`${b.symbol}-${b.rallyId}-${b.type}`} className="flex flex-wrap items-baseline justify-between gap-x-2 border-b border-slate-100 py-2 text-sm dark:border-zinc-800">
                  <span className="font-medium">{b.name ?? b.symbol}</span>
                  <span className={sub}>
                    {mmdd(b.date)} {EVENT_LABEL[b.type]} · 종가 {won(b.close)} · 기준 {won(b.price)}
                    {b.state ? ` · 지금 ${STATE_LABEL[b.state] ?? b.state}` : ""}
                    {b.recovered ? " · 재처리" : ""}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}
      {groups && change && (
        <section className="mt-5 border-t border-slate-200 pt-4 dark:border-zinc-800" aria-labelledby="watch-change">
          <h3 id="watch-change" className="text-sm font-bold">{mmdd(change.prevDate)} 저장분 이후 변화</h3>
          <dl className="mt-2 grid grid-cols-2 gap-2 rounded-xl bg-slate-50 p-3 dark:bg-zinc-800/60 sm:grid-cols-4">
            {[
              ["대기 종목", `${change.prevReady} → ${groups.ready.length}`],
              ["주의 종목", `${change.prevCaution} → ${groups.caution.length}`],
              ["새로 들어옴", change.newCount],
              ["목록에서 빠짐", change.dropped.length],
            ].map(([label, value]) => (
              <div key={label}><dt className={sub}>{label}</dt><dd className="mt-0.5 text-sm font-bold tabular-nums">{value}종목</dd></div>
            ))}
          </dl>
          {change.dropped.length > 0 && (
            <details className="mt-2">
              <summary className="cursor-pointer py-1 text-sm font-semibold">빠진 종목과 이유 보기</summary>
              <ul className="mt-1 grid gap-x-5 sm:grid-cols-2">
                {change.dropped.map((item) => (
                  <li key={item.symbol} className="flex flex-wrap items-baseline justify-between gap-x-2 border-b border-slate-100 py-2 text-sm dark:border-zinc-800">
                    <span className="font-medium">{item.name ?? item.symbol}</span>
                    <span className={sub}>{DROP_REASON[item.reason] ?? item.reason} · 직전 {item.prevGroup === "ready" ? "대기" : "주의"}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>
      )}
      <details className="mt-5 border-t border-slate-200 pt-3 dark:border-zinc-800">
        <summary className="cursor-pointer py-1 text-sm font-semibold text-indigo-700 dark:text-indigo-300">가격과 주의 표시 읽는 법</summary>
        <dl className="mt-3 grid gap-4 text-sm leading-relaxed text-slate-600 dark:text-zinc-300 sm:grid-cols-2">
          <div><dt className="font-bold">박스 상단과 하단</dt><dd>고점 이틀 뒤 거래일부터 기준일 전날까지 저장된 종가의 최고값과 최저값입니다. 기준일 종가는 박스에 넣지 않고 상단과 비교만 합니다. 저장 실행이 이 상승 구간의 박스 돌파 사건을 기록한 날부터는 상단을 그 사건 기준가로, 하단을 돌파 전날까지의 최저 종가로 고정하고, 대기에서 빼 주의 맨 앞에 오늘 박스 돌파 또는 돌파 후 거래일 수로 표시합니다. 그 뒤 종가가 하단 이상·상단 이하면 박스 안 복귀, 하단 아래면 박스 하단 이탈(손절)로 표시하며 사건은 추가하지 않습니다. 종가가 상단을 넘었는데 저장된 사건이 없으면 돌파 확인 안 됨으로 주의에 둡니다. 고점을 갱신하면 새 상승 구간에서 처음부터 다시 계산합니다. 감시 저장 뒤 궤적 종가가 바뀌어 저장 당시 종가와 다르면 박스 판정을 보류하고 펼침의 종가 대비 %도 숨깁니다. 박스는 종가로 근사한 추정값이며 장중 고가·저가는 반영하지 않습니다. 종가가 {PRICE_BOX.minDays}거래일 미만이면 박스 형성 중으로 표시하고 주의로 분류합니다. 하단은 손절 폭을 비교하는 참고 가격이며, 상단보다 {Math.abs(WATCH_NOTE.wideStopPct)}% 넘게 낮으면 주의 사유로 표시합니다. 펼치면 고점 다음날부터의 장중 최고가인 고점 돌파가도 볼 수 있습니다.</dd></div>
          <div><dt className="font-bold">반등 확인가(B)</dt><dd>눌림 최저가에 20봉 평균 변동폭(ATR) 하나를 더한 가격입니다. 종가가 이 가격 이상이고 거래량이 눌림 평균의 {PULLBACK_CRITERIA.reboundVolumeMultiple}배 이상일 때 반등으로 기록합니다. B가 고점 돌파가 이상이면 별도로 표시하지 않습니다.</dd></div>
          <div><dt className="font-bold">상승폭과 되돌림</dt><dd>상승폭은 상승 시작 전 20봉의 평균 변동폭과 비교합니다. 되돌림은 상승분 중 고점에서 눌림 최저가까지 반납한 비율입니다. 종목명을 펼치면 가격과 저장일별 기록을 볼 수 있습니다.</dd></div>
          <div><dt className="font-bold">주의 조건과 목록 변화</dt><dd>최근 저장일 종가가 {WATCH_NOTE.fallingSavedDays}번 연속 하락하거나, 고점 이후 {WATCH_NOTE.longSidewaysDays}거래일 또는 포착 이후 {WATCH_NOTE.staleCaptureDays}거래일 이상 지나면 표시합니다. 주의 목록은 직전 저장일에 대기였던 종목부터 보여줍니다.</dd></div>
        </dl>
        <p className={`mt-3 ${sub}`}>이 목록은 가격 변화를 관찰하는 용도입니다. 실제 반등을 확인할 때는 거래량도 함께 확인하세요.</p>
      </details>
    </section>
  );
}
