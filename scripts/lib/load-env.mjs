import fs from "node:fs";

// scripts/ 의 수동 실행 스크립트가 공유하는 .env.local 로더. 셸에서 이미 준 값은 덮지 않는다(셸 값 우선).
// 파일이 없으면 아무것도 하지 않는다 — 필요한 값이 없으면 각 스크립트가 자기 문구로 멈춘다.
export function loadEnvFile(envPath = ".env.local") {
  if (!fs.existsSync(envPath)) return;
  const raw = fs.readFileSync(envPath, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) continue;
    const index = trimmed.indexOf("=");
    const key = trimmed.slice(0, index).trim();
    const value = trimmed.slice(index + 1).trim().replace(/^['"]|['"]$/g, "");
    if (key && process.env[key] === undefined) process.env[key] = value;
  }
}
