import "server-only";

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { buildDailyCheck } from "@/server/ops/daily-check";
import { getPullbackWatchList } from "@/server/screening/pullback-run";

// 일일 스냅샷 파일(2026-12-04, 48). 15:41 저장 실행 끝(태그·관찰 다음)에 .work/daily/YYYYMMDD.json 을 쓴다.
// 에이전트가 localhost·.env 없이 파일만 읽어 그날 결과를 확인하려는 것이다. .work/ 는 gitignore 대상.
// 같은 형식을 scripts/daily-snapshot.mjs 가 지난날용으로 만든다 — 형식을 바꾸면 두 곳을 같이 고친다.

export const DAILY_DIR = path.join(process.cwd(), ".work", "daily");

export async function buildDailySnapshot(date: string, source: "save_run" | "script" = "save_run", pullbackRun?: string) {
  const [check, pullback] = await Promise.all([buildDailyCheck(date), getPullbackWatchList()]);
  return {
    date,
    generatedAt: new Date().toISOString(),
    source,
    dailyCheck: check.body,
    // 저장 실행이 이어 돈 눌림 감시 결과 한 줄(55) — "partial: box_break_error" 같은 부분 실패를 파일에서도 보이게. 스크립트 경로에는 없다
    ...(pullbackRun !== undefined ? { pullbackRun } : {}),
    pullback: {
      // 눌림 목록은 최신 저장일 기준만 읽힌다. 저장 실행 직후라면 그날이다
      basis: pullback.date === date ? "same_day" : "latest",
      ...pullback,
    },
  };
}

/** 쓰기 실패는 저장 결과에 영향이 없다 — 로그 한 줄을 남기고 끝낸다. */
export async function writeDailySnapshot(date: string, pullbackRun?: string): Promise<string> {
  try {
    const snap = await buildDailySnapshot(date, "save_run", pullbackRun);
    await mkdir(DAILY_DIR, { recursive: true });
    const file = path.join(DAILY_DIR, `${date}.json`);
    await writeFile(file, JSON.stringify(snap, null, 2) + "\n", "utf8");
    return `ok ${path.relative(process.cwd(), file)} (pullback ${snap.pullback.basis}, ${snap.pullback.items.length}종목)`;
  } catch (e) {
    return `failed: ${(e as Error)?.message || e}`;
  }
}
