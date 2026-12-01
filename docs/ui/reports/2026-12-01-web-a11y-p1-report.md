# 웹 접근성·검색 동작 P1 수정 보고

- 일시: 2026-12-01 14:44 KST
- 근거: 2026-11-30 Modern Web Guidance 검토의 P1 다섯 항목. 사용자가 착수 전에 세 가지를 보정했다(관심 종목 버튼 분리 설계, 입력 변경 직후 상태 처리, 워크플로 페이지 제목 포함).
- 커밋: 하지 않음. 동작 변경 없는 범위의 의미·상태 보강과 검색 상태 처리만 바꿨다.
- 참고 가이드: Modern Web Guidance `accessibility`, `forms`

## 바꾼 것

### 1. 검색 요청 순서 경쟁과 입력 변경 직후 상태 — `src/components/home/search-hero-card.tsx`

| 상황 | 이전 | 이후 |
|---|---|---|
| 늦게 온 이전 질의 응답 | 화면 결과를 덮어씀 | 입력이 바뀔 때 이전 요청을 `AbortController`로 끊고, 끊긴 요청의 응답은 버린다 |
| 새 검색 진행 중 Enter | 이전 결과의 첫 종목으로 이동 | 입력이 바뀌는 순간 결과를 비우므로 제출해도 아무 데도 가지 않는다 |
| 입력을 지운 뒤 늦은 응답 | 결과가 다시 채워짐 | 지울 때도 요청을 끊어 결과가 채워지지 않는다 |
| 로딩 표시 | 이전 요청이 끝나면 새 요청 중에도 꺼짐 | 현재 요청일 때만 로딩을 끈다 |

- 결과(`results`)는 항상 현재 입력의 응답만 담는다. 그래서 제출은 `results[0]`만 보면 된다. 키보드 하이라이트용 `focusedIndex` 상태는 없앴다(아래 2 참조).
- 요청 취소는 브라우저 쪽 처리다. 서버에 이미 도착한 요청 수가 줄어든다는 보장은 없다. 디바운스는 넣지 않았다.

### 2. 자동완성 구조와 포커스 — 같은 파일

- 결과 한 줄을 **형제 버튼 두 개**로 나눴다. 하나는 결과 선택 버튼(종목명·코드·시장 표시), 하나는 관심 종목 추가 버튼이다. 이전에는 `<div role="button">` 안에 관심 종목 버튼이 들어 있었다. 이제 버튼 안에 버튼이 들어가지 않는다.
- `listbox`/`option`이나 `combobox`는 쓰지 않았다. option 안에는 독립 버튼을 둘 수 없기 때문이다. 대신 실제 포커스를 옮기는 방식이다.
  - 입력창에서 ↓를 누르면 첫 결과 선택 버튼으로 간다. 결과 사이는 ↓/↑로 오가고, 첫 결과에서 ↑를 누르면 입력창으로 돌아간다.
  - Tab은 문서 순서를 따른다(선택 → 관심 종목 추가 → 다음 선택).
  - Enter/Space는 버튼 기본 동작이다. Escape는 어느 버튼에서든 입력창으로 돌아가면서 목록을 닫는다.
- 관심 종목 버튼의 이름은 상태를 포함한다. 추가 전에는 "OO 관심 종목 추가", 이미 있으면 "OO 관심 종목에 있음"이다.
- **200ms 지연 닫힘 제거**. 이전에는 입력창 blur 후 200ms가 지나면 닫혔다. 그래서 키보드로 결과 버튼에 옮겨 가도 곧 닫혔다. 이제는 폼 전체의 blur에서 `relatedTarget`이 폼 안이면 열어 두고, 폼 밖으로 나갈 때만 닫는다.
- 마우스 클릭 경로: 드롭다운 패널의 `mousedown` 기본 동작을 막아, 클릭하는 동안 입력창 포커스가 빠지지 않게 했다. Safari는 버튼을 클릭해도 그 버튼에 포커스를 주지 않아, blur가 먼저 일어나 닫히는 것을 막기 위한 처리다. 최근 검색 패널에도 같게 적용했다.
- 결과 상태 알림: 화면에는 안 보이는 `role="status"` 영역이 "검색 중" 또는 "검색 결과 N건"을 읽어 준다. 이 영역은 늘 DOM에 있고, 입력창에 포커스가 있을 때만 내용을 채운다.
- 입력창에 `aria-label="종목 또는 섹터 검색"`을 달았다. `aria-describedby`는 위쪽 안내 문단("종목명이나 티커를 검색하고 …")을 가리킨다.

### 3. 페이지 제목 — 루트 템플릿 + 페이지별 제목

| 경로 | 제목 | 방식 |
|---|---|---|
| `/` | Stockker | 루트 `title.default` |
| `/overnight` | 오버나이트 관심목록 \| Stockker | 새 `src/app/overnight/layout.tsx`(page가 클라이언트 컴포넌트) |
| `/overnight/tracking` | 포착 종목 추적 \| Stockker | 새 `src/app/overnight/tracking/layout.tsx` |
| `/stocks/[symbol]` | 삼성전자(005930) 리포트 \| Stockker | `generateMetadata`, 기존 `getServerStockName` 재사용. 이름이 없으면 코드만 쓴다 |
| `/sectors/[sectorId]` | 반도체 섹터 분석 \| Stockker | `generateMetadata`, `SECTOR_UNIVERSE` 재사용 |
| `/workflows/recent` | 최근 본 종목 \| Stockker | `metadata` |
| `/workflows/watchlist` | 관심 종목 리서치 \| Stockker | `metadata` |
| `/workflows/bookmarks` | 북마크 리포트 \| Stockker | `metadata` |

- 루트 description의 "Next.js 15" 문구를 "국내 주식 리서치 대시보드"로 바꿨다.
- 함정 하나: overnight 레이아웃에 title을 문자열로 주면 하위 tracking에서 루트 템플릿이 끊겨 "포착 종목 추적"만 나왔다. 그래서 overnight 레이아웃에도 `template`을 다시 줬다.

### 4. tracking 페이지 토글·검색창 — `src/app/overnight/tracking/page.tsx`

- 종목별 별 버튼(`StarButton`): 이름을 고정 문구 "즐겨찾기 토글"에서 "종목명 즐겨찾기"로 바꿨다. `aria-pressed={isFavorite}`를 달고, `name` prop을 추가했다. 호출부는 1곳이다.
- "즐겨찾기만" 필터 버튼: `aria-pressed={favoriteOnly}`.
- 검색창: `aria-label="추적 종목 검색"`.
- 위 버튼들에 `type="button"`을 명시했다. 폼 안에 들어가더라도 제출 버튼이 되지 않도록 하기 위해서다.

## WCAG 판정 — 이름 제공과 보이는 안내 구분

| 기준 | 홈 검색창 | tracking 검색창 |
|---|---|---|
| 4.1.2 Name, Role, Value (접근 가능한 이름) | 충족 — `aria-label` | 충족 — `aria-label` |
| 3.3.2 Labels or Instructions (늘 보이는 안내) | 충족으로 판단 — 입력창 바로 위 안내 문단이 늘 보이고 `aria-describedby`로도 연결됨. placeholder는 예시 역할만 함 | **미충족 유지** — 늘 보이는 라벨이나 안내가 없음. 돋보기 아이콘과 placeholder뿐이라 입력하면 사라짐. 보이는 라벨 추가는 화면 디자인 변경이라 이번에 하지 않음 |
| 2.4.2 Page Titled | 전 페이지 충족 | — |
| 4.1.2 토글 상태 | — | 별 버튼·필터 모두 `aria-pressed`로 충족 |

## 검증

- `npm run validate`: lint·typecheck·master 검증 통과(0 errors, 0 warnings)
- `npm run test:unit`: 58 파일, 436 테스트 통과
- 추가한 테스트(`search-hero-card.test.tsx`, 4건, 기존 4건 포함 8건 통과)
  - 응답 역전: "삼" 응답이 "삼성바" 응답보다 늦게 와도 화면 결과는 "삼성바"의 것이고, 상태 문구는 "검색 결과 1건"
  - 입력 삭제 뒤 늦은 응답: 결과가 다시 채워지지 않고, 새 질의 응답 전에는 로딩만 보임
  - 새 검색 진행 중 제출: 이전 결과로 이동하지 않음. 이전 요청이 끝나도 로딩이 꺼지지 않고, 새 응답이 온 뒤 제출하면 새 결과로 이동
  - 구조·키보드: 관심 종목 버튼의 조상에 버튼이 없음. ↓↓로 둘째 결과에 가도 목록이 열려 있음. ↑로 입력창 복귀, Escape로 닫힘
- 실제 브라우저(사용자 dev 서버 localhost:3000, 앱 내 브라우저, Chromium)
  - 모든 8개 경로의 `<title>`을 확인했다(위 표 값 그대로)
  - "삼성" 입력 → ↓ → Tab 하면 포커스가 "삼성전자 관심 종목 추가"에 있다. `button button` 중첩은 0개, 상태 영역은 "검색 결과 6건"
  - 마우스로 둘째 결과를 클릭하면 `/stocks/009150`으로 이동했고, 제목은 "삼성전기(009150) 리포트 | Stockker"

## 하지 않은 것·남은 위험

- Safari·Firefox 실기기와 화면낭독기(VoiceOver 등)로는 확인하지 않았다. `mousedown` 처리의 Safari 동작은 이론상 근거만 있다.
- tracking 검색창의 보이는 라벨(3.3.2)은 디자인 판단이 필요해 남겼다.
- 검색 디바운스는 넣지 않았다. 키 입력마다 서버 요청이 가는 것은 그대로다.
- P2·P3 항목(글꼴 덮임, 시간대, 스크롤바, 포커스 표시 등)은 손대지 않았다.
