// /api/screening/tracking 응답 형태와 화면이 함께 쓰는 상수(59-D). 서버 route 와 클라이언트 page 가 같은 정의를 쓴다.
// 클라이언트 모듈 그래프에도 들어가므로 server-only 모듈을 값으로 import 하지 않는다(타입 import 는 컴파일 때 지워진다).
import type { CorporateAction } from "@/server/screening/corporate-actions";
import type { ExitStats, QuantBreakdown } from "@/lib/screening/quant-breakdown";

// 퀀트 신호(A) "판단 대기"(신호 발생 후 이 값 미만 경과)와 "결과 확인 중"을 가르는 기준이자 3일차 규칙의 기준일
export const QUANT_SIGNAL_FRESH_DAYS = 3;
// 궤적 추적 유지 구간: days_after 0 ~ 31(32영업일). 거래정지로 day3 종가가 없는 건의 관측 미완 판정 상한이기도 하다
export const TRACKING_WINDOW_DAYS_AFTER = 32;

export type Verdict = "stopLoss" | "hold" | "neutral" | "watching";

// 추적 종료 재설계(2026-09-11) — 경과일은 "현재 관찰 사이클" entryDate 기준.
// primary(0~10일): 매매 판단 유효기간, 기본 4컬럼 칸반. secondary(11~30일): 결과 관찰(판단 대상 아님). ended(30일 초과): 검색으로만
export type TrackingStage = "primary" | "secondary" | "ended";

// B(전체 관찰 칸반) 대표 행 — 종목당 하나, "가장 최근 관찰 사이클" 기준
export interface TrackingItem {
  symbol: string;
  name: string;
  discoveryDate: string; // YYYYMMDD — 현재 관찰 사이클의 entryDate
  daysAfter: number; // 현재 관찰 사이클 entryDate로부터 경과 거래일수
  entryClose: number; // 포착가 (현재 관찰 사이클 entryDate 종가). 보정한 건은 현재가 기준으로 옮긴 값
  currentClose: number;
  returnPct: number | null; // 예상수익률 (현재 관찰 사이클 포착가 대비). 비율 미확인 자본변동이 끼면 null
  verdict: Verdict | null; // 현재 관찰 사이클 기준 판정. 비율 미확인 자본변동이 끼면 null
  corporateAction: CorporateAction | null; // 비율 미확인 자본변동이 끼면 수익률·판정이 null
  corporateAdjustmentLabel: string | null; // 있으면 수익률·판정이 자본변동 보정값
  isFavorite: boolean;
  captureCount: number; // 현재 관찰 사이클 내 포착(재등장) 횟수
  captureDates: string[]; // 포착일 목록(현재 사이클), 오름차순
  captureHistory: { date: string; entryClose: number }[]; // 포착일+그날 진입가(현재 사이클), 오름차순
  maxReturnPct: number | null; // 현재 사이클 포착가 대비 이후 최고 등락률(MFE)
  minReturnPct: number | null; // 현재 사이클 포착가 대비 이후 최저 등락률(MAE)
  stage: TrackingStage;
  cycleNumber: number; // 이 종목의 몇 번째 관찰 사이클인지(1부터)
  priorCycleCount: number; // 이전에 완전 종료된(30일 초과 후 리셋된) 사이클 수
  priorCycleEntryDates: string[]; // 이전 사이클들의 시작일(entryDate) 목록, 오름차순
}

// 퀀트 신호 트래커(A) 항목 — 전체 관찰 칸반(TrackingItem/verdict)과 완전히 분리된 별도 체계.
// group==="pending"(신호 발생 후 3일 미만): 아직 verdict 없음, RSI·거래량만 표시.
// group==="result"(3일 이상 경과): 3일차 확정 수익률 + 현재까지 최고수익률을 표시. daysAfter가
// 얼마든 이 트랙에 영구히 남는다(4컬럼처럼 15영업일 지나도 사라지지 않음).
export interface QuantSignalItem {
  symbol: string;
  name: string;
  discoveryDate: string; // 퀀트 신호가 뜬 그 발굴일(= 최초 포착일과 다를 수 있음, 재등장 시점 신호)
  daysAfter: number; // 그 발굴일로부터 경과 거래일수
  rsi14: number | null;
  volumeRatio: number | null;
  entryClose: number;
  currentClose: number;
  group: "pending" | "result"; // pending: daysAfter < 3(판단 대기), result: >= 3(결과 확인 중)
  day3ReturnPct: number | null; // ±10% 보유/손절 "판정 지표"(3일 규칙). exitDay3Pct와 값은 정의상 동일.
  maxReturnSoFarPct: number | null; // 2026-09-18: 계산 창을 0~QUANT_OBSERVATION_END_DAYS_AFTER(10)일로 축소. 참고용(낙관적) — 실현 아님
  minReturnSoFarPct: number | null; // maxReturnSoFarPct와 동일 창의 최솟값(표시 전용, 판정 무관)
  // ── 청산 규칙별 수익률(2026-10-20 정식화). 모두 entryClose(발굴일 종가) 기준 %. ──
  exitDay3Pct: number | null; // 조건 없이 3거래일차 종가 청산 — 사후 정보 없음(헤드라인 통계 기준)
  exitDay3NetPct: number | null; // exitDay3Pct - ROUND_TRIP_COST_PCT(왕복 비용 차감)
  exitStop10Pct: number | null; // day1~day3 중 종가 -10% 이하 마감일이 있으면 그날 종가 청산, 없으면 day3 종가
  peakReturnPct: number | null; // 종전 realizedReturnPct를 이름만 바꾼 것(계산식 동일) — 사후 상한선,
  // day3>=10이면 day3 이후 최고가 청산 가정. 사후에만 알 수 있어 실현 불가(참고 표시 전용).
  endDate: string | null; // daysAfter>=10 도달 시: day10 시점 거래일(종료일자, 고정값)
  endClose: number | null; // daysAfter>=10 도달 시: day10 시점 종가(종료가, 고정값)
  endReturnPct: number | null; // = exitDay10Pct(관측 종료일 종가 청산). 테이블 "10일차(%)" 참고 컬럼
  haltStartDaysAfter: number | null; // 거래정지 시작 시점(표시 전용 — "거래정지 구간 제외 후 관찰 중" 문구에 사용)
  isValidForStats: boolean; // 3일차 규칙 평가가 가능한지 여부 (haltStartDaysAfter > 3 또는 null)
  elapsedTradingDays: number; // 발견일로부터 오늘까지 경과 거래일(정지일 포함, 거래일 캘린더 기준)
  // 관찰 종료(2026-10-30 통일) = day3 종가 존재(헤드라인 n과 같은 집합), 또는 거래정지로
  // day3 종가 없이 경과 거래일이 추적 상한(TRACKING_WINDOW_DAYS_AFTER)을 넘은 건(haltIncomplete, 통계 제외).
  observationEnded: boolean;
  haltIncomplete: boolean; // 거래정지로 day3 종가 없이 상한 초과로 종료된 건(통계 제외, "관측 미완")
  isRecentlyActive: boolean; // 관찰 지속성 보조표시(§1, 참고용 — 규칙 아님). daysAfter<30이면 항상 false.
  recentRecapture: { date: string; status: "notMet" | "unknown" } | null; // 신호일 이후 재포착 이력(표시용, 판정과 무관)
  corporateAction: CorporateAction | null; // 계산 구간 안의 비율 미확인 자본변동 — 있으면 수익률을 내지 않고 통계에서 뺀다
  corporateAdjustmentLabel: string | null; // 계산 구간 안의 비율 확인 자본변동 — 수익률에 보정을 적용했다는 표시
  volumeBasis: string; // 판정에 쓴 거래량비 정의(incl_today | excl_today)
  judgedAt: string; // 판정 시각
  duplicateOf: string | null; // 보유 구간이 겹친 집계 건의 발굴일. 있으면 목록에만 두고 집계에서 뺀다
}

export interface QuantSignalStats {
  totalCount: number;
  resultCount: number; // = exitDay3 통계의 n(day3 종가 존재 건)
  observingExcludedCount: number; // 관측 중(day3 미도달)으로 통계에서 제외된 건수
  haltIncompleteCount: number; // 거래정지로 관측 미완 종료 — 통계 제외
  corporateActionExcludedCount: number; // 비율 미확인 자본변동 — 통계 제외
  roundTripCostPct: number; // 왕복 비용 가정치(감사용으로 그대로 노출)
  stopLossThresholdPct: number;
  avgDay3ReturnPct: number | null;
  avgMaxReturnSoFarPct: number | null;
  exitDay3: ExitStats; // [주] 3일차 종가 청산
  exitDay3Net: ExitStats; // 비용 차감 후
  exitStop10: ExitStats; // 손절 -10% 적용
  exitDay3Trimmed: ExitStats; // 상·하위 1건 제외(극단값 민감도)
  peak: ExitStats; // 최고점 청산 상한 — 실현 불가, 참고용
  sampleSymbolCount: number; // 신뢰도 배지용 — 이벤트(건) 수가 아니라 unique symbol 수
}

// 재구성 표본 — 판정 기록과 겹치지 않는 옛 A트랙 건. 값은 스냅샷의 고정값이다
export interface LegacySample {
  items: { symbol: string; name: string; discoveryDate: string; exitDay3Pct: number | null }[];
  stats: ExitStats;
  netExpectancy: number;
}

// 성공 응답. 실패는 { ok: false, error } 만 온다
export interface TrackingResponse {
  ok: boolean;
  summary: { total: number; stopLoss: number; hold: number; watching: number; corporateActionExcluded: number };
  stageCounts: { primary: number; secondary: number; ended: number };
  items: TrackingItem[];
  quantSignalItems: QuantSignalItem[];
  quantSignalStats: QuantSignalStats;
  quantBreakdown: QuantBreakdown;
  legacySample: LegacySample | null;
}
