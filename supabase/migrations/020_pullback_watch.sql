-- 눌림 감시(2026-11-23, 36). 오버나이트 분류와 별개의 기능이다.
--
-- 최근 30거래일 overnight_screening_items 에 있던 종목을 확정 일봉으로 하루 한 번(16:05 이후) 본다.
-- 기준은 종목별 ATR20 이다. 계산은 src/lib/screening/pullback.ts, 실행은 src/server/screening/pullback-run.ts.
-- 기존 테이블은 바꾸지 않는다. overnight_screening_items 에 외래키를 걸지 않는다(재실행 삭제에 같이 지워지면 안 된다).

-- 상승 구간 1행. 고점이 갱신되면 새 행(rally_id = 시작일-고점일)
CREATE TABLE IF NOT EXISTS public.pullback_rallies (
  symbol text NOT NULL,
  rally_id text NOT NULL,            -- YYYYMMDD-YYYYMMDD (시작일-고점일)
  start_date text NOT NULL,          -- YYYYMMDD
  peak_date text NOT NULL,
  start_low numeric NOT NULL,        -- 상승 창 시작 봉 저가
  peak numeric NOT NULL,             -- 고점(고가)
  atr20 numeric NOT NULL,            -- 시작일 이전 20봉 TR 평균
  atr_multiple numeric NOT NULL,     -- (고점 − 시작 최저가) / ATR20
  volume_ratio numeric NOT NULL,     -- 상승 창 평균 거래량 / 시작 이전 20봉 평균
  detected_on text NOT NULL,         -- 처음 잡은 날
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (symbol, rally_id)
);

-- 일자 × 종목 스냅샷. 같은 날 다시 실행하면 덮어쓴다
CREATE TABLE IF NOT EXISTS public.pullback_watch (
  date text NOT NULL,                -- YYYYMMDD, 스냅샷 봉 날짜
  symbol text NOT NULL,
  name text,
  last_capture_date text,            -- 직전 overnight_screening_items 포착일
  rally_id text NOT NULL,
  state text NOT NULL CHECK (state IN ('rally', 'pullback', 'deep', 'broken', 'expired')),
  depth numeric,                     -- (고점 − 고점 이후 최저가) / (고점 − 시작 최저가). 고점 당일은 NULL
  fib_prices jsonb NOT NULL,         -- {"23.6": 가격, ... "78.6": 가격}
  pullback_high numeric,             -- 눌림 구간(고점 다음날~이날) 최고가 = 재돌파 가격
  pullback_low numeric,
  pullback_days integer NOT NULL,
  volume_vs_rally numeric,           -- 눌림 구간 평균 거래량 / 상승 구간 평균
  range_vs_rally numeric,            -- 눌림 구간 평균 (고가−저가) / 상승 구간 평균
  atr_multiple numeric NOT NULL,
  close numeric NOT NULL,
  run_at timestamptz NOT NULL,
  PRIMARY KEY (date, symbol)
);

-- 사건. 한 상승 구간에서 같은 종류는 한 번. 지우거나 고치지 않는다
CREATE TABLE IF NOT EXISTS public.pullback_events (
  symbol text NOT NULL,
  rally_id text NOT NULL,
  type text NOT NULL CHECK (type IN (
    'level_touch_23.6', 'level_touch_38.2', 'level_touch_50', 'level_touch_61.8', 'level_touch_78.6',
    'rebound', 'rebreak', 'broken', 'expired'
  )),
  date text NOT NULL,                -- YYYYMMDD
  close numeric NOT NULL,            -- 그날 종가
  depth numeric,                     -- 그날까지의 깊이
  atr20 numeric NOT NULL,            -- 결과를 ATR 단위로 재기 위한 값
  price numeric,                     -- 닿은 선 가격 / rebound 기준가 / rebreak 눌림 최고가
  run_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (symbol, rally_id, type)
);

ALTER TABLE public.pullback_rallies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pullback_watch ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pullback_events ENABLE ROW LEVEL SECURITY;

-- 사건은 append-only — 017 과 같은 방식. RLS 를 건너뛰는 service role 도 막으려고 트리거로 건다
CREATE OR REPLACE FUNCTION public.reject_pullback_event_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'pullback_events is append-only (% rejected)', TG_OP;
END;
$$;

CREATE TRIGGER pullback_events_no_update_delete
  BEFORE UPDATE OR DELETE ON public.pullback_events
  FOR EACH ROW EXECUTE FUNCTION public.reject_pullback_event_change();

CREATE TRIGGER pullback_events_no_truncate
  BEFORE TRUNCATE ON public.pullback_events
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_pullback_event_change();
