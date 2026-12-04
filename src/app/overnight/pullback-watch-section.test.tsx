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

function mockList(items: object[]) {
  global.fetch = vi.fn().mockResolvedValue({ json: async () => ({ ok: true, date: "20261204", items }) }) as any;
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
    expect(screen.getByText("손절 폭 큼")).toBeTruthy();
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
    expect(screen.getByText("10,500원 (+0.0%)")).toBeTruthy();
    expect(screen.getByText("12/04 눌림 30% 10,500원")).toBeTruthy();
  });

  it("B ≥ A 면 펼침의 B 는 —", async () => {
    mockList([item("가나", { stopLoss: { price: 10000, vsA: -9.1, vsB: null, wide: false, bHidden: true } })]);
    render(<PullbackWatchSection />);
    fireEvent.click(await screen.findByRole("button", { name: /가나/ }));
    expect(screen.queryByText("10,500원 (+0.0%)")).toBeNull();
  });

  it("대기가 0건이면 문구를 보인다", async () => {
    mockList([item("하락", { tags: ["falling"] })]);
    render(<PullbackWatchSection />);
    expect(await screen.findByText("지금 바로 볼 종목 없음")).toBeTruthy();
    expect(screen.getByRole("button", { name: /주의 1건/ })).toBeTruthy();
  });

  it("기본 칸 5개 중 종가·최근 사건은 모바일 폭에서 숨긴다", async () => {
    mockList([item("가나")]);
    render(<PullbackWatchSection />);
    const table = await screen.findByRole("table", { name: "재돌파 대기 — 대기" });
    const heads = within(table).getAllByRole("columnheader");
    expect(heads.map((h) => h.textContent)).toEqual(["종목", "종가", "재돌파가(A)", "손절가", "최근 사건"]);
    const hidden = heads.filter((h) => h.className.includes("hidden sm:table-cell")).map((h) => h.textContent);
    expect(hidden).toEqual(["종가", "최근 사건"]);
  });
});
