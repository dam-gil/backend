#!/usr/bin/env bash
# EC2 호스트에서 1회 실행 — 백업 스크립트를 /opt/triplog 에 설치하고 매일 03:00 KST(=18:00 UTC)
# cron을 등록한다. 사용법: sudo ./install-backup-cron.sh <S3_BUCKET_NAME>
set -euo pipefail

S3_BUCKET="${1:?사용법: install-backup-cron.sh <S3_BUCKET_NAME>}"
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

sudo mkdir -p /opt/triplog
sudo sed "s/__S3_BUCKET__/${S3_BUCKET}/" "$SRC_DIR/backup-postgres.sh" | sudo tee /opt/triplog/backup-postgres.sh > /dev/null
sudo sed "s/__S3_BUCKET__/${S3_BUCKET}/" "$SRC_DIR/restore-postgres.sh" | sudo tee /opt/triplog/restore-postgres.sh > /dev/null
sudo chmod +x /opt/triplog/backup-postgres.sh /opt/triplog/restore-postgres.sh

sudo tee /etc/cron.d/triplog-backup > /dev/null <<'EOF'
# Triplog DB 백업 — 매일 03:00 KST(18:00 UTC). 로그는 /var/log/triplog-backup.log
0 18 * * * root /opt/triplog/backup-postgres.sh >> /var/log/triplog-backup.log 2>&1
EOF
sudo chmod 644 /etc/cron.d/triplog-backup

echo "설치 완료: /opt/triplog/{backup,restore}-postgres.sh, cron: /etc/cron.d/triplog-backup"
echo "수동 1회 실행: sudo /opt/triplog/backup-postgres.sh"
echo "복원 리허설: sudo /opt/triplog/restore-postgres.sh latest"
