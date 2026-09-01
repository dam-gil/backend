import { Body, Controller, Get, HttpCode, NotFoundException, Param, ParseIntPipe, Post, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { CurrentUser } from '../../common/auth/current-user.decorator';
import { AuthUser, JwtAuthGuard } from '../../common/auth/jwt-auth.guard';
import { EXPENSIVE_BURST_LIMIT, EXPENSIVE_BURST_TTL_MS, EXPENSIVE_LIMIT, EXPENSIVE_TTL_MS } from '../../common/throttling/throttle.config';
import { CoursesService } from './courses.service';
import { CreateCourseDto, CreateCourseEventDto } from './dto/course.dto';
import { COURSE_QUEUE } from './course-queue.constants';
import { computeCourseDedupKey } from './course-dedup';
import { CourseJobData } from './course-generation.processor';
import { CourseDetailDto, CourseListItemDto, JobEnqueuedResponseDto, JobStatusResponseDto, LogCourseEventResponseDto } from './dto/course-response.dto';
import { ErrorResponseDto } from '../../common/dto/error-response.dto';

const IN_FLIGHT_STATES = new Set(['waiting', 'active', 'delayed', 'waiting-children', 'prioritized']);
const QUEUE_TIMEOUT_MS = 5000; // AI-SRV-012 외부 API 타임아웃(5s)과 동일 관례

/**
 * Redis 가 죽어 있으면 ioredis 기본 재시도(무한, 지수백오프 상한 2s)가 계속 커맨드를 큐잉하느라
 * queue.add()/getJob() 이 사실상 영원히 안 끝날 수 있음 — 이 기능 전체의 목적(요청이 오래 안 붙잡힘)에
 * 정면으로 반하므로, 큐 호출에는 짧은 타임아웃을 걸어 빨리 503 으로 실패하게 강제한다.
 */
function withTimeout<T>(p: Promise<T>, ms = QUEUE_TIMEOUT_MS): Promise<T> {
  return Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error('QUEUE_TIMEOUT')), ms))]);
}

// B9 — /courses (POST 로 생성). 기존 B2 `GET /courses`(TourAPI 여행코스 프록시, places.controller)와
// 메서드가 달라 경로 충돌 없음. 내 코스 조회는 /courses/mine · /courses/:id 로 분리.
// AI-SRV-005 — POST 는 동기 생성이 아니라 큐에 넣고 202+jobId 만 반환(외부 API 대기로 요청이 오래
// 붙잡히지 않게). GET /courses/jobs/:jobId 로 상태·결과 폴링. 라우트 등록 순서 주의: 'jobs/:jobId'
// 가 ':id' 보다 먼저 와야 함 — 안 그러면 "jobs" 문자열이 :id(ParseIntPipe)로 먼저 매칭돼 400 남.
@ApiTags('courses')
@ApiBearerAuth('access-token')
@Controller('courses')
@UseGuards(JwtAuthGuard)
export class CoursesController {
  constructor(
    private readonly courses: CoursesService,
    @InjectQueue(COURSE_QUEUE) private readonly queue: Queue<CourseJobData>,
  ) {}

  @ApiOperation({
    summary: '다일차 코스 생성 요청(비동기) — 202+jobId 즉시 반환, GET /courses/jobs/:jobId 로 완료까지 폴링',
    description: '같은 사용자가 같은 조건으로 이미 진행 중인 요청이 있으면 새로 만들지 않고 그 jobId 를 그대로 반환함(dedup).',
  })
  @ApiResponse({ status: 202, type: JobEnqueuedResponseDto })
  @ApiResponse({ status: 400, description: '입력 검증 실패(area 가 존재하지 않는 TourAPI areaCode 등)', type: ErrorResponseDto })
  @ApiResponse({ status: 503, description: '작업 큐(Redis) 연결 불가(QUEUE_UNAVAILABLE)', type: ErrorResponseDto })
  // AI-SRV-013 — 코스 생성은 TourAPI+카카오 여러 콜을 유발하는 비용 유발 엔드포인트라 일반보다 빡빡하게.
  // (큐 도입 후에도 유지 — enqueue 자체는 가볍지만, 결국 워커가 그만큼 외부 API 를 호출하게 됨.)
  @Throttle({
    default: { limit: EXPENSIVE_LIMIT, ttl: EXPENSIVE_TTL_MS },
    burst: { limit: EXPENSIVE_BURST_LIMIT, ttl: EXPENSIVE_BURST_TTL_MS },
  })
  @HttpCode(202)
  @Post()
  async generate(@CurrentUser() u: AuthUser, @Body() dto: CreateCourseDto) {
    const jobId = computeCourseDedupKey(u.id, dto);
    try {
      const existing = await withTimeout(this.queue.getJob(jobId));
      if (existing) {
        const state = await withTimeout(existing.getState());
        if (IN_FLIGHT_STATES.has(state)) {
          // AI-SRV-005 ④ — 같은 사용자+같은 조건 요청이 이미 진행 중이면 새로 안 만들고 그 job 을 그대로 안내.
          return { jobId, state };
        }
        // 완료/실패(종료 상태) — 진행 중이 아니므로 dedup 대상 아님. 같은 jobId 재사용을 위해 지우고 새로 추가.
        await withTimeout(existing.remove());
      }
      await withTimeout(
        this.queue.add(
          'generate',
          { userId: u.id.toString(), dto },
          {
            jobId,
            attempts: 3, // AI-SRV-005 ③ — 외부 API 일시 장애 등 재시도 가치 있는 실패만(course-generation.processor.ts 의 retryable 분기)
            backoff: { type: 'exponential', delay: 2000 },
            removeOnComplete: { age: 3600, count: 200 }, // 완료 후 폴링할 시간은 주되 Redis 에 무한정 안 쌓이게
            removeOnFail: { age: 86400, count: 200 }, // 실패는 디버깅을 위해 좀 더 오래 보관
          },
        ),
      );
      return { jobId, state: 'waiting' };
    } catch {
      throw new ServiceUnavailableException({ code: 'QUEUE_UNAVAILABLE', message: '작업 큐에 연결할 수 없습니다' });
    }
  }

  @ApiOperation({ summary: '코스 생성 작업 상태 조회(대기/실행중/완료/실패) — 완료 시 result, 실패 시 error 포함' })
  @ApiResponse({ status: 200, type: JobStatusResponseDto })
  @ApiResponse({ status: 404, description: '없는 작업이거나 다른 사용자의 작업(NOT_FOUND)', type: ErrorResponseDto })
  @ApiParam({ name: 'jobId', description: '코스 생성 작업 id(POST /courses 응답의 jobId)' })
  @Get('jobs/:jobId')
  async jobStatus(@CurrentUser() u: AuthUser, @Param('jobId') jobId: string) {
    let job;
    try {
      job = await withTimeout(this.queue.getJob(jobId));
    } catch {
      throw new ServiceUnavailableException({ code: 'QUEUE_UNAVAILABLE', message: '작업 큐에 연결할 수 없습니다' });
    }
    if (!job || job.data.userId !== u.id.toString()) {
      throw new NotFoundException({ code: 'NOT_FOUND', message: '작업을 찾을 수 없음' });
    }
    const state = await job.getState();
    if (state === 'completed') return { jobId, state, result: job.returnvalue };
    if (state === 'failed') return { jobId, state, error: job.failedReason };
    return { jobId, state };
  }

  @ApiOperation({ summary: '내가 생성한 코스 목록(요약, 최근순)' })
  @ApiResponse({ status: 200, type: [CourseListItemDto] })
  @Get('mine')
  list(@CurrentUser() u: AuthUser) {
    return this.courses.list(u.id);
  }

  @ApiOperation({ summary: '코스 상세(장소 목록 포함)' })
  @ApiResponse({ status: 200, type: CourseDetailDto })
  @ApiResponse({ status: 404, description: '없는 코스이거나 다른 사용자의 코스', type: ErrorResponseDto })
  @ApiParam({ name: 'id', description: '생성된 코스 id' })
  @Get(':id')
  get(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number) {
    return this.courses.get(u.id, BigInt(id));
  }

  @ApiOperation({ summary: '코스 이벤트 로깅(shown/saved/edited/place_removed) — 추천 개선용 행동 데이터' })
  @ApiResponse({ status: 201, type: LogCourseEventResponseDto })
  @ApiParam({ name: 'id', description: '이벤트를 남길 코스 id' })
  @Post(':id/events')
  logEvent(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: CreateCourseEventDto) {
    return this.courses.logEvent(u.id, BigInt(id), dto);
  }
}
