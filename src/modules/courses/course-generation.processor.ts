import { Injectable, Logger } from '@nestjs/common';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job, UnrecoverableError } from 'bullmq';
import { CoursesService } from './courses.service';
import { CreateCourseDto } from './dto/course.dto';
import { COURSE_QUEUE } from './course-queue.constants';

export interface CourseJobData {
  userId: string; // bigint 는 BullMQ 가 JSON 직렬화 못 함 — 문자열로 들고 다니다 처리 시점에 BigInt() 복원
  dto: CreateCourseDto;
}

/**
 * AI-SRV-005 ① — 기존 CoursesService.generate() 를 감싸기만 하는 래퍼(로직 재구현 아님) → 큐를 거쳐도
 * 결과가 기존 동기 호출과 동일함이 코드 재사용으로 보장됨.
 * 단일 EC2, 코스 계산 자체는 가벼움(AI-SRV-004로 실측: 2-opt 수 ms) — 별도 워커 프로세스로 안 빼고
 * 같은 Nest 프로세스 안에서 BullMQ Worker 로 돌린다. 목적이 CPU 격리가 아니라 "외부 API 대기가 요청
 * 스레드/커넥션을 오래 붙잡지 않게" 이므로 in-process 로 충분(Node 이벤트루프는 이미 I/O-bound await 를
 * 논블로킹으로 처리 — 여러 잡이 concurrency 만큼 동시에 대기 상태로 인터리빙됨).
 */
@Injectable()
@Processor(COURSE_QUEUE, { concurrency: 5 })
export class CourseGenerationProcessor extends WorkerHost {
  private readonly logger = new Logger(CourseGenerationProcessor.name);

  constructor(private readonly courses: CoursesService) {
    super();
  }

  async process(job: Job<CourseJobData>) {
    try {
      return await this.courses.generate(BigInt(job.data.userId), job.data.dto);
    } catch (e) {
      // AI-SRV-012 의 retryable 플래그 재사용 — 네트워크/타임아웃/5xx 등 일시 장애만 재시도 가치가 있고,
      // 그 외(검증·로직 오류 등, 이미 HTTP 단계 DTO 검증을 통과한 뒤라 흔치 않음)는 재시도해도 같은
      // 이유로 또 실패하므로 UnrecoverableError 로 즉시 종결(attempts 낭비 방지).
      const retryable = (e as { retryable?: boolean })?.retryable === true;
      if (!retryable) {
        this.logger.warn(`job ${job.id} 재시도 불가 실패: ${(e as Error).message}`);
        throw new UnrecoverableError((e as Error).message);
      }
      this.logger.warn(`job ${job.id} 재시도 대상 실패(attempt ${job.attemptsMade + 1}): ${(e as Error).message}`);
      throw e;
    }
  }
}
