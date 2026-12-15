#!/bin/bash
# 15:41 저장 실행 전 개발 서버 점검(60-2). launchd(com.hyuna.stockker.precheck)가 평일 15:30 에 부른다.
# 설치 위치: ~/stockker-ops/ (macOS 개인정보 보호로 launchd 의 bash 가 ~/Desktop 아래 스크립트를 읽지 못한다 — 2026-12-15 "Operation not permitted")
# 2026-12-11 저장 실행이 개발 서버 미응답으로 빠졌다 — 그 전에 응답을 보고, 안 되면 서버를 다시 띄운다.
# 최대 소요: 점검 30초 + 대기 60초 + 재점검 30초 ≈ 2분이라 15:41 전에 끝난다. 점검 경로는 KIS 를 부르지 않는 /latest(저장분 읽기).
set -u
LOG="$HOME/stockker-logs/precheck.log"
URL="http://localhost:3000/api/screening/overnight/latest"
mkdir -p "$(dirname "$LOG")"
now() { TZ=Asia/Seoul date '+%Y-%m-%d %H:%M:%S'; }
check() { curl -s -o /dev/null -w "%{http_code}" --max-time 30 "$URL"; }

# 잠자기 등으로 launchd 가 놓친 실행을 늦게 돌리면 15:41 저장 실행 중에 kickstart 가 서버를 죽일 수 있다.
# 15:25~15:38 KST 밖에서는 점검만 하고 재시작하지 않는다.
hm=$(TZ=Asia/Seoul date '+%H%M')
code=$(check)
if [ "$code" = "200" ]; then
  echo "$(now) code=200 action=none" >> "$LOG"
  exit 0
fi
if [ "$hm" -lt 1525 ] || [ "$hm" -gt 1538 ]; then
  echo "$(now) code=$code action=skip_out_of_window" >> "$LOG"
  exit 1
fi
launchctl kickstart -k "gui/$(id -u)/com.hyuna.stockker.devserver"
sleep 60
recheck=$(check)
echo "$(now) code=$code action=kickstart recheck=$recheck" >> "$LOG"
[ "$recheck" = "200" ]
