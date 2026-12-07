import Link from "next/link";
import { ArrowRight, ChartNoAxesCombined, ListFilter } from "lucide-react";

export function OvernightHeader({ tracking = false, summary }: {
  tracking?: boolean;
  summary?: { total: number; stopLoss: number } | null;
}) {
  const Icon = tracking ? ChartNoAxesCombined : ListFilter;
  return (
    <header className="mb-6 flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-6 dark:border-zinc-800">
      <div className="flex items-start gap-3">
        <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-indigo-600 text-white">
          <Icon aria-hidden className="size-5" />
        </span>
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight sm:text-3xl">
            {tracking ? "포착 종목 추적" : "오버나이트 관심목록"}
          </h1>
          <p className="mt-1 text-sm leading-relaxed text-slate-600 dark:text-zinc-300">
            {tracking ? "포착 당시 종가와 이후 종가를 비교해 종목별 흐름을 살펴봅니다." : "거래가 활발했던 종목을 추세와 거래량으로 나눠 살펴봅니다."}
          </p>
        </div>
      </div>
      <Link href={tracking ? "/overnight" : "/overnight/tracking"} className="inline-flex flex-wrap items-center gap-2 rounded-xl bg-white px-4 py-2.5 text-sm font-bold text-indigo-700 shadow-sm hover:underline dark:bg-zinc-900 dark:text-indigo-300">
        {tracking ? "관심목록으로" : "포착 종목 추적"}
        {!tracking && summary && <span className="text-xs font-medium text-slate-500 dark:text-zinc-400">추적 중 {summary.total} · 약세 전환 {summary.stopLoss}</span>}
        <ArrowRight aria-hidden className="size-4" />
      </Link>
    </header>
  );
}
