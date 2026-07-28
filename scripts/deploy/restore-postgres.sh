#!/usr/bin/env bash
# 백업 복원 리허설/실복구. S3의 덤프(또는 로컬 .sql.gz)를 임시 DB에 복원해 실제로 살아있는지 확인한다.
# 운영 DB(db 컨테이너)는 절대 건드리지 않음 — 별도 restore-test 컨테이너에 복원.
#
# 사용법:
#   ./restore-postgres.sh latest                                  # S3 최신 백업으로 리허설
#   ./restore-postgres.sh s3://<bucket>/postgres/triplog-XXXX.sql.gz
#   ./restore-postgres.sh /var/backups/triplog/triplog-XXXX.sql.gz # 로컬 파일로
set -euo pipefail

COMPOSE_DIR="/home/ubuntu/triplog-backend"
COMPOSE_FILE="$COMPOSE_DIR/docker-compose.prod.yml"
S3_BUCKET="__S3_BUCKET__"
S3_PREFIX="postgres"
REGION="ap-northeast-2"
WORKDIR="/tmp/triplog-restore-test"
CONTAINER="triplog-restore-test"

SRC="${1:?사용법: restore-postgres.sh <latest|s3://...|로컬경로>}"

mkdir -p "$WORKDIR"
DUMP_PATH="$WORKDIR/restore-target.sql.gz"

if [ "$SRC" = "latest" ]; then
  LATEST_KEY=$(aws s3 ls "s3://${S3_BUCKET}/${S3_PREFIX}/" --region "$REGION" | sort | tail -1 | awk '{print $4}')
  if [ -z "$LATEST_KEY" ]; then
    echo "[restore] S3에 백업이 없음: s3://${S3_BUCKET}/${S3_PREFIX}/" >&2
    exit 1
  fi
  echo "[restore] 최신 백업: ${LATEST_KEY}"
  aws s3 cp "s3://${S3_BUCKET}/${S3_PREFIX}/${LATEST_KEY}" "$DUMP_PATH" --region "$REGION"
elif [[ "$SRC" == s3://* ]]; then
  aws s3 cp "$SRC" "$DUMP_PATH" --region "$REGION"
else
  cp "$SRC" "$DUMP_PATH"
fi

echo "[restore] 임시 Postgres 컨테이너 기동(운영 db 컨테이너와 완전 분리, 별도 네트워크/볼륨)"
docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
docker run -d --name "$CONTAINER" \
  -e POSTGRES_USER=triplog -e POSTGRES_PASSWORD=restoretest -e POSTGRES_DB=triplog \
  postgres:16-alpine > /dev/null

echo "[restore] DB 준비 대기"
for i in $(seq 1 30); do
  if docker exec "$CONTAINER" pg_isready -U triplog >/dev/null 2>&1; then break; fi
  sleep 1
done

echo "[restore] 덤프 복원 중..."
gunzip -c "$DUMP_PATH" | docker exec -i "$CONTAINER" psql -U triplog -d triplog -v ON_ERROR_STOP=1 > "$WORKDIR/restore.log" 2>&1

echo "[restore] 복원된 테이블/행수 확인"
docker exec "$CONTAINER" psql -U triplog -d triplog -c "
  SELECT relname AS table, n_live_tup AS approx_rows
  FROM pg_stat_user_tables ORDER BY relname;
"

USER_COUNT=$(docker exec "$CONTAINER" psql -U triplog -d triplog -tAc "SELECT count(*) FROM users;" 2>/dev/null || echo "ERROR")
echo "[restore] users 테이블 count = ${USER_COUNT}"

echo "[restore] 정리 중(임시 컨테이너 삭제, 운영 DB는 무관)"
docker rm -f "$CONTAINER" > /dev/null
rm -f "$DUMP_PATH"

if [ "$USER_COUNT" = "ERROR" ]; then
  echo "[restore] 실패 — 복원 후 users 테이블 조회 불가. 로그: $WORKDIR/restore.log" >&2
  exit 1
fi
echo "[restore] 성공 — 덤프가 실제로 복원 가능함을 확인함."
