-- 스크리닝 항목의 진입 유형 태그(2026-11-23, 35).
--
-- 정석·공격형 판정에서 테마 신선도를 뺐고(참고값으로만 저장), 대신 진입 유형을 따로 적어 유형별로 관찰한다.
-- 판정에는 쓰지 않는다. 지표가 있는 행(normal·aggressive·exclude)에 채운다.
-- 기존 행은 NULL 로 둔다 — 소급해 채우지 않는다.

ALTER TABLE public.overnight_screening_items
  ADD COLUMN IF NOT EXISTS entry_pattern text,          -- surge(급등형) | pullback_rebreak(눌림 재돌파형)
  ADD COLUMN IF NOT EXISTS pattern_detail jsonb;        -- 장대양봉 위치, 조정기 일수, 조건 a~d 통과 여부와 수치, 장대양봉 고가 대비 종가
