#!/usr/bin/env node
// 지난날 일일 스냅샷 만들기(2026-12-04, 48). 사용자가 터미널에서 dev 서버를 띄운 채 실행한다:
//   npm run daily-snapshot 20261201
// GET /api/ops/daily-check?date=… 와 GET /api/screening/pullback 만 부른다(둘 다 DB 읽기 전용).
// 형식은 src/server/ops/daily-snapshot.ts 와 같다. 눌림 목록은 최신 저장일만 주므로 지난날은 basis "latest".
// 이미 있는 파일(15:41 저장 실행이 쓴 것 포함)은 덮어쓰지 않는다.
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const BASE = process.env.DAILY_SNAPSHOT_BASE ?? "http://localhost:3000";
const date = process.argv[2] ?? "";
if (!/^\d{8}$/.test(date)) {
  console.error("사용법: npm run daily-snapshot YYYYMMDD");
  process.exit(2);
}

const file = path.join(".work", "daily", `${date}.json`);
if (existsSync(file)) {
  console.log(`${file} 이 이미 있어 건너뜀`);
  process.exit(0);
}

async function get(p) {
  const res = await fetch(`${BASE}${p}`, { signal: AbortSignal.timeout(60_000) });
  const body = await res.json();
  if (!res.ok || body?.ok === false) throw new Error(`${p} → ${res.status} ${body?.error ?? ""}`);
  return body;
}

try {
  const dailyCheck = await get(`/api/ops/daily-check?date=${date}`);
  const pullback = await get("/api/screening/pullback");
  delete pullback.ok;
  const snap = {
    date,
    generatedAt: new Date().toISOString(),
    source: "script",
    dailyCheck,
    pullback: { basis: pullback.date === date ? "same_day" : "latest", ...pullback },
  };
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(snap, null, 2) + "\n", "utf8");
  console.log(`${file} 저장 (pullback ${snap.pullback.basis} ${pullback.date ?? "없음"}, ${pullback.items?.length ?? 0}종목)`);
} catch (e) {
  console.error(`실패: ${e.message} — dev 서버(npm run dev)가 떠 있는지 확인`);
  process.exit(1);
}
