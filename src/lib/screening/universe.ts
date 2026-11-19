// 오버나이트 스크리닝 유니버스 단계별 집계 — route.ts 가 매 실행 로그 한 줄로 남긴다.
type UniverseStock = { mksc_shrn_iscd?: string; stck_shrn_iscd?: string; prdy_ctrt?: string | number };

// 분석 대상이 정해지는 단계별 수(2026-11-19). 채움 단계와 같은 기준(등락률 = Number(prdy_ctrt || 0))을 쓴다.
//   P 1차 후보 / F 1차 후보가 아닌 등락률 ≥ 0 / D 등락률 < 0 / L 분석 / C = P + F − L(상한 때문에 빠진 수)
export function summarizeUniverse(pureStocks: UniverseStock[], primaryCandidates: UniverseStock[], analyzed: number) {
  const symOf = (s: UniverseStock) => s.mksc_shrn_iscd || s.stck_shrn_iscd;
  const primarySet = new Set(primaryCandidates.map(symOf));
  const fill = pureStocks.filter((s) => !primarySet.has(symOf(s)) && Number(s.prdy_ctrt || 0) >= 0).length;
  const negative = pureStocks.filter((s) => Number(s.prdy_ctrt || 0) < 0).length;
  return {
    pure: pureStocks.length,
    primary: primaryCandidates.length,
    fill,
    negative,
    overCap: primaryCandidates.length + fill - analyzed,
    analyzed,
  };
}
