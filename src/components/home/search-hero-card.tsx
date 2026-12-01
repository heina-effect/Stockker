"use client";

import { useState, useEffect, useRef, useId } from "react";
import { Search, ArrowRight, Loader2, Clock, Plus, Check } from "lucide-react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import type { StockSearchItem } from "@/types/research";
import { LocalStorageAdapter } from "@/lib/user-storage/local-adapter";
import type { RecentSearchItem } from "@/lib/user-storage/local-adapter";
import { SurfaceCard } from "@/components/common/surface-card";

export function SearchHeroCard() {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<StockSearchItem[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [recentSearches, setRecentSearches] = useState<RecentSearchItem[]>([]);
  const [watchlist, setWatchlist] = useState<string[]>([]);
  const [isFocused, setIsFocused] = useState(false);
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  const hintId = useId();
  const listId = useId();

  useEffect(() => {
    const state = LocalStorageAdapter.getAll();
    setRecentSearches(state.recentSearches);
    setWatchlist(state.watchlist);
  }, []);

  useEffect(() => () => abortRef.current?.abort(), []);

  const addWatchlist = (item: StockSearchItem) => {
    if (item.type === "sector" || item.market === "SECTOR" || item.symbol.startsWith("sec-")) return;
    LocalStorageAdapter.addToWatchlist(item.symbol);
    setWatchlist(LocalStorageAdapter.getAll().watchlist);
  };

  const handleSearch = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setQuery(val);
    // 이전 질의의 응답·결과가 새 입력에 섞이지 않도록 끊고 비운다(늦은 응답, 이전 결과로 제출 방지)
    abortRef.current?.abort();
    abortRef.current = null;
    setResults([]);

    if (val.trim().length < 1) {
      setIsSearching(false);
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setIsSearching(true);
    try {
      const res = await fetch(`/api/stocks/search?q=${encodeURIComponent(val)}`, { signal: controller.signal });
      const data = await res.json();
      if (controller.signal.aborted) return;
      if (data.ok) {
        setResults(data.results);
      }
    } catch (e) {
      if (!controller.signal.aborted) console.error(e);
    } finally {
      if (abortRef.current === controller) setIsSearching(false);
    }
  };

  const handleSelect = (item: { symbol: string, name: string, type?: string }) => {
    LocalStorageAdapter.addRecentSearch(item);
    if (item.type === "sector" || item.symbol.startsWith("sec-")) {
      router.push(`/sectors/${item.symbol}`);
    } else {
      router.push(`/stocks/${item.symbol}`);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    // results 는 현재 입력의 응답만 담는다(입력 변경 시 비움)
    if (results.length > 0) {
      handleSelect(results[0]);
    }
  };

  const closeToInput = () => {
    inputRef.current?.focus();
    setIsFocused(false);
  };

  // 포커스가 폼 밖으로 나갈 때만 닫는다. 결과 버튼으로 옮겨 가는 동안은 열어 둔다.
  const handleBlur = (e: React.FocusEvent) => {
    if (!formRef.current?.contains(e.relatedTarget as Node | null)) setIsFocused(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      setIsFocused(false);
    } else if (e.key === "ArrowDown" && results.length > 0) {
      e.preventDefault();
      optionRefs.current[0]?.focus();
    }
  };

  const handleOptionKeyDown = (e: React.KeyboardEvent, idx: number) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      optionRefs.current[idx + 1]?.focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (idx > 0) optionRefs.current[idx - 1]?.focus();
      else inputRef.current?.focus();
    } else if (e.key === "Escape") {
      e.preventDefault();
      closeToInput();
    }
  };

  const statusText =
    query.trim().length === 0 ? "" : isSearching ? "검색 중" : `검색 결과 ${results.length}건`;

  return (
    <SurfaceCard padding="lg" className="md:p-12 flex flex-col items-center justify-center text-center min-h-[320px]">
      <h1 className="text-3xl md:text-4xl font-bold tracking-tight text-slate-900 dark:text-zinc-50 mb-4">
        궁금한 종목의 AI 분석을<br className="md:hidden" /> 확인해보세요.
      </h1>
      <p id={hintId} className="text-slate-500 dark:text-zinc-400 mb-8 max-w-lg mx-auto">
        종목명이나 티커를 검색하고 최신 뉴스, 공시, 감성 점수와 더불어 내 평단가 기반 대응 가이드까지 받아보세요.
      </p>

      <form ref={formRef} onSubmit={handleSubmit} onBlur={handleBlur} className="w-full max-w-xl relative">
        <div className="relative flex items-center w-full">
          <Search aria-hidden="true" className="absolute left-4 w-5 h-5 text-slate-400" />
          <input
            ref={inputRef}
            type="text"
            aria-label="종목 또는 섹터 검색"
            aria-describedby={hintId}
            aria-controls={results.length > 0 ? listId : undefined}
            className="w-full h-14 pl-12 pr-32 rounded-2xl border-2 border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950 focus:outline-none focus:border-indigo-500 dark:focus:border-indigo-500 transition-colors text-lg"
            placeholder="삼성전자 또는 005930"
            value={query}
            onChange={handleSearch}
            onKeyDown={handleKeyDown}
            onFocus={() => setIsFocused(true)}
          />
          <div className="absolute right-2">
            <Button 
              type="submit" 
              className="rounded-xl h-10 px-4 bg-indigo-600 hover:bg-indigo-700 text-white font-medium shadow-none"
              disabled={query.trim().length === 0}
            >
              리포트 받기
              <ArrowRight className="ml-2 w-4 h-4" />
            </Button>
          </div>
        </div>

        <p role="status" className="sr-only">{isFocused ? statusText : ""}</p>

        {/* Search Results Dropdown — mousedown 기본동작을 막아 클릭 중 입력창 포커스가 빠지지 않게 한다
            (Safari 는 버튼 클릭 시 버튼에 포커스를 주지 않아 blur 로 먼저 닫힐 수 있다) */}
        {query.trim().length > 0 && isFocused && (
          <div onMouseDown={(e) => e.preventDefault()} className="absolute top-full mt-2 w-full bg-white dark:bg-zinc-900 rounded-2xl border shadow-lg overflow-hidden z-20 text-left">
            {isSearching ? (
              <div className="p-6 flex items-center justify-center text-slate-500">
                <Loader2 className="w-5 h-5 animate-spin mr-2" />
                분석 대상을 찾는 중...
              </div>
            ) : results.length > 0 ? (
              <ul id={listId} aria-label="검색 결과" className="py-2">
                {results.map((item, idx) => {
                  const isSector = item.type === "sector" || item.market === "SECTOR" || item.symbol.startsWith("sec-");
                  const inWatchlist = watchlist.includes(item.symbol);
                  return (
                    <li key={item.symbol} className="flex items-center gap-2 pr-6">
                      {/* 결과 선택과 관심 종목 추가는 형제 버튼 — 중첩하지 않는다. 화살표는 선택 버튼 사이, Tab 은 순서대로 둘 다 지난다 */}
                      <button
                        type="button"
                        ref={(el) => { optionRefs.current[idx] = el; }}
                        onClick={() => handleSelect(item)}
                        onKeyDown={(e) => handleOptionKeyDown(e, idx)}
                        className="flex-1 min-w-0 text-left pl-5 pr-2 py-3 border-l-4 border-transparent transition-colors flex items-center justify-between gap-2 hover:bg-slate-50 dark:hover:bg-zinc-800 focus-visible:outline-none focus-visible:bg-slate-100 dark:focus-visible:bg-zinc-800 focus-visible:border-indigo-500"
                      >
                        <span className="min-w-0">
                          <span className="font-semibold text-slate-900 dark:text-zinc-100 mr-2">{item.name}</span>
                          <span className="text-sm text-slate-500">{item.symbol}</span>
                        </span>
                        <span className={`text-[10px] font-bold px-2 py-0.5 rounded ${
                          item.type === "sector"
                            ? "bg-purple-50 dark:bg-purple-900/20 text-purple-600 border border-purple-100"
                            : "bg-slate-100 dark:bg-zinc-800 text-slate-500 border border-transparent"
                        }`}>
                          {item.market === "SECTOR" || item.type === "sector" ? "SECTOR" : (item.market || item.type)}
                        </span>
                      </button>
                      {!isSector && (
                        <button
                          type="button"
                          aria-label={inWatchlist ? `${item.name} 관심 종목에 있음` : `${item.name} 관심 종목 추가`}
                          title={inWatchlist ? "이미 관심 종목" : "관심 종목 추가"}
                          onClick={() => addWatchlist(item)}
                          onKeyDown={(e) => {
                            if (e.key === "Escape") {
                              e.preventDefault();
                              closeToInput();
                            }
                          }}
                          className={`inline-flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500 ${
                            inWatchlist
                              ? "border-emerald-100 bg-emerald-50 text-emerald-600 dark:border-emerald-900/40 dark:bg-emerald-900/20 dark:text-emerald-300"
                              : "border-slate-200 bg-white text-slate-400 hover:border-indigo-200 hover:text-indigo-600 dark:border-zinc-800 dark:bg-zinc-900 dark:hover:border-indigo-800"
                          }`}
                        >
                          {inWatchlist ? <Check aria-hidden="true" className="w-3.5 h-3.5" /> : <Plus aria-hidden="true" className="w-3.5 h-3.5" />}
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <div className="p-6 text-center text-slate-500">
                검색 결과가 없습니다.
              </div>
            )}
          </div>
        )}
        
        {/* Recent Searches */}
        {query.trim().length === 0 && recentSearches.length > 0 && isFocused && (
          <div onMouseDown={(e) => e.preventDefault()} className="absolute top-full mt-2 w-full bg-white dark:bg-zinc-900 rounded-2xl border shadow-lg overflow-hidden z-20 text-left p-4">
             <div className="text-xs font-semibold text-slate-400 mb-3 flex items-center gap-1">
               <Clock className="w-3 h-3" />
               최근 검색
             </div>
             <div className="flex flex-wrap gap-2">
               {recentSearches.map(item => {
                 let s = item;
                 // backward compatibility with string
                 if (typeof item === "string") {
                   s = { symbol: item, name: item };
                 }
                 return (
                   <button 
                     key={s.symbol} 
                     type="button" 
                     onClick={() => handleSelect(s)}
                     className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-xs font-medium text-slate-600 dark:text-zinc-300 transition-colors flex items-center gap-1.5"
                   >
                     <span>{s.name}</span>
                     {s.name !== s.symbol && (
                       <span className="text-[10px] opacity-40 font-mono">{s.symbol}</span>
                     )}
                   </button>
                 );
               })}
             </div>
          </div>
        )}
      </form>
    </SurfaceCard>
  );
}
