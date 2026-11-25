// 오버나이트 스크리닝 기준값 — /api/screening/overnight 판정과 /overnight 화면 안내가 같은 값을 읽는다(2026-11-02).
// 값을 바꾸면 판정과 안내가 함께 바뀐다. 서버 전용 의존성을 넣지 말 것(클라이언트 번들에 포함된다).

export const OVERNIGHT_CRITERIA = {
  // 사전 제외 — 분석 슬롯을 차지하지 않고 조용히 버린다
  prefilter: {
    abnormalMovePct: 30, // 등락률 ±이 값 초과(감자·병합·거래재개 등)
    minPrice: 1000, // 이 값 미만 동전주
  },
  // 1차 후보 — 회전율 높은 순으로 maxTargets 개
  primary: {
    minChangeRate: 3, // 등락률 이상(%)
    minTradingValue: 1_000_000_000, // 거래대금 이상(원)
    // 2026-11-19 결정, 26-2 근거: 8 → 20. 수익률을 보지 않고 정했다(표본 속도를 올리기 위한 범위 확대).
    // 15:41 시작 기준 예상 종료 15:46 전후로 저장 창(16:00) 안이다. 2026-11-20 저장분부터 적용.
    maxTargets: 20,
  },
  // 주 필터
  main: {
    minTurnoverRate: 5.0, // 회전율 이상(%)
    maPeriods: [5, 20, 60, 120] as const, // 일봉·주봉 정배열 판정 이동평균
    minHistoryBars: 120, // 일봉·주봉 이 값 미만이면 분석 보류
    minVolumeRatio: 200, // 거래량 20일 평균 대비 이상(%) — 당일 제외 20일
    maxTailRatio: 3.5, // 윗꼬리 (고가−종가)/고가(%) — 2026-11-13 부터 진입 게이트에서 제외. 값은 기록·표시용
    excludeChangeRate: 20, // 당일 등락률 이상이면 제외(%)
    limitUpChangeRate: 25, // 상한가 근접 — 사유만 다르게 적는다
  },
  // 테마 신선도 — 2026-11-23(35) 부터 판정에 쓰지 않는 참고값. 4개 조건 충족 개수만 계산·저장한다.
  // minPass 는 예전 기준(4개 중 3개)으로 남겨 둔 값이며 분류에 쓰지 않는다.
  freshness: {
    minPass: 3,
    bigCandlePct: 10, // 장대양봉: 시가 대비 종가 이상(%)
    bigCandleWithinDays: 5,
    bigCandleVolumeMultiple: 2, // 장대양봉 거래량 ≥ 직전 20일 평균 × 이 값
    contractionRatio: 0.5, // 조정기 거래량·변동폭이 장대양봉의 이 비율 이하
  },
  // 공격형: 정배열 통과 + 하드 제외 없음 + 거래량비가 이 구간 — 정석 조건 중 거래량 한 가지만 미달(2026-11-18 규칙).
  //   2026-11-23(35) 신선도가 판정에서 빠져 신선도 분기는 없어졌다.
  aggressiveVolumeRatio: { min: 150, max: 200 },
} as const;

// 윗꼬리 참고값에 경고색을 입히는 표시 기준(%) — 판정·분류와 무관하다(2026-11-25, 41)
export const TAIL_WARN_RATIO = 7;

/** 정석·공격형 카드에서만 쓰는 표시 판단. 제외 탭은 색을 입히지 않는다. */
export function isTailWarn(classification: string, tailRatio: number): boolean {
  return classification !== "exclude" && tailRatio >= TAIL_WARN_RATIO;
}

// 공격형 카드의 마지막 사유 줄 접두어 — 통과 근거가 아니라 "정석이 아닌 이유"(분류 사유)라 화면이 따로 표시한다(2026-11-13)
export const AGGRESSIVE_REASON_PREFIX = "공격형 사유: ";
