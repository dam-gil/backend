# 프로덕션 이미지. glibc 베이스(node:*-bookworm-slim) 사용.
# devDependencies 를 안 지우고 그대로 둠 — 배포 후 컨테이너 안에서 `npx prisma db push`/`migrate deploy`
# 를 그대로 실행해야 해서 prisma CLI(devDependency)가 런타임에도 필요함. 단일 EC2 데모라 이미지 용량보다
# 단순함/신뢰성 우선.
FROM node:22-bookworm-slim

WORKDIR /app

# Prisma 쿼리엔진이 libssl 버전을 못 찾으면 잘못된 openssl-1.1.x 로 fallback 함(경고만 뜨고
# 조용히 틀린 바이너리를 받을 위험) — bookworm-slim 엔 기본으로 openssl 이 없어서 명시 설치.
# ffmpeg: 미디어 인코딩(TR-SRV-004)용 — 이전엔 ffmpeg-static/ffprobe-static npm 프리빌드 바이너리를
# 썼으나 arm64 빌드가 없어 운영 EC2(t4g)·Apple Silicon 로컬에서 전부 실패했음(TR-SRV-003/004).
# apt 의 ffmpeg 는 bookworm 기준 arm64 를 정식 제공 — fluent-ffmpeg 는 별도 setXxxPath 없이
# PATH 의 시스템 바이너리를 그대로 찾아 씀.
RUN apt-get update -y && apt-get install -y --no-install-recommends openssl ffmpeg && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
# redis-memory-server(로컬 검증 스크립트 전용 devDependency)의 postinstall 이 이미지 빌드 때마다
# redis-server 바이너리를 새로 받으려 드는 걸 방지 — 프로덕션 컨테이너에선 안 쓰임(AI-SRV-005).
ENV REDISMS_DISABLE_POSTINSTALL=1
RUN npm ci

COPY . .
RUN npx prisma generate
RUN npm run build

ENV NODE_ENV=production
EXPOSE 3100

CMD ["node", "dist/src/main.js"]
