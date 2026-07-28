#!/usr/bin/env bash
# Triplog 운영 DB 일일 백업. EC2 호스트에서 cron으로 실행(컨테이너 안이 아님 —
# aws cli + IAM 인스턴스 역할 자격증명은 호스트에만 있음).
#
# 흐름: docker compose exec db pg_dump → gzip → S3 업로드(postgres/ prefix) → 로컬은 3일치만,
# S3 쪽 장기 보관(14일)은 버킷 라이프사이클 규칙이 처리(triplog-backups-<account> 버킷 참고).
# EC2 디스크에만 두지 않는 이유: 인스턴스가 죽으면 로컬 백업도 같이 사라짐 — S3가 진짜 보관소.
#
# 수동 실행: sudo /opt/triplog/backup-postgres.sh
# cron 등록: scripts/deploy/install-backup-cron.sh 참고 (매일 03:00 KST)
set -euo pipefail

COMPOSE_DIR="/home/ubuntu/triplog-backend"
COMPOSE_FILE="$COMPOSE_DIR/docker-compose.prod.yml"
LOCAL_BACKUP_DIR="/var/backups/triplog"
LOCAL_RETENTION_DAYS=3
S3_BUCKET="__S3_BUCKET__" # install 스크립트가 실제 버킷명으로 치환
S3_PREFIX="postgres"
REGION="ap-northeast-2"
DB_USER="triplog"
DB_NAME="triplog"

TS="$(date -u +%Y%m%dT%H%M%SZ)"
FILENAME="triplog-${TS}.sql.gz"
LOCAL_PATH="${LOCAL_BACKUP_DIR}/${FILENAME}"

mkdir -p "$LOCAL_BACKUP_DIR"

echo "[backup] pg_dump 시작: ${FILENAME}"
docker compose -f "$COMPOSE_FILE" exec -T db pg_dump -U "$DB_USER" "$DB_NAME" | gzip -9 > "$LOCAL_PATH"

SIZE=$(stat -c%s "$LOCAL_PATH")
if [ "$SIZE" -lt 100 ]; then
  echo "[backup] 실패로 판단 — 덤프 파일이 너무 작음(${SIZE} bytes). 업로드 중단." >&2
  rm -f "$LOCAL_PATH"
  exit 1
fi
echo "[backup] pg_dump 완료: ${SIZE} bytes"

echo "[backup] S3 업로드: s3://${S3_BUCKET}/${S3_PREFIX}/${FILENAME}"
aws s3 cp "$LOCAL_PATH" "s3://${S3_BUCKET}/${S3_PREFIX}/${FILENAME}" --region "$REGION"

echo "[backup] 로컬 보관 ${LOCAL_RETENTION_DAYS}일 초과분 정리"
find "$LOCAL_BACKUP_DIR" -name 'triplog-*.sql.gz' -mtime "+${LOCAL_RETENTION_DAYS}" -print -delete

echo "[backup] 완료: ${FILENAME}"
