#!/usr/bin/env bash
# EC2 호스트에서 1회 실행 — 축제 정기동기화 cron 등록. 매주 일요일 04:30 KST(=19:30 UTC 토요일,
# 미디어 정리 04:00 KST·DB 백업 03:00 KST 와 안 겹치게 30분 뒤).
#
# 왜 매주인가: 전국 조회 3페이지 + 좌표 보강(Kakao 역지오코딩)이 축제 건당 1콜이라 회차당 260~280 콜이 나간다.
# 축제는 보통 수주~수개월 전에 등록되는 데이터라 최대 7일 지연은 실무상 무해한 반면, 매일 돌리면
# 실서비스(/places·/festivals)와 일일 쿼터를 경합한다. 나중에 쿼터가 넉넉한 것으로 확인되면
# 아래 cron 라인의 주기만 `30 19 * * *`(매일)로 바꾸면 된다.
#
# ⚠️ `--nationwide` 인 이유: TourAPI 축제 데이터는 areacode/sigungucode 가 대부분 비어 있어
# `--all`(시군구 순회)로는 한 건도 안 잡힌다(2026-09-14 실측). 지역 파라미터 없이 전국을 훑는다.
#
# ⚠️ `--force-production` 이 필요한 이유: preprocess-festivals 는 시드 스크립트라
# assertNotProduction 가드가 걸려 있다. 가드를 걷어내지 않고, 이 크론처럼 **의도된 운영 실행만**
# 플래그로 통과시킨다(플래그 없이 운영에서 실행하면 그대로 종료된다).
#
# app 컨테이너 안에서 도는 스크립트라(Prisma/TourApiService 필요) 호스트에서 직접 실행하지 않고
# docker compose exec 로 컨테이너에 진입해서 돌린다.
# 사용법: sudo ./install-festival-sync-cron.sh
set -euo pipefail

COMPOSE_DIR="/home/ubuntu/triplog-backend"
COMPOSE_FILE="$COMPOSE_DIR/docker-compose.prod.yml"

sudo tee /etc/cron.d/triplog-festival-sync > /dev/null <<EOF
# Triplog 축제 정기동기화 — 매주 일요일 04:30 KST(토 19:30 UTC). 로그는 /var/log/triplog-festival-sync.log
# 결과 한 줄 확인: grep '\[festival:sync\]' /var/log/triplog-festival-sync.log | tail -5
30 19 * * 6 root cd ${COMPOSE_DIR} && docker compose -f ${COMPOSE_FILE} exec -T app npm run festivals:sync -- --nationwide --force-production >> /var/log/triplog-festival-sync.log 2>&1
EOF
sudo chmod 644 /etc/cron.d/triplog-festival-sync

echo "설치 완료: cron: /etc/cron.d/triplog-festival-sync"
echo "수동 1회 실행(전국): cd ${COMPOSE_DIR} && docker compose -f ${COMPOSE_FILE} exec -T app npm run festivals:sync -- --nationwide --force-production"
echo "소규모 확인(1페이지만): cd ${COMPOSE_DIR} && docker compose -f ${COMPOSE_FILE} exec -T app npm run festivals:sync -- --nationwide --rows=20 --force-production"
