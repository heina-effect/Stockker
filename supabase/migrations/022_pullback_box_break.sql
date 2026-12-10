-- 눌림 감시 box_break 사건(2026-12-07, 55). pullback_events.type CHECK 에 'box_break' 를 더한다.
--
-- box_break: 종가 박스(상승 고점 +2 거래일부터 stock_trajectory 저장 종가의 최고·최저, 3거래일 이상)가 전날까지 있을 때
-- 그날 종가 > 전날까지 박스 상단. 계산은 src/lib/screening/pullback.ts(firstBoxBreak), 실행은 pullback-run.ts(boxBreakToday).
-- 기존 rebreak(눌림 최고가 돌파, 화면명 "고점 재돌파")는 그대로 남긴다.
--
-- 적용 전에는 box_break 행만 CHECK 위반으로 거절된다. 코드가 box_break 를 다른 사건과 따로 넣으므로 다른 사건 저장은 영향이 없다.
-- 사용자가 SQL Editor 로 적용한다. 020 의 CHECK 는 이름 없이 만들어져 Postgres 기본 이름(pullback_events_type_check)을 쓴다 —
-- 적용 전에 아래로 이름을 확인한다:
--   SELECT conname FROM pg_constraint WHERE conrelid = 'public.pullback_events'::regclass AND contype = 'c';
-- append-only 트리거는 UPDATE·DELETE·TRUNCATE 만 막으므로 제약 교체(ALTER TABLE)에는 걸리지 않는다.

BEGIN;

ALTER TABLE public.pullback_events DROP CONSTRAINT IF EXISTS pullback_events_type_check;

ALTER TABLE public.pullback_events ADD CONSTRAINT pullback_events_type_check CHECK (type IN (
  'level_touch_23.6', 'level_touch_38.2', 'level_touch_50', 'level_touch_61.8', 'level_touch_78.6',
  'rebound', 'rebreak', 'box_break', 'broken', 'expired'
));

COMMIT;
