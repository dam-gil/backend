#!/usr/bin/env bash
# AI-SRV-017 — 운영 배포 + 실패 시 자동 롤백. EC2 호스트에서 실행(GitHub Actions 가 SSH 로 이 스크립트를
# 호출). 레지스트리 없이 단일 EC2 로컬 이미지 캐시만으로 롤백 — 새 버전은 git SHA 로 태깅해서 빌드하고,
# 이전 정상 태그는 .last_good_tag 파일에 기록해뒀다가 실패 시 "재빌드 없이" 그 태그로 다시 up 만 한다
# (빌드가 실패 원인일 수도 있는 상황에서 롤백까지 다시 빌드에 의존하면 안 됨 — 그래서 이미지 캐시 방식).
#
# 흐름: 새 이미지 빌드(현재 운영 컨테이너는 안 건드림) → 그 이미지로 마이그레이션 실행(실패 시 여기서
# 중단, 운영은 구버전 그대로 서빙 중이라 안전) → 마이그레이션 성공 시에만 app 컨테이너를 새 이미지로
# 교체 → 헬스체크 재시도 → 실패하면 직전 정상 태그로 즉시 롤백 후 실패로 종료(사람이 알 수 있게).
#
# 사용법: ./deploy.sh <git-sha>
set -euo pipefail

SHA="${1:?사용법: deploy.sh <git-sha>}"
COMPOSE_DIR="/home/ubuntu/triplog-backend"
COMPOSE_FILE="$COMPOSE_DIR/docker-compose.prod.yml"
LAST_GOOD_FILE="$COMPOSE_DIR/.last_good_tag"
HEALTH_URL="http://127.0.0.1:3100/health"
HEALTH_RETRIES=15
HEALTH_INTERVAL_SEC=3

cd "$COMPOSE_DIR"

PREV_TAG=""
if [ -f "$LAST_GOOD_FILE" ]; then
  PREV_TAG="$(cat "$LAST_GOOD_FILE")"
fi
echo "[deploy] 새 태그=${SHA} 이전 정상 태그=${PREV_TAG:-(없음, 최초 배포)}"

check_health() {
  for i in $(seq 1 "$HEALTH_RETRIES"); do
    if curl -sf -o /dev/null "$HEALTH_URL"; then
      echo "[deploy] 헬스체크 통과(시도 ${i}/${HEALTH_RETRIES})"
      return 0
    fi
    echo "[deploy] 헬스체크 대기 중... (시도 ${i}/${HEALTH_RETRIES})"
    sleep "$HEALTH_INTERVAL_SEC"
  done
  return 1
}

rollback() {
  if [ -z "$PREV_TAG" ]; then
    echo "[deploy] ❌ 롤백 대상 없음(최초 배포라 이전 정상 태그가 없음) — 수동 조치 필요" >&2
    exit 1
  fi
  echo "[deploy] ⚠️  롤백 시작 — DEPLOY_TAG=${PREV_TAG} 로 재빌드 없이 즉시 복구"
  DEPLOY_TAG="$PREV_TAG" docker compose -f "$COMPOSE_FILE" up -d app
  if check_health; then
    echo "[deploy] ✅ 롤백 성공 — ${PREV_TAG} 로 복구됨. 배포 자체는 실패로 기록(코드 확인 필요)."
  else
    echo "[deploy] ❌ 롤백 후에도 헬스체크 실패 — 수동 개입 필요!" >&2
  fi
  exit 1
}

echo "[deploy] 새 이미지 빌드 중(현재 운영 컨테이너는 무영향)..."
DEPLOY_TAG="$SHA" docker compose -f "$COMPOSE_FILE" build app

echo "[deploy] 마이그레이션 적용 중(새 이미지로 1회성 컨테이너, 운영 app 컨테이너는 아직 구버전)..."
if ! DEPLOY_TAG="$SHA" docker compose -f "$COMPOSE_FILE" run --rm app npx prisma migrate deploy; then
  echo "[deploy] ❌ 마이그레이션 실패 — 운영 컨테이너 교체 안 하고 중단(구버전 그대로 서빙 중, 안전)" >&2
  exit 1
fi

echo "[deploy] 마이그레이션 완료 — app 컨테이너를 새 이미지로 교체"
DEPLOY_TAG="$SHA" docker compose -f "$COMPOSE_FILE" up -d app

if check_health; then
  echo "$SHA" > "$LAST_GOOD_FILE"
  echo "[deploy] ✅ 배포 성공 — ${SHA} 를 정상 태그로 기록"
  echo "[deploy] 오래된 이미지 정리(현재+직전 태그만 보존)"
  docker images triplog-backend-app --format '{{.Tag}}' \
    | grep -v -E "^(${SHA}|${PREV_TAG:-__none__}|latest)$" \
    | xargs -r -I{} docker rmi "triplog-backend-app:{}" || true
else
  echo "[deploy] ❌ 헬스체크 실패(${HEALTH_RETRIES}회 재시도 후에도 응답 없음)" >&2
  rollback
fi
