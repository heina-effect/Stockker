// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ check: vi.fn(), watch: vi.fn(), write: vi.fn(), mkdir: vi.fn() }));
vi.mock("@/server/ops/daily-check", () => ({ buildDailyCheck: h.check }));
vi.mock("@/server/screening/pullback-run", () => ({ getPullbackWatchList: h.watch }));
vi.mock("node:fs/promises", () => { const m = { writeFile: h.write, mkdir: h.mkdir }; return { ...m, default: m }; });

import { writeDailySnapshot } from "./daily-snapshot";

describe("writeDailySnapshot (48)", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    h.check.mockResolvedValue({ status: 200, body: { ok: true, date: "20261204", items: { total: 3 } } });
    h.watch.mockResolvedValue({ date: "20261204", items: [{ symbol: "000001", recent: [] }] });
    h.mkdir.mockResolvedValue(undefined);
    h.write.mockResolvedValue(undefined);
  });

  it(".work/daily/YYYYMMDD.json 에 daily-check 응답과 눌림 목록을 쓴다", async () => {
    const line = await writeDailySnapshot("20261204");
    expect(line).toBe("ok .work/daily/20261204.json (pullback same_day, 1종목)");
    const [file, text] = h.write.mock.calls[0];
    expect(String(file)).toMatch(/\.work\/daily\/20261204\.json$/);
    const snap = JSON.parse(text);
    expect(snap).toMatchObject({
      date: "20261204",
      source: "save_run",
      dailyCheck: { ok: true, items: { total: 3 } },
      pullback: { basis: "same_day", date: "20261204", items: [{ symbol: "000001" }] },
    });
  });

  it("저장 실행이 넘긴 눌림 감시 결과 줄(부분 실패 포함)을 pullbackRun 으로 남긴다(55)", async () => {
    await writeDailySnapshot("20261204", "partial: box_break_error | 대상 1");
    expect(JSON.parse(h.write.mock.calls[0][1]).pullbackRun).toBe("partial: box_break_error | 대상 1");
    h.write.mockClear();
    await writeDailySnapshot("20261204");
    expect(JSON.parse(h.write.mock.calls[0][1])).not.toHaveProperty("pullbackRun");
  });

  it("눌림 최신 저장일이 다르면 latest 로 적는다", async () => {
    h.watch.mockResolvedValueOnce({ date: "20261203", items: [] });
    expect(await writeDailySnapshot("20261204")).toContain("pullback latest");
  });

  it("쓰기 실패는 던지지 않고 failed 한 줄만 돌려준다", async () => {
    h.write.mockRejectedValueOnce(new Error("EROFS"));
    expect(await writeDailySnapshot("20261204")).toBe("failed: EROFS");
  });
});
