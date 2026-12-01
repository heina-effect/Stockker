# 웹 품질 P2 수정 보고

- 일시: 2026-12-01 14:50 KST
- 근거: 2026-11-30 Modern Web Guidance 검토의 P2 네 항목(6~9). P1 수정 보고는 `2026-12-01-web-a11y-p1-report.md`.
- 커밋: 하지 않음(P1 변경과 함께 미커밋 상태)
- 참고 가이드: Modern Web Guidance `accessibility`, `customize-scrollbar-color-and-thickness`, `coordinate-global-events`

## 바꾼 것

### 6. 본문 글꼴이 Arial로 덮이던 문제 — `src/app/globals.css`

- 원인: `body { font-family: Arial … }`이 레이어 밖 규칙이었다. 레이어 밖 규칙은 명시도와 상관없이 Tailwind `@layer utilities`의 `font-sans`(layout의 body 클래스)를 이긴다. 그래서 숫자·영문은 Arial, 한글은 OS 대체 글꼴로 나왔다.
- 수정: `font-family` 한 줄을 삭제하고 이유를 주석으로 남겼다. 배경·글자색은 유틸리티와 같은 값이라 그대로 뒀다.
- 확인: 브라우저에서 body의 계산된 글꼴이 `-apple-system, system-ui, "Segoe UI", Roboto, "Noto Sans KR", Arial, sans-serif`(= `--font-sans`)로 나온다.

### 7. 시각 표시를 KST로 고정

| 위치 | 이전 | 이후 |
|---|---|---|
| `src/app/overnight/page.tsx` 수신 시각 | ko-KR, 시간대 없음 | `timeZone: "Asia/Seoul"` |
| `src/components/home/trend-issues-card.tsx` | 〃 | 〃 |
| `src/components/report/sentiment-score-card.tsx` | 〃 | 〃 |
| `src/lib/utils.ts` `formatTime` | 〃 | 〃 |
| `src/lib/format.ts` `formatTime` | 〃 | 〃 |
| `src/lib/date-format.ts` `formatResearchDate` | 로컬 시간대로 "오늘"·날짜 판정 | 기존 `formatKstDateKey`(chart-utils) 재사용, KST로 판정 |
| `src/server/ai/orchestrator.ts` 프롬프트 날짜 | 서버 시간대(배포 환경 UTC면 KST 09시 전에는 전날) | `timeZone: "Asia/Seoul"` |
| `src/components/dashboard/live-market-provider.tsx` 실시간 틱 시각(3곳) | `toLocaleTimeString([], …)` | `"en-GB"` + `Asia/Seoul` + `hour12: false` → `"14:30"` |

- 프로젝트에 이미 있는 방식(`saved-result.ts`, `persist-skip-label.ts`, `quant-breakdown.ts`의 `timeZone: "Asia/Seoul"` 인라인 지정)을 따랐다. 새 헬퍼는 만들지 않았다.
- **곁에서 찾은 버그 — 실시간 틱 시각 형식**: 이전 코드는 브라우저 로케일을 따랐다. 한국어 브라우저에서는 `"오후 02:30"`(12시간제)이 나온다(Node로 확인). 이 값은 `aggregateToOHLC`가 `":"`로 잘라 10분 단위 구간을 만들고 KIS 분봉 시각(`"14:30"`)과 합친다. 그래서 실시간 틱이 `"오후 02:30"`이라는 별도 구간이 되고, 정렬도 문자열 비교라 어긋날 수 있었다. 24시간제 `"HH:MM"` KST로 고정해 KIS 시각과 같은 형식이 됐다. 장중 실시간 차트에서 직접 확인하지는 않았다.
- 숫자 `toLocaleString()` 로케일 고정은 하지 않았다. ko-KR과 en-US 모두 천 단위 쉼표라, 주된 사용 환경에서 보이는 차이가 없다.
- 테스트 추가(`date-format.test.ts`): 시스템 시각이 KST 05-14 12:00일 때 다음을 확인한다. 실행 환경 시간대와 상관없이 통과한다.
  - `2026-05-13T23:30Z`(KST 05-14 08:30)는 오늘로 보고 `08:30`
  - `2026-05-13T14:59Z`(KST 05-13 23:59)는 `2026.05.13`

### 8. 칸반 스크롤바를 숨기던 것 — `globals.css`, `src/app/overnight/tracking/page.tsx`

- tracking 칸반 가로 스크롤과 컬럼 내부 세로 스크롤(2곳)을 `.no-scrollbar`에서 새 `.thin-scrollbar`로 바꿨다.
  - `scrollbar-width: thin; scrollbar-color: var(--muted-foreground) transparent;`
- 손잡이 대비(배경 대비): 라이트 `#64748b` 대 흰 카드 4.76:1, 다크 `#a1a1aa` 대 `#09090b` 7.76:1. 둘 다 3:1 이상이다.
- 호환성: `scrollbar-width`·`scrollbar-color`는 Baseline 2024(Newly available)다. 지원하지 않는 구형 Safari(18.2 미만)는 기본 스크롤바를 그대로 보여 준다. 숨기던 이전보다 나빠지지 않으므로 별도 대체 코드는 두지 않았다.
- `.no-scrollbar`는 `/overnight` 탭 줄이 아직 쓰고 있어 남겼다. 구형 Edge/IE 전용인 `-ms-overflow-style`은 지웠다.
- 관련 주석 두 곳과 `docs/design-inventory.md`의 커스텀 클래스 목록을 갱신했다.

### 9. tracking 검색창 포커스 표시 — `src/app/overnight/tracking/page.tsx`

- 이전에는 포커스 시 1px 테두리 색만 바뀌었다. 이제 `focus:ring-2`(2px 링)를 더했다. 라이트는 indigo-500, 다크는 indigo-400이다.

| 포커스 표시 | 대비 | 3:1 기준 |
|---|---|---|
| 라이트 indigo-500 대 흰 입력 배경 | 4.47:1 | 충족 |
| 라이트 indigo-500 대 페이지 배경 `#f2f4f6` | 4.05:1 | 충족 |
| 다크 indigo-400 대 zinc-900 입력 배경 | 5.94:1 | 충족 |
| 다크 indigo-400 대 페이지 배경 `#09090b` | 6.67:1 | 충족 |
| (참고) 이전 다크 indigo-500 대 zinc-900 | 3.97:1 | 충족했으나 1px 두께 |

- 홈 검색창과 매수가 입력은 원래 2px 테두리가 indigo-500으로 바뀌어 대비가 4:1 이상이라 손대지 않았다.

## 검증

- `npm run validate`: lint·typecheck·master 검증 통과(0 errors, 0 warnings)
- `npm run test:unit`: 58 파일, 437 테스트 통과(P1 시점 436 + 날짜 테스트 1)
- 실제 브라우저(사용자 dev 서버 localhost:3000, 앱 내 브라우저, Chromium, 폭 1024)
  - body 글꼴이 `--font-sans` 목록으로 계산됨
  - `/overnight/tracking`: `.thin-scrollbar` 5개, 계산값은 `scrollbar-width: thin`, `scrollbar-color: rgb(100,116,139) transparent`
  - tracking 검색창을 클릭하면 2px indigo 링이 그려짐(`box-shadow … 0 0 0 2px`), 이름은 "추적 종목 검색"

## 하지 않은 것·남은 위험

- 장중 실시간 차트(KIS 스트림)에서 틱 시각 구간이 이어지는지 직접 보지 않았다. 형식 변경 근거는 Node 출력과 `aggregateToOHLC` 코드 확인이다.
- KST 밖 시간대 브라우저로는 확인하지 않았다. `date-format` 테스트만 시간대와 무관하게 검증한다.
- Safari·Firefox의 얇은 스크롤바 모양, 다크 모드의 포커스 링 화면은 직접 보지 않았다. 대비 수치는 계산값이다.
- 숫자 로케일 고정, `/overnight` 탭 줄의 숨김 스크롤바는 그대로 뒀다.
