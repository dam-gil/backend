import { Injectable, NotFoundException } from '@nestjs/common';
import { ServiceDocumentType } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { CreateFeedbackDto, PublishDocumentDto } from './dto/settings.dto';

// MP-BE-018 흡수(P6) — 설정 화면 고정 메뉴. 문서 3종은 documentType 만 여기 명시하고 실제
// version/url은 항상 ServiceDocument(020)에서 조회 — 문서 갱신 시 앱/서버 코드 수정 없이 대응.
const SETTINGS_MENU: { key: string; documentType: ServiceDocumentType | null }[] = [
  { key: 'feedback', documentType: null },
  { key: 'guide', documentType: 'guide' },
  { key: 'terms', documentType: 'terms' },
  { key: 'privacy_policy', documentType: 'privacy_policy' },
  // 위치기반 서비스 이용약관(2026-09-19) — 지도·현위치·길찾기를 쓰는 앱이라 별도 문서로 둔다.
  // ⚠️ **배열 순서가 곧 응답 순서**다(정렬 컬럼이 없다) — privacy_policy 뒤에 둬야
  //    guide→terms→privacy_policy→location_terms 로 나간다. 위치를 옮기면 화면 순서가 바뀐다.
  // ⚠️ 서버는 key 만 준다(라벨 필드 없음) — 프론트가 `location_terms` → "위치기반 서비스 이용약관"
  //    매핑을 추가해야 화면에 보인다. 기존 6개 항목과 같은 방식이라 서버가 i18n 을 지지 않는다.
  { key: 'location_terms', documentType: 'location_terms' },
  { key: 'logout', documentType: null },
  { key: 'withdrawal', documentType: null },
];

@Injectable()
export class SettingsService {
  constructor(private readonly prisma: PrismaService) {}

  /** MP-BE-018 — 메뉴 + 문서 3종의 현재 활성 버전(version/url)을 함께 반환. */
  async getSettings() {
    const docTypes = SETTINGS_MENU.map((m) => m.documentType).filter((t): t is ServiceDocumentType => t !== null);
    const activeDocs = await this.prisma.serviceDocument.findMany({ where: { documentType: { in: docTypes }, isActive: true } });
    const docByType = new Map(activeDocs.map((d) => [d.documentType, d]));

    return {
      menu: SETTINGS_MENU.map((m) => {
        if (!m.documentType) return { key: m.key };
        const doc = docByType.get(m.documentType);
        return { key: m.key, documentType: m.documentType, version: doc?.version ?? null, url: doc?.url ?? null };
      }),
    };
  }

  /** MP-BE-020 — 현재 적용 중인 문서 버전 단건 조회. */
  async getActiveDocument(documentType: ServiceDocumentType) {
    const doc = await this.prisma.serviceDocument.findFirst({
      where: { documentType, isActive: true },
      orderBy: { effectiveAt: 'desc' },
    });
    if (!doc) throw new NotFoundException({ code: 'DOCUMENT_NOT_FOUND', message: '현재 적용 중인 문서를 찾을 수 없음' });
    return doc;
  }

  /**
   * MP-BE-020 — 새 버전 게시(관리자 전용, AdminGuard). 같은 트랜잭션 안에서 기존 활성 버전을
   * 비활성화하고 새 버전만 isActive=true로 전환 — 이전 버전은 삭제하지 않아 이력 보존.
   */
  async publishDocument(dto: PublishDocumentDto) {
    return this.prisma.$transaction(async (tx) => {
      await tx.serviceDocument.updateMany({ where: { documentType: dto.documentType, isActive: true }, data: { isActive: false } });
      return tx.serviceDocument.create({
        data: { documentType: dto.documentType, version: dto.version, url: dto.url, effectiveAt: new Date(dto.effectiveAt), isActive: true },
      });
    });
  }

  /** MP-BE-019 — feedback_id/user_id/유형/내용/작성시각 저장. 반복 제출 제한은 컨트롤러의 @Throttle. */
  async createFeedback(userId: bigint, dto: CreateFeedbackDto) {
    const feedback = await this.prisma.feedback.create({
      data: { userId, type: dto.type, content: dto.content },
      select: { id: true, type: true, createdAt: true },
    });
    return { feedbackId: feedback.id.toString(), type: feedback.type, createdAt: feedback.createdAt };
  }
}
