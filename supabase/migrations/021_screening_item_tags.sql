-- 스크리닝 항목의 촉매(공시)·재포착 간격 태그(2026-11-30, 43). 표시·관찰용이며 분류 판정에 쓰지 않는다.
--
-- 15:41 저장 실행이 성공한 뒤 같은 요청 안에서 순서대로 채운다(눌림 감시 다음). 앞으로 저장되는 행부터이고 과거 행은 소급하지 않는다(NULL).
-- disclosures: Open DART 공시 목록(당일·직전 거래일 접수분, 조회 시각 기준)
--   {"checkedAt": ISO, "today": YYYYMMDD, "prev": YYYYMMDD, "status": "ok"|"no_corp_code"|"error",
--    "items": [{"date": YYYYMMDD, "type": "B", "typeName": "주요사항보고", "report": "단일판매ㆍ공급계약체결"}]}
-- recapture_gap: 직전 포착 경과 거래일 구간 — 'first' | '1-5' | '6-20' | '21+'. 경과일을 모르면 NULL

ALTER TABLE public.overnight_screening_items
  ADD COLUMN IF NOT EXISTS disclosures jsonb,
  ADD COLUMN IF NOT EXISTS recapture_gap text;
