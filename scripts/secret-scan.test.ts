// @vitest-environment node
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPT = path.resolve(__dirname, "secret-scan.mjs");
// 가짜 값. 이 파일 자체가 스캐너 패턴에 걸리지 않도록 런타임에 조립한다
const FAKE_SECRET = ["fake", "secret", "value", "1234"].join("-");
const FAKE_MODEL = "fake-model-name-001";
const FAKE_JWT = ["ey" + "J" + "a".repeat(12), "b".repeat(12), "c".repeat(12)].join(".");

let dir = "";
afterEach(() => dir && rmSync(dir, { recursive: true, force: true }));

function repo() {
  dir = mkdtempSync(path.join(tmpdir(), "secret-scan-"));
  const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir });
  git("init", "-q");
  writeFileSync(path.join(dir, ".gitignore"), ".env.local\n");
  writeFileSync(path.join(dir, ".env.local"), `MY_API_KEY="${FAKE_SECRET}"\nGEMINI_FAST_MODEL=${FAKE_MODEL}\nSHORT=true\n`);
  writeFileSync(path.join(dir, "a.txt"), `model ${FAKE_MODEL}\n`);
  git("add", ".");
  git("commit", "-qm", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  return git;
}

const scan = () => spawnSync("node", [SCRIPT], { cwd: dir, encoding: "utf8" });

describe("secret-scan", () => {
  it("모델명 같은 제외 키는 걸지 않는다", () => {
    repo();
    const r = scan();
    expect(r.stdout).toContain("걸린 것 없음");
    expect(r.status).toBe(0);
  });

  it("추적 파일과 새 커밋에서 키 이름만 찍고 값은 찍지 않는다", () => {
    const git = repo();
    writeFileSync(path.join(dir, "leak.ts"), `const k = "${FAKE_SECRET}";\nconst t = "${FAKE_JWT}";\n`);
    git("add", "leak.ts");
    git("commit", "-qm", "leak");
    const r = scan();
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("[파일] leak.ts: MY_API_KEY");
    expect(r.stdout).toMatch(/\[커밋 [0-9a-f]{7}\] leak\.ts: MY_API_KEY/);
    expect(r.stdout).toContain("패턴:JWT(eyJ)");
    expect(r.stdout).not.toContain("GEMINI_FAST_MODEL");
    expect(r.stdout + r.stderr).not.toContain(FAKE_SECRET);
    expect(r.stdout + r.stderr).not.toContain(FAKE_JWT);
  });
});
