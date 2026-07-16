import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Logger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';

// Prisma BigInt PK 를 JSON 직렬화 가능하게 (기본 JSON.stringify 는 BigInt 예외)
(BigInt.prototype as unknown as { toJSON: () => string }).toJSON = function () {
  return this.toString();
};

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { bufferLogs: false });
  const config = app.get(ConfigService);

  // /api/v1 전역 프리픽스 (인프라 프로브용 /health 는 제외)
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  app.enableCors();
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  app.enableShutdownHooks();

  // Swagger — 인터랙티브 API 문서 + 실행 콘솔 (/docs). 인증 API 는 우측 상단 Authorize 에 access 토큰 입력.
  const swaggerDoc = new DocumentBuilder()
    .setTitle('Triplog API')
    .setDescription('여행기록·숏폼 소셜·규칙기반 추천 백엔드 (B1~B8). 전역 프리픽스 `/api/v1`.')
    .setVersion('0.1.0')
    .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT' }, 'access-token')
    .build();
  SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, swaggerDoc), {
    swaggerOptions: { persistAuthorization: true },
  });

  const port = Number(config.get('PORT')) || 3000;
  await app.listen(port);
  new Logger('Bootstrap').log(`Triplog API up on http://localhost:${port}  (health: /health · docs: /docs)`);
}
bootstrap();
