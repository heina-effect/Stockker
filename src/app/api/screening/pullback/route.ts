import { NextResponse } from "next/server";
import { getPullbackWatchList } from "@/server/screening/pullback-run";

export const dynamic = "force-dynamic";

// 화면 열람 경로(36). 저장된 눌림 감시 스냅샷만 읽는다 — KIS 를 부르지 않는다.
export async function GET() {
  try {
    const list = await getPullbackWatchList();
    return NextResponse.json({ ok: true, ...list });
  } catch (e) {
    console.error("[Pullback API] Read failed:", (e as Error)?.message || e);
    return NextResponse.json({ ok: false, error: "pullback_read_failed" }, { status: 503 });
  }
}
