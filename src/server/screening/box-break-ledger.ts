import "server-only";

import { appendFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";

// box_break 재처리 근거 장부(55 재리뷰). 재처리는 "그날 실제로 실패했거나 보류했다"는 기록이 있을 때만 한다 —
// DB 에 사건이 없다는 사실만으로는 그날 판정이 실패였는지(복구 대상) 아예 돌파가 아니었는지 알 수 없어서다.
// pullback_events 는 append-only 라 실패 기록을 둘 수 없고, 새 테이블은 마이그레이션이 필요해 로컬 파일에 둔다.
// shortcut: 파일이 지워지면 그 전 실패는 재처리하지 않는다(안전한 방향) — 여러 서버에서 돌리게 되면 DB 테이블로 옮긴다.
export const BOX_BREAK_LEDGER_FILE = path.join(process.cwd(), ".work", "pullback", "box-break-ledger.jsonl");

export type BoxBreakEventRow = {
  symbol: string;
  rally_id: string;
  type: "box_break";
  date: string;
  close: number;
  depth: number | null;
  atr20: number;
  price: number | null;
};

/**
 * write_failed: 그날 넣으려던 box_break 행이 거절됨(022 미적용 등). row 를 그대로 다시 넣는다 — 상승 구간이 갱신·종료돼도 된다.
 * held: 그날 그 구간 판정을 종가 누락·불일치로 보류함. 이 날짜 이하의 돌파는 그날 알 수 없었으므로 재처리 대상이다.
 * skipped: 그날 종가·기존 사건 조회 실패로 판정 전체를 건너뜀. 그날 날짜의 돌파만 재처리 대상이다.
 */
export type LedgerEntry =
  | { kind: "write_failed"; runDate: string; row: BoxBreakEventRow }
  | { kind: "held"; runDate: string; symbol: string; rallyId: string }
  | { kind: "skipped"; runDate: string };

export async function readLedger(file = BOX_BREAK_LEDGER_FILE): Promise<{ entries: LedgerEntry[]; error: string | null }> {
  try {
    const text = await readFile(file, "utf8");
    const entries: LedgerEntry[] = [];
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        entries.push(JSON.parse(line));
      } catch {
        // 깨진 줄은 근거로 쓰지 않는다
      }
    }
    return { entries, error: null };
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === "ENOENT") return { entries: [], error: null };
    return { entries: [], error: (e as Error)?.message || String(e) };
  }
}

export async function appendLedger(entries: LedgerEntry[], file = BOX_BREAK_LEDGER_FILE): Promise<string | null> {
  if (!entries.length) return null;
  try {
    await mkdir(path.dirname(file), { recursive: true });
    await appendFile(file, entries.map((e) => JSON.stringify(e)).join("\n") + "\n", "utf8");
    return null;
  } catch (e) {
    return (e as Error)?.message || String(e);
  }
}
