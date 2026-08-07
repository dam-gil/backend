#!/usr/bin/env bash
# EC2 호스트에서 1회 실행 — 미디어 정리(TR-SRV-007) cron 등록. 매일 04:00 KST(=19:00 UTC,
# DB 백업 03:00 KST 다음 시간대 — install-backup-cron.sh 와 안 겹치게).
# app 컨테이너 안에서 도는 스크립트라(Prisma/S3Service 필요) pg_dump 백업과 달리 호스트에서
# 직접 실행하지 않고 docker compose exec 로 컨테이너에 진입해서 돌린다.
# 사용법: sudo ./install-media-cleanup-cron.sh
set -euo pipefail

COMPOSE_DIR="/home/ubuntu/triplog-backend"
COMPOSE_FILE="$COMPOSE_DIR/docker-compose.prod.yml"

sudo tee /etc/cron.d/triplog-media-cleanup > /dev/null <<EOF
# Triplog 미디어 정리(TR-SRV-007) — 매일 04:00 KST(19:00 UTC). 로그는 /var/log/triplog-media-cleanup.log
0 19 * * * root cd ${COMPOSE_DIR} && docker compose -f ${COMPOSE_FILE} exec -T app npm run media:cleanup >> /var/log/triplog-media-cleanup.log 2>&1
EOF
sudo chmod 644 /etc/cron.d/triplog-media-cleanup

echo "설치 완료: cron: /etc/cron.d/triplog-media-cleanup"
echo "수동 1회 실행: cd ${COMPOSE_DIR} && docker compose -f ${COMPOSE_FILE} exec -T app npm run media:cleanup"
