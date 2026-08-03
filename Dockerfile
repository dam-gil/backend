# 프로덕션 이미지. glibc 베이스(node:*-bookworm-slim) 사용 — ffmpeg-static/ffprobe-static
# 프리빌드 바이너리가 musl(Alpine)에서 깨질 수 있어 회피(B5 미디어 미사용이라도 부팅 시 import됨).
# devDependencies 를 안 지우고 그대로 둠 — 배포 후 컨테이너 안에서 `npx prisma db push`/`migrate deploy`
# 를 그대로 실행해야 해서 prisma CLI(devDependency)가 런타임에도 필요함. 단일 EC2 데모라 이미지 용량보다
# 단순함/신뢰성 우선.
FROM node:22-bookworm-slim

WORKDIR /app

# Prisma 쿼리엔진이 libssl 버전을 못 찾으면 잘못된 openssl-1.1.x 로 fallback 함(경고만 뜨고
# 조용히 틀린 바이너리를 받을 위험) — bookworm-slim 엔 기본으로 openssl 이 없어서 명시 설치.
RUN apt-get update -y && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*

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
