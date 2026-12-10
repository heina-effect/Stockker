// @vitest-environment node
import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { appendLedger, readLedger } from "./box-break-ledger";

describe("box-break-ledger (55)", () => {
  it("파일이 없으면 빈 장부, 덧붙인 항목을 순서대로 읽고 깨진 줄은 근거로 쓰지 않는다", async () => {
    const file = path.join(await mkdtemp(path.join(os.tmpdir(), "ledger-")), "sub", "ledger.jsonl");
    expect(await readLedger(file)).toEqual({ entries: [], error: null });
    expect(await appendLedger([{ kind: "skipped", runDate: "20261208" }], file)).toBeNull();
    expect(await appendLedger([{ kind: "held", runDate: "20261209", symbol: "000001", rallyId: "A" }], file)).toBeNull();
    expect((await readLedger(file)).entries).toEqual([
      { kind: "skipped", runDate: "20261208" },
      { kind: "held", runDate: "20261209", symbol: "000001", rallyId: "A" },
    ]);
    await writeFile(file, '{"kind":"skipped","runDate":"20261210"}\n{broken\n');
    expect((await readLedger(file)).entries).toEqual([{ kind: "skipped", runDate: "20261210" }]);
  });

  it("빈 목록은 쓰지 않고, 읽기 실패(디렉터리 등)는 error 로 돌려준다", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "ledger-"));
    expect(await appendLedger([], path.join(dir, "x.jsonl"))).toBeNull();
    expect((await readLedger(dir)).error).toBeTruthy();
  });
});
