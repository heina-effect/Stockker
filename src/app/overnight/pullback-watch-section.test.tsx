import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PullbackWatchSection } from "./pullback-watch-section";

// 재돌파 대기 표(49): 대기·주의 묶음, 정렬, 줄 펼침, 0건 문구, 모바일 칸
const item = (name: string, over: object = {}) => ({
  symbol: name,
  name,
  lastCaptureDate: "20261120",
  lastCapture: { date: "20261120", price: 11500, classification: "aggressive" },
  state: "pullback",
  depth: 0.3,
  atrMultiple: 4,
  fibPrices: {},
  pullbackHigh: 11000,
  close: 10500,
  triggers: { rebound: 10500, reboundPct: 0, rebreak: 11000, rebreakPct: 4.8 },
  stopLoss: { price: 10000, vsA: -9.1, vsB: -4.8, wide: false, bHidden: false },
  tags: [],
  recent: [{ date: "20261204", state: "pullback", depth: 0.3, close: 10500 }],
  latestEvent: null,
  ...over,
});
const pctAt = (p: number) => ({ triggers: { rebound: 10500, reboundPct: 0, rebreak: 11000, rebreakPct: p } });

function mockList(items: object[], change: object | null = null) {
  global.fetch = vi.fn().mockResolvedValue({ json: async () => ({ ok: true, date: "20261204", items, change }) }) as any;
}
const names = (table: HTMLElement) => within(table).getAllByRole("button").map((b) => b.textContent?.replace(/^[▸▾]/, ""));

describe("PullbackWatchSection (49)", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("대기는 재돌파가까지 % 작은 순, 주의는 기본 접힘이고 꼬리표 우선순위 순", async () => {
    mockList([
      item("먼곳", pctAt(9)),
      item("가까움", pctAt(1)),
      item("손절큼", { stopLoss: { price: 9000, vsA: -18.2, vsB: null, wide: true, bHidden: true } }),
      item("횡보", { tags: ["long_sideways"] }),
      item("하락", { tags: ["falling"] }),
    ]);
    render(<PullbackWatchSection />);
    const ready = await screen.findByRole("table", { name: "재돌파 대기 — 대기" });
    expect(names(ready)).toEqual(["가까움", "먼곳"]);
    expect(screen.queryByRole("table", { name: "재돌파 대기 — 주의" })).toBeNull();

    const toggle = screen.getByRole("button", { name: /주의 3건/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(names(screen.getByRole("table", { name: "재돌파 대기 — 주의" }))).toEqual(["하락", "횡보", "손절큼"]);
    expect(screen.getByText(/기존 저점 9,000원 아래/)).toBeTruthy();
  });

  it("줄을 누르면 마지막 포착·B·최근 저장일이 펼쳐진다", async () => {
    mockList([item("가나")]);
    render(<PullbackWatchSection />);
    const row = await screen.findByRole("button", { name: /가나/ });
    expect(row.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("11/20 · 11,500원 · 공격형")).toBeNull();
    fireEvent.click(row);
    expect(row.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("11/20 · 11,500원 · 공격형")).toBeTruthy();
    expect(screen.getByText("반등 확인가(B) · 종가 대비").nextElementSibling?.textContent).toBe("10,500원 (0.0%)");
    const record = screen.getByText("12/04 · 눌림").closest("li")!;
    expect(within(record).getByText("종가 10,500원")).toBeTruthy();
    expect(within(record).getByText("되돌림 30%")).toBeTruthy();
  });

  it("조정 깊이는 대기에서도 표시하고 주의 사유로 중복 집계하지 않는다", async () => {
    mockList([item("깊은종목", { state: "deep", depth: 0.68 })]);
    render(<PullbackWatchSection />);
    const ready = await screen.findByRole("table", { name: "재돌파 대기 — 대기" });
    expect(within(ready).getByText(/직전 상승폭의 68.0%/)).toBeTruthy();
    expect(within(ready).queryByText("주의 이유와 확인할 점")).toBeNull();
    expect(within(ready).getByText("+4.8%").className).toContain("text-red-700");
    expect(within(ready).getByText("-9.1%").className).toContain("text-blue-700");
  });

  it("B ≥ A 면 펼침의 B 는 —", async () => {
    mockList([item("가나", { stopLoss: { price: 10000, vsA: -9.1, vsB: null, wide: false, bHidden: true } })]);
    render(<PullbackWatchSection />);
    fireEvent.click(await screen.findByRole("button", { name: /가나/ }));
    expect(screen.getByText("반등 확인가(B) · 종가 대비").nextElementSibling?.textContent).toBe("—");
  });

  it("대기가 0건이면 문구를 보인다", async () => {
    mockList([item("하락", { tags: ["falling"] })]);
    render(<PullbackWatchSection />);
    expect(await screen.findByText("대기 그룹에 해당하는 종목이 없습니다.")).toBeTruthy();
    expect(screen.getByRole("button", { name: /주의 1건/ })).toBeTruthy();
  });

  it("기본 칸 5개 중 종가·최근 사건은 모바일 폭에서 숨긴다", async () => {
    mockList([item("가나")]);
    render(<PullbackWatchSection />);
    const table = await screen.findByRole("table", { name: "재돌파 대기 — 대기" });
    const heads = within(table).getAllByRole("columnheader");
    expect(heads.map((h) => h.textContent)).toEqual(["종목", "종가", "재돌파 기준가", "눌림 최저가", "최근 사건"]);
    const hidden = heads.filter((h) => h.className.includes("hidden sm:table-cell")).map((h) => h.textContent);
    expect(hidden).toEqual(["종가", "최근 사건"]);
  });

  it("대기와 주의가 모두 비어도 직전 목록에서 빠진 이유가 보인다", async () => {
    mockList([], {
      prevDate: "20261203", prevReady: 1, prevCaution: 0, newCount: 0,
      dropped: [{ symbol: "000009", name: "이전종목", prevGroup: "ready", reason: "rally" }],
    });
    render(<PullbackWatchSection />);
    fireEvent.click(await screen.findByText("빠진 종목과 이유 보기"));
    expect(screen.getByText("이전종목").parentElement?.textContent).toContain("상승 구간 복귀 · 직전 대기");
    expect(screen.getByText("이 기준일에는 눌림 구간에 있는 종목이 없습니다.")).toBeTruthy();
  });

  it("직전 저장일 대비: 요약 줄, 대기→주의 이유, 새로, 빠진 종목과 이유 (50)", async () => {
    mockList(
      [
        item("그대로", { prevGroup: "ready" }),
        item("옮김", { prevGroup: "ready", stopLoss: { price: 9000, vsA: -18.2, vsB: null, wide: true, bHidden: true } }),
        item("하락", { prevGroup: "caution", tags: ["falling"] }),
        item("신규", { prevGroup: null, tags: ["stale_capture"] }),
      ],
      {
        prevDate: "20261203",
        prevReady: 3,
        prevCaution: 2,
        newCount: 1,
        dropped: [
          { symbol: "000009", name: "빠진대기", prevGroup: "ready", reason: "rally" },
          { symbol: "000010", name: "빠진주의", prevGroup: "caution", reason: "out_of_window" },
        ],
      }
    );
    render(<PullbackWatchSection />);
    const changes = await screen.findByRole("region", { name: "12/03 저장분 이후 변화" });
    expect(within(changes).getByText("대기 종목").nextElementSibling?.textContent).toBe("3 → 1종목");
    expect(within(changes).getByText("주의 종목").nextElementSibling?.textContent).toBe("2 → 3종목");
    expect(within(changes).getByText("새로 들어옴").nextElementSibling?.textContent).toBe("1종목");
    expect(within(changes).getByText("목록에서 빠짐").nextElementSibling?.textContent).toBe("2종목");
    const toggle = screen.getByRole("button", { name: /주의 3건/ });
    expect(screen.getByText("현재 주의 3종목 중 1종목은 12/03 저장 당시 대기였고, 이번에 주의 조건에 해당했습니다.")).toBeTruthy();
    fireEvent.click(toggle);
    const caution = screen.getByRole("table", { name: "재돌파 대기 — 주의" });
    expect(names(caution)[0]).toBe("옮김");
    expect(within(caution).getByText("직전 대기 · 이번 주의")).toBeTruthy();
    expect(within(caution).getAllByText(/3회 연속 하락했습니다/)).toHaveLength(1);
    expect(within(caution).getByText("이번에 목록에 추가")).toBeTruthy();
    fireEvent.click(screen.getByText("빠진 종목과 이유 보기"));
    expect(screen.getByText("빠진대기").parentElement?.textContent).toContain("상승 구간 복귀 · 직전 대기");
    expect(screen.getByText("빠진주의").parentElement?.textContent).toContain("포착 30거래일 지남 · 직전 주의");
    // 묶음이 같으면 표시 없음
    expect(within(screen.getByRole("table", { name: "재돌파 대기 — 대기" })).queryByText(/직전 대기 · 이번 주의|이번에 목록에 추가/)).toBeNull();
  });
});
