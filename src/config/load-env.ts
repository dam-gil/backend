/**
 * AI-SRV-001 ①② — 프로파일별 .env 로딩(사이드이펙트 모듈). main.ts 와 모든 scripts/*.ts 가 기존
 * `import 'dotenv/config'` 대신 이걸 import 해서 항상 같은 방식으로 로드되게 통일.
 *
 * process.env.APP_ENV(로컬 셸/도커컴포즈 environment 블록 등, .env 파일보다 먼저 존재하는 값)를 보고
 * `.env.{profile}` 을 우선 로드하고, 거기 없는 키는 기존 `.env` 로 보충(하위호환 — 아직 `.env.local` 로
 * 안 옮긴 로컬 개발자도 기존 `.env` 그대로 계속 동작). dotenv 는 기본적으로 이미 설정된 process.env
 * 값을 덮어쓰지 않아서 이 순서(프로파일 파일 먼저)가 우선순위를 그대로 보장한다.
 */
import * as dotenv from 'dotenv';
import * as fs from 'fs';
import * as path from 'path';
import { resolveAppEnv } from './app-env';

const appEnv = resolveAppEnv();
const profilePath = path.resolve(process.cwd(), `.env.${appEnv}`);
if (fs.existsSync(profilePath)) dotenv.config({ path: profilePath });
dotenv.config(); // 기존 .env 폴백(프로파일 파일에 없는 키만 보충됨)

process.env.APP_ENV = appEnv; // 이후 코드는 항상 정규화된 값(local/staging/production)을 봄
