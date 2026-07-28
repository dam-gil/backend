import { Body, Controller, Get, Param, ParseIntPipe, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { AuthUser, JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { CoursesService } from './courses.service';
import { CreateCourseDto, CreateCourseEventDto } from './dto/course.dto';

// B9 — /courses (POST 로 생성). 기존 B2 `GET /courses`(TourAPI 여행코스 프록시, places.controller)와
// 메서드가 달라 경로 충돌 없음. 내 코스 조회는 /courses/mine · /courses/:id 로 분리.
@ApiTags('courses')
@ApiBearerAuth('access-token')
@Controller('courses')
@UseGuards(JwtAuthGuard)
export class CoursesController {
  constructor(private readonly courses: CoursesService) {}

  @Post()
  generate(@CurrentUser() u: AuthUser, @Body() dto: CreateCourseDto) {
    return this.courses.generate(u.id, dto);
  }

  @Get('mine')
  list(@CurrentUser() u: AuthUser) {
    return this.courses.list(u.id);
  }

  @Get(':id')
  get(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.courses.get(u.id, BigInt(id));
  }

  @Post(':id/events')
  logEvent(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: CreateCourseEventDto) {
    return this.courses.logEvent(u.id, BigInt(id), dto);
  }
}
