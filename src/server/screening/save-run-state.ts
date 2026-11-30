import "server-only";

// 저장 실행(?save=1)이 진행 중인지(2026-11-25, 41). 저장 실행과 동시에 다른 KIS 조회·실행을 하지 않기 위한 표시다.
// 라우트마다 모듈이 따로 묶일 수 있어 globalThis 에 둔다(KIS 큐와 같은 방식). 서버를 다시 띄우면 0 으로 돌아간다.
declare global {
  var __stockker_save_runs__: number | undefined;
}

export function isSaveRunInProgress(): boolean {
  return (globalThis.__stockker_save_runs__ ?? 0) > 0;
}

export async function withSaveRun<T>(fn: () => Promise<T>): Promise<T> {
  globalThis.__stockker_save_runs__ = (globalThis.__stockker_save_runs__ ?? 0) + 1;
  try {
    return await fn();
  } finally {
    globalThis.__stockker_save_runs__ = Math.max(0, (globalThis.__stockker_save_runs__ ?? 1) - 1);
  }
}
