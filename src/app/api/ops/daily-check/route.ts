import { NextResponse } from "next/server";
import { buildDailyCheck } from "@/server/ops/daily-check";
import { formatKSTDateCompact } from "@/server/screening/storage";

export const dynamic = "force-dynamic";

// 일일 확인(2026-12-02, 46). 읽기만 한다 — 계산은 src/server/ops/daily-check.ts(일일 스냅샷 파일과 공유, 48).
export async function GET(request: Request) {
  const date = new URL(request.url).searchParams.get("date") ?? formatKSTDateCompact(new Date());
  const { status, body } = await buildDailyCheck(date);
  return NextResponse.json(body, { status });
}
