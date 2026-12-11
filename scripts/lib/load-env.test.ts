// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";

import { loadEnvFile } from "./load-env.mjs";

// 실제 .env.local 은 읽지 않는다 — 임시 파일만 넘긴다
const KEYS = ["T59_PLAIN", "T59_DOUBLE", "T59_SINGLE", "T59_SPACED", "T59_EQ", "T59_EMPTY", "T59_KEEP", "T59_COMMENTED"];
let dir = "";
afterEach(() => {
  for (const k of KEYS) delete process.env[k];
  if (dir) rmSync(dir, { recursive: true, force: true });
});

it("주석·빈 줄·= 없는 줄은 건너뛰고, 따옴표를 벗기고, 이미 있는 값은 덮지 않으며, 파일이 없으면 아무것도 안 한다", () => {
  dir = mkdtempSync(path.join(tmpdir(), "load-env-"));
  const file = path.join(dir, "env");
  writeFileSync(
    file,
    [
      "# T59_COMMENTED=x",
      "",
      "no equals sign",
      "T59_PLAIN=abc",
      'T59_DOUBLE="quoted value"',
      "T59_SINGLE='single'",
      "  T59_SPACED =  padded  ",
      "T59_EQ=a=b=c",
      "T59_EMPTY=",
      "T59_KEEP=from-file",
    ].join("\r\n")
  );
  process.env.T59_KEEP = "from-shell";
  loadEnvFile(file);
  expect(Object.fromEntries(KEYS.map((k) => [k, process.env[k]]))).toEqual({
    T59_PLAIN: "abc",
    T59_DOUBLE: "quoted value",
    T59_SINGLE: "single",
    T59_SPACED: "padded",
    T59_EQ: "a=b=c",
    T59_EMPTY: "",
    T59_KEEP: "from-shell",
    T59_COMMENTED: undefined,
  });
  expect(() => loadEnvFile(path.join(dir, "missing"))).not.toThrow();
});
