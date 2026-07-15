import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';

@Module({
  imports: [JwtModule.register({})], // 서명/검증 시 secret 을 매번 명시 (access/refresh 분리)
  controllers: [AuthController],
  providers: [AuthService],
})
export class AuthModule {}
