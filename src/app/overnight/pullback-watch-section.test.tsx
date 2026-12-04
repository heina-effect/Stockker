import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PullbackWatchSection } from "./pullback-watch-section";

// 재돌파 대기 표 보조 칸(48): 마지막 포착 문구, 손절가, B 숨김, 꼬리표
const item = (over: object = {}) => ({
  symbol: "000001",
  name: "가나",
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
  latestEvent: null,
  ...over,
});

function mockList(items: object[]) {
  global.fetch = vi.fn().mockResolvedValue({ json: async () => ({ ok: true, date: "20261204", items }) }) as any;
}

describe("PullbackWatchSection (48)", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("마지막 포착은 날짜 · 가격 · 분류, 손절가는 A·B 대비 %", async () => {
    mockList([item()]);
    render(<PullbackWatchSection />);
    expect(await screen.findByText("11/20 · 11,500원 · 공격형")).toBeTruthy();
    expect(screen.getByText("10,000원", { exact: false })).toBeTruthy();
    expect(screen.getByText("A -9.1% · B -4.8%")).toBeTruthy();
    expect(screen.queryByText("손절 폭 큼")).toBeNull();
  });

  it("B ≥ A 면 B 칸은 —, 손절 폭 큼과 꼬리표를 보인다", async () => {
    mockList([
      item({
        triggers: { rebound: 11200, reboundPct: 6.7, rebreak: 11000, rebreakPct: 4.8 },
        stopLoss: { price: 9000, vsA: -18.2, vsB: null, wide: true, bHidden: true },
        tags: ["long_sideways", "falling"],
      }),
    ]);
    render(<PullbackWatchSection />);
    expect(await screen.findByText("손절 폭 큼")).toBeTruthy();
    expect(screen.queryByText("11,200원", { exact: false })).toBeNull();
    expect(screen.getByText("A -18.2%")).toBeTruthy();
    expect(screen.getByText("장기 횡보")).toBeTruthy();
    expect(screen.getByText("하락 지속")).toBeTruthy();
  });

  it("정상 대기는 꼬리표가 없다", async () => {
    mockList([item()]);
    render(<PullbackWatchSection />);
    await screen.findByText("11/20 · 11,500원 · 공격형");
    for (const t of ["장기 횡보", "하락 지속", "포착 오래됨", "이미 A 위"]) expect(screen.queryByText(t)).toBeNull();
  });
});
