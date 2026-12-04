#!/usr/bin/env node
// 푸시 전 비밀값 점검(2026-12-02, 45). 사용자가 직접 실행한다: npm run secret-scan
// .env.local 의 값이 (a) 추적 파일 (b) origin/main..HEAD 각 커밋에서 추가된 줄에 들어 있는지 본다.
// 값은 절대 출력하지 않는다 — 키 이름·파일·커밋만 찍는다. 걸리면 종료 코드 1.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const ENV_FILE = ".env.local";
const BASE = "origin/main";
// 비밀이 아닌 설정값(모델명·모드·URL·숫자 설정). 값이 흔한 문자열이라 오탐만 낸다
const NOT_SECRET = [
  /_MODEL$/,
  /^GEMINI_FLASH(_LITE)?$/,
  /_BASE_URL(_MOCK|_PROD)?$/,
  /^(NEXT_PUBLIC_)?SUPABASE_URL$/,
  /_(MS|MODE|ENV)$/,
  /^NEXT_PUBLIC_(APP_MODE|ENABLE_.+)$/,
  /^KIS_(CUSTOMER_TYPE|DEFAULT_SYMBOL|ENABLE_REALTIME|ACCOUNT_PRODUCT_CODE|SECTOR_MAP|SECTOR_NAME_MAP)$/,
];
// shortcut: 8자 미만 값은 건너뛴다(true·3000 같은 값이 어디에나 있어서). 짧은 비밀값이 생기면 키별 예외로 바꾼다
const MIN_LEN = 8;
const PATTERNS = [
  ["JWT(eyJ)", /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ["sk- 키", /\bsk-[A-Za-z0-9_-]{20,}/],
  ["Google API 키(AIza)", /AIza[0-9A-Za-z_-]{35}/],
  ["Bearer 토큰", /Bearer\s+[A-Za-z0-9._~+/=-]{30,}/],
];

function parseEnv(text) {
  const out = [];
  for (const raw of text.split(/\r?\n/)) {
    const m = raw.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if (/^(['"]).*\1$/.test(v)) v = v.slice(1, -1);
    else v = v.replace(/\s+#.*$/, "");
    if (v.length >= MIN_LEN && !NOT_SECRET.some((re) => re.test(m[1]))) out.push([m[1], v]);
  }
  return out;
}

function hits(text, secrets) {
  const found = secrets.filter(([, v]) => text.includes(v)).map(([k]) => k);
  for (const [name, re] of PATTERNS) if (re.test(text)) found.push(`패턴:${name}`);
  return found;
}

const git = (args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });

if (!existsSync(ENV_FILE)) {
  console.error(`${ENV_FILE} 이 없다 — 저장소 루트에서 실행한다`);
  process.exit(2);
}
const secrets = parseEnv(readFileSync(ENV_FILE, "utf8"));
const findings = [];

for (const file of git(["ls-files", "-z"]).split("\0").filter(Boolean)) {
  if (!existsSync(file)) continue; // 지워졌지만 아직 커밋 안 된 파일
  for (const k of hits(readFileSync(file, "utf8"), secrets)) {
    findings.push(`[파일] ${file}: ${k}`);
  }
}

let commits;
try {
  commits = git(["rev-list", "--reverse", `${BASE}..HEAD`]).split("\n").filter(Boolean);
} catch {
  console.error(`${BASE} 를 찾지 못했다 — git fetch 뒤 다시 실행한다`);
  process.exit(2);
}
for (const sha of commits) {
  // 추가된 줄만 본다. 지운 줄에 값이 있어도 그 커밋 이전 기록에 이미 있다
  let file = "";
  const added = new Map();
  for (const line of git(["show", "--format=", "--unified=0", "--no-color", sha]).split("\n")) {
    if (line.startsWith("+++ ")) file = line.replace(/^\+\+\+ (b\/)?/, "");
    else if (line.startsWith("+")) added.set(file, (added.get(file) ?? "") + line.slice(1) + "\n");
  }
  for (const [f, text] of added) for (const k of hits(text, secrets)) findings.push(`[커밋 ${sha.slice(0, 7)}] ${f}: ${k}`);
}

console.log(`검사: 키 ${secrets.length}개 · 추적 파일 · ${BASE}..HEAD 커밋 ${commits.length}개`);
if (findings.length === 0) {
  console.log("걸린 것 없음");
} else {
  for (const f of [...new Set(findings)]) console.log(f);
  console.log(`걸림 ${findings.length}건 — 푸시하지 않는다`);
  process.exit(1);
}
