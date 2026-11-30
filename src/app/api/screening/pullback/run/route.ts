import { NextRequest, NextResponse } from "next/server";
import { kisConfig } from "@/server/kis/config";
import { PullbackRunRefused, runPullbackWatch } from "@/server/screening/pullback-run";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * 눌림 감시 수동 실행(36). 그날 궤적 행이 있고 저장 실행이 진행 중이 아닐 때만 돈다(41, 아니면 409).
 * 평소에는 15:41 저장 실행이 끝난 뒤 이어 돈다(overnight 라우트).
 *   curl -X POST -H "Authorization: Bearer $CRON_SECRET" "http://localhost:3000/api/screening/pullback/run"
 *   ?dryRun=1 이면 계산만 하고 쓰지 않는다.
 * 응답에는 종목별 계산(rows)까지 싣는다 — 첫 실행 보고용.
 */
export async function POST(request: NextRequest) {
  const authHeader = request.headers.get("authorization");
  const isAuthorized = kisConfig.cronSecret
    ? authHeader === `Bearer ${kisConfig.cronSecret}`
    : process.env.NODE_ENV === "development";
  if (!isAuthorized) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  const dryRun = request.nextUrl.searchParams.get("dryRun") === "1";
  try {
    const summary = await runPullbackWatch({ dryRun });
    return NextResponse.json(summary, { status: summary.ok ? 200 : 207 });
  } catch (e) {
    if (e instanceof PullbackRunRefused) {
      return NextResponse.json({ ok: false, error: "pullback_run_refused", detail: e.message }, { status: 409 });
    }
    console.error("[Pullback Run] failed:", (e as Error)?.message || e);
    return NextResponse.json({ ok: false, error: "pullback_run_failed" }, { status: 500 });
  }
}
