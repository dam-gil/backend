import { createHash } from 'crypto';
import { CreateCourseDto } from './dto/course.dto';

/**
 * AI-SRV-005 ④ 중복 작업 차단용 키 — 같은 사용자가 같은 조건으로 다시 요청하면 같은 값이 나오도록
 * DTO 를 정규화(배열은 정렬 — 순서만 다른 mustInclude 는 같은 요청으로 취급)해서 해시.
 * 이 값을 BullMQ jobId 로 그대로 씀 — jobId 가 waiting/active 로 이미 존재하면 큐가 자연히
 * 중복 추가를 막아주고(컨트롤러에서 명시적으로도 확인), completed/failed(종료 상태)면 컨트롤러가
 * 그 job 을 지우고 같은 jobId 로 다시 추가해 재생성을 허용한다(진행 중일 때만 차단이 목적).
 */
export function computeCourseDedupKey(userId: bigint, dto: CreateCourseDto): string {
  const normalized = {
    area: dto.area,
    theme: [...(dto.theme ?? [])].sort(),
    mood: [...(dto.mood ?? [])].sort(),
    category: [...(dto.category ?? [])].sort(),
    liked: [...(dto.liked ?? [])].sort(),
    mustInclude: [...(dto.mustInclude ?? [])].sort(),
    start: dto.start ?? null,
    transport: dto.transport ?? 'car',
    days: dto.days ?? 1,
  };
  const hash = createHash('sha256').update(JSON.stringify(normalized)).digest('hex').slice(0, 24);
  return `course:${userId}:${hash}`;
}
