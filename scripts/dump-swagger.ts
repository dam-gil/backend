/**
 * OpenAPI 스펙 덤프 — 서버를 띄우지 않고 /docs-json 과 동일한 문서를 파일로 뽑는다.
 *
 * ⚠️ **반드시 빌드 산출물(dist)에서 뽑아야 한다.** 이 레포는 nest-cli.json 에 @nestjs/swagger
 * CLI 플러그인을 쓰는데, 이 플러그인은 **빌드타임 TS 트랜스포머**다. 그래서 `ts-node` 로 소스를
 * 직접 로드해 문서를 만들면 플러그인이 안 돌아 **@Query() DTO 의 파라미터가 통째로 사라진
 * 가짜 스펙**이 나온다(2026-08-30 실제로 이걸로 "파라미터 미문서화" 오진을 냈다).
 * → 그래서 여기서는 dist 만 로드하고, dist 가 없으면 빌드하라고 실패시킨다.
 *
 * 사용: npm run swagger:dump   (기본 출력 /tmp/swagger.json, 인자로 경로 지정 가능)
 */
import * as fs from 'fs';
import * as path from 'path';

const DIST = path.join(__dirname, '..', 'dist', 'src');
if (!fs.existsSync(path.join(DIST, 'app.module.js'))) {
  console.error('dist 가 없다 — `npm run build` 를 먼저 실행할 것(플러그인은 빌드타임에만 동작).');
  process.exit(1);
}

/* eslint-disable @typescript-eslint/no-var-requires */
require(path.join(DIST, 'config', 'load-env'));
const { NestFactory } = require('@nestjs/core');
const { DocumentBuilder, SwaggerModule } = require('@nestjs/swagger');
const { AppModule } = require(path.join(DIST, 'app.module'));

(BigInt.prototype as any).toJSON = function () {
  return this.toString();
};

async function main() {
  const out = process.argv[2] ?? '/tmp/swagger.json';
  const app = await NestFactory.create(AppModule, { logger: ['error'] });
  // main.ts 와 동일한 프리픽스·보안 스킴이어야 실제 /docs-json 과 일치한다.
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  const config = new DocumentBuilder()
    .setTitle('damgil API')
    .setVersion('1.0')
    .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT' }, 'access-token')
    .build();
  const doc = SwaggerModule.createDocument(app, config);
  fs.writeFileSync(out, JSON.stringify(doc, null, 2));
  console.log(`${out} 생성 — paths ${Object.keys(doc.paths).length}개`);
  await app.close();
  process.exit(0);
}
void main();
