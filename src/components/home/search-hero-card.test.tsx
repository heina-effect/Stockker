import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import { SearchHeroCard } from "./search-hero-card";
import { describe, it, expect, beforeEach, vi } from "vitest";

const storageState = {
  recentSearches: ["005930", "000660"] as any[],
  watchlist: ["005930"] as string[],
};

// Mock local storage adapter
vi.mock("@/lib/user-storage/local-adapter", () => ({
  LocalStorageAdapter: {
    getAll: vi.fn(() => ({ ...storageState })),
    addRecentSearch: vi.fn(),
    addToWatchlist: vi.fn((symbol: string) => {
      if (!storageState.watchlist.includes(symbol)) storageState.watchlist = [...storageState.watchlist, symbol];
    }),
  }
}));

describe("SearchHeroCard Regression Test", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    storageState.recentSearches = ["005930", "000660"];
    storageState.watchlist = ["005930"];
  });

  it("should not show recent searches initially (regression prevention)", () => {
    render(<SearchHeroCard />);
    const dropdownText = screen.queryByText("최근 검색");
    expect(dropdownText).toBeNull();
  });

  it("should show recent searches only when input is focused", async () => {
    render(<SearchHeroCard />);
    const input = screen.getByPlaceholderText("삼성전자 또는 005930");
    
    // Focus the input
    fireEvent.focus(input);
    expect(screen.getByText("최근 검색")).toBeTruthy();

    // Blur the input
    fireEvent.blur(input);
    
    // setTimeout in component logic needs to resolve (200ms)
    await waitFor(() => {
      expect(screen.queryByText("최근 검색")).toBeNull();
    }, { timeout: 500 });
  });

  it("adds a searched stock to the watchlist without navigating", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({
      json: async () => ({
        ok: true,
        results: [{ symbol: "000660", name: "SK하이닉스", type: "stock", market: "KOSPI" }],
      }),
    })));

    render(<SearchHeroCard />);
    const input = screen.getByPlaceholderText("삼성전자 또는 005930");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "SK" } });

    const addButton = await screen.findByLabelText("SK하이닉스 관심 종목 추가");
    fireEvent.click(addButton);

    expect(storageState.watchlist).toContain("000660");
    vi.unstubAllGlobals();
  });

  it("does not navigate or save recent search when there are no results", async () => {
    const { LocalStorageAdapter } = await import("@/lib/user-storage/local-adapter");
    vi.stubGlobal("fetch", vi.fn(async () => ({
      json: async () => ({
        ok: true,
        results: [],
      }),
    })));

    render(<SearchHeroCard />);
    const input = screen.getByPlaceholderText("삼성전자 또는 005930");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "ZZZNOPE" } });
    await screen.findByText("검색 결과가 없습니다.");

    fireEvent.submit(input.closest("form")!);

    expect(LocalStorageAdapter.addRecentSearch).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
  // 응답을 손으로 풀 수 있는 fetch. 호출 순서대로 resolve 함수를 모은다.
  function deferredFetch() {
    const pending: Array<(results: unknown[]) => void> = [];
    vi.stubGlobal("fetch", vi.fn(() => new Promise((resolve) => {
      pending.push((results) => resolve({ json: async () => ({ ok: true, results }) }));
    })));
    return pending;
  }
  const SAMSUNG = { symbol: "005930", name: "삼성전자", type: "stock", market: "KOSPI" };
  const SAMSUNG_BIO = { symbol: "207940", name: "삼성바이오로직스", type: "stock", market: "KOSPI" };

  it("ignores a late response for an older query (response reversal)", async () => {
    const pending = deferredFetch();
    render(<SearchHeroCard />);
    const input = screen.getByLabelText("종목 또는 섹터 검색");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "삼" } });
    fireEvent.change(input, { target: { value: "삼성바" } });

    await act(async () => pending[1]([SAMSUNG_BIO]));
    await act(async () => pending[0]([SAMSUNG]));

    expect(screen.getByText("삼성바이오로직스")).toBeTruthy();
    expect(screen.queryByText("삼성전자")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("검색 결과 1건");
    vi.unstubAllGlobals();
  });

  it("does not refill results after the input is cleared", async () => {
    const pending = deferredFetch();
    render(<SearchHeroCard />);
    const input = screen.getByLabelText("종목 또는 섹터 검색");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "삼" } });
    fireEvent.change(input, { target: { value: "" } });
    await act(async () => pending[0]([SAMSUNG]));

    fireEvent.change(input, { target: { value: "x" } });
    // 새 질의의 응답 전에는 이전 결과가 보이지 않고 로딩만 보인다
    expect(screen.queryByText("삼성전자")).toBeNull();
    expect(screen.getByText("분석 대상을 찾는 중...")).toBeTruthy();
    vi.unstubAllGlobals();
  });

  it("does not submit a previous query's result while a new search is pending", async () => {
    const { LocalStorageAdapter } = await import("@/lib/user-storage/local-adapter");
    const pending = deferredFetch();
    render(<SearchHeroCard />);
    const input = screen.getByLabelText("종목 또는 섹터 검색");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "삼" } });
    await act(async () => pending[0]([SAMSUNG]));
    expect(screen.getByText("삼성전자")).toBeTruthy();

    fireEvent.change(input, { target: { value: "삼성바" } });
    fireEvent.submit(input.closest("form")!);
    expect(LocalStorageAdapter.addRecentSearch).not.toHaveBeenCalled();

    // 직전 응답이 늦게 끝나도 로딩이 먼저 꺼지지 않는다
    expect(screen.getByRole("status").textContent).toBe("검색 중");
    await act(async () => pending[1]([SAMSUNG_BIO]));
    fireEvent.submit(input.closest("form")!);
    expect(LocalStorageAdapter.addRecentSearch).toHaveBeenCalledWith(SAMSUNG_BIO);
    vi.unstubAllGlobals();
  });

  it("keeps select and watchlist buttons separate and keyboard reachable", async () => {
    const { LocalStorageAdapter } = await import("@/lib/user-storage/local-adapter");
    const pending = deferredFetch();
    render(<SearchHeroCard />);
    const input = screen.getByLabelText("종목 또는 섹터 검색");
    act(() => input.focus());
    fireEvent.change(input, { target: { value: "삼" } });
    await act(async () => pending[0]([SAMSUNG, SAMSUNG_BIO]));

    const addButton = screen.getByLabelText("삼성바이오로직스 관심 종목 추가");
    expect(addButton.parentElement?.closest("button")).toBeNull();

    // 아래 화살표: 입력창 → 첫 결과 → 둘째 결과, 포커스가 옮겨 가도 목록은 열려 있다
    fireEvent.keyDown(input, { key: "ArrowDown" });
    const first = document.activeElement as HTMLElement;
    expect(first.textContent).toContain("삼성전자");
    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(document.activeElement?.textContent).toContain("삼성바이오로직스");
    expect(screen.getByText("삼성전자")).toBeTruthy();

    // 결과 선택은 버튼 기본 동작(클릭)으로 처리된다
    fireEvent.click(document.activeElement as HTMLElement);
    expect(LocalStorageAdapter.addRecentSearch).toHaveBeenCalledWith(SAMSUNG_BIO);

    // 위 화살표로 입력창 복귀, Escape 로 닫힘
    fireEvent.keyDown(first, { key: "ArrowUp" });
    expect(document.activeElement).toBe(input);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByText("삼성전자")).toBeNull();
    vi.unstubAllGlobals();
  });
});
