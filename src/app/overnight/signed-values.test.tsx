import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { SignedValues, signedColor } from "./signed-values";

// 등락 색 방향(52): 국내 관례대로 상승 빨강, 하락 파랑
describe("signedColor / SignedValues", () => {
  afterEach(cleanup);

  it("상승은 빨강, 하락은 파랑, 0은 중립", () => {
    expect(signedColor(1.2)).toBe("text-red-700 dark:text-red-400");
    expect(signedColor(-1.2)).toBe("text-blue-700 dark:text-blue-400");
    expect(signedColor(0)).toBe("text-slate-500 dark:text-zinc-400");
  });

  it("문구 안 부호 수치만 칠하고 반올림 0은 부호를 떼고 중립색", () => {
    render(<p><SignedValues>{"상승 +3.1% 하락 −2.0% 보합 +0.0% 12-07"}</SignedValues></p>);
    expect(screen.getByText("+3.1%").className).toContain("text-red-700");
    expect(screen.getByText("−2.0%").className).toContain("text-blue-700");
    expect(screen.getByText("0.0%").className).toContain("text-slate-500");
  });
});
