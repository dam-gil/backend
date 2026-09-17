import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { S3Service } from '../../integrations/s3/s3.service';
import { MediaProcessor } from './media.processor';
import { CreateUploadDto, SetMediaCropDto } from './dto/media.dto';
import {
  MAGIC_BYTES,
  MAX_BYTES,
  MIME_EXT,
  PRIVATE_MEDIA_CACHE_CONTROL,
  PUBLIC_MEDIA_CACHE_CONTROL,
  PUBLIC_S3_PRESIGN_TTL_SECONDS,
  S3_PRESIGN_TTL_SECONDS,
  mediaKind,
} from './media.constants';

const MAGIC_BYTES_TO_READ = 16;

@Injectable()
export class MediaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly s3: S3Service,
    private readonly processor: MediaProcessor,
  ) {}

  /**
   * 1) presigned 업로드 URL 발급 + Media(pending) 생성 — mime 은 DTO 화이트리스트(TR-SRV-002)로 이미 검증됨.
   * MP-BE-007 흡수(P3) — sourceType='gallery_upload'면 tripId 필수 + 소유권 확인(§2-4 ownedTrip과
   * 동일 패턴, 로컬 중복정의 — DiaryEditorStateService와 동일 이유). 갤러리 미디어는 tripItemId 없이
   * 이 tripId로만 트립에 귀속되고, editor_state의 IMAGE 객체가 mediaId로 참조한다(§4-2 대로 crop과
   * 배치는 분리 유지, 여긴 "어느 트립 소속인지"만).
   */
  async createUploadUrl(userId: bigint, dto: CreateUploadDto) {
    const kind = mediaKind(dto.mime);
    if (dto.bytes > MAX_BYTES[kind]) {
      throw new BadRequestException({
        code: 'FILE_TOO_LARGE',
        message: `${kind} 최대 ${MAX_BYTES[kind] / 1024 / 1024}MB 초과 신고값`,
      });
    }

    let tripId: bigint | undefined;
    if (dto.sourceType === 'gallery_upload') {
      tripId = BigInt(dto.tripId!);
      const trip = await this.prisma.trip.findFirst({ where: { id: tripId, userId, isDeleted: false } });
      if (!trip) throw new NotFoundException({ code: 'NOT_FOUND', message: '여행을 찾을 수 없음' });
    }

    const ext = MIME_EXT[dto.mime];
    // mediaId 를 키에 쓰기 위해 먼저 생성 후 storageKey 확정
    const media = await this.prisma.media.create({
      data: {
        ownerId: userId,
        mime: dto.mime,
        bytes: BigInt(dto.bytes),
        status: 'pending',
        storageKey: '',
        sourceType: dto.sourceType ?? 'trip_record',
        tripId,
      },
    });
    const storageKey = `media/${userId}/${media.id}/original.${ext}`;
    await this.prisma.media.update({ where: { id: media.id }, data: { storageKey } });
    const uploadUrl = await this.s3.presignPut(storageKey, dto.mime);
    return { mediaId: media.id.toString(), storageKey, uploadUrl, expiresIn: 300 };
  }

  /**
   * 2) 업로드 완료 통지 → 인코딩/썸네일 처리 트리거.
   * TR-SRV-002: presigned PUT은 실제 업로드 바이트의 크기·Content-Type을 강제 못 하므로(클라이언트가
   * 신고한 값과 실제로 보낸 바이트가 다를 수 있음), 여기서 S3 에 실제로 올라간 객체를 HEAD+매직넘버로
   * 사후검증 — 위반 시 객체를 즉시 삭제하고 거부한다(로컬 s3rver/운영 실 S3 동일 코드 경로).
   */
  async complete(userId: bigint, mediaId: bigint) {
    const media = await this.prisma.media.findUnique({ where: { id: mediaId } });
    if (!media) throw new NotFoundException({ code: 'NOT_FOUND', message: '미디어를 찾을 수 없음' });
    if (media.ownerId !== userId) throw new ForbiddenException({ code: 'FORBIDDEN', message: '권한 없음' });
    if (media.status !== 'pending') {
      throw new BadRequestException({ code: 'INVALID_STATE', message: `이미 처리됨(${media.status})` });
    }

    const declaredMime = media.mime ?? '';
    const kind = mediaKind(declaredMime);

    let head: { contentLength: number; contentType: string | undefined };
    try {
      head = await this.s3.headObject(media.storageKey);
    } catch {
      throw new BadRequestException({ code: 'UPLOAD_NOT_FOUND', message: '업로드된 파일을 찾을 수 없음(presigned URL로 먼저 업로드했는지 확인)' });
    }

    const reject = async (code: string, message: string) => {
      await this.s3.deleteObject(media.storageKey).catch(() => undefined);
      await this.prisma.media.update({ where: { id: mediaId }, data: { status: 'failed' } });
      throw new BadRequestException({ code, message });
    };

    if (head.contentLength > MAX_BYTES[kind]) {
      return reject('FILE_TOO_LARGE', `실제 업로드 크기가 ${kind} 최대 ${MAX_BYTES[kind] / 1024 / 1024}MB 초과`);
    }
    if (head.contentType && head.contentType !== declaredMime) {
      return reject('MIME_MISMATCH', `신고한 형식(${declaredMime})과 실제 업로드된 Content-Type(${head.contentType})이 다름`);
    }
    const magicCheck = MAGIC_BYTES[declaredMime];
    const sample = await this.s3.getObjectHead(media.storageKey, MAGIC_BYTES_TO_READ);
    if (!magicCheck?.(sample)) {
      return reject('FORMAT_MISMATCH', '실제 파일 내용이 신고한 형식과 일치하지 않음');
    }

    await this.prisma.media.update({ where: { id: mediaId }, data: { status: 'encoding' } });

    // 현재는 로컬·운영 모두 인라인 비동기 처리 — BullMQ 워커 전환(TR-BE-004)은 별도 후속 과제.
    void this.processor.process(mediaId);

    return { mediaId: mediaId.toString(), status: 'encoding' };
  }

  /**
   * 3) 상태/재생 URL 조회 — 버킷이 비공개라 presigned GET 으로 발급(TR-SRV-001).
   * 사진은 detail/list 파생 사이즈(TR-SRV-003)도 함께 내려줌 — storageKey(원본, 무변경) 기준으로
   * 파생 키를 다시 계산할 뿐 별도 DB 컬럼은 없음(processor 의 저장 규칙과 동일하게 맞춰야 함).
   * TR-SRV-006: 소유자는 항상 허용. 비소유자는 이 미디어가 속한 Trip이 public && !isDeleted 일
   * 때만 허용(공개 다이어리 열람) — 그 외(private/friends/삭제됨/어디에도 안 속함)는 403.
   * MP-BE-007 흡수(P3): 갤러리 업로드(Media.tripId, tripItemId 없음)도 동일 규칙 — resolveTripForMedia()
   * 3번째 경로가 tripId를 직접 봐서 트립을 찾음(006 무약화, 갤러리라고 예외 없음).
   * TR-SRV-005: 비소유자 분기는 이 시점에 이미 "이 Trip은 public" 이 확정된 뒤라 추가 쿼리 없이 그대로
   * 공개 TTL/Cache-Control 적용. 소유자 분기는 그 소유자의 트립이 실제론 public 이어도(추가 조회 없이는
   * 알 수 없음) 항상 비공개 값 사용 — 확인 안 된 걸 공개로 내보내는 쪽보다 안전한 방향으로 고정.
   */
  async get(userId: bigint, mediaId: bigint) {
    const media = await this.prisma.media.findUnique({ where: { id: mediaId } });
    if (!media) throw new NotFoundException({ code: 'NOT_FOUND', message: '미디어를 찾을 수 없음' });
    const isOwner = media.ownerId === userId;
    if (!isOwner) {
      const trip = await this.resolveTripForMedia(media.id, media.tripItemId, media.tripId);
      // friends 는 아직 로직이 없어(P1) 소유자 외엔 private 과 동일하게 차단 — 'public' 만 명시 허용.
      // hiddenAt — ④ 운영자가 숨긴 다이어리의 미디어는 비소유자에게 presign 되면 안 된다(2026-09-17).
      // 여긴 PUBLIC_DIARY_FILTER 를 못 쓴다(Trip 전체가 아니라 판정 컬럼만 select 하는 경로라서)
      // — 그쪽 상수 주석에 이 우회 경로가 적혀 있으니 조건을 바꿀 땐 양쪽을 같이 볼 것.
      if (!trip || trip.isDeleted || trip.hiddenAt != null || trip.visibility !== 'public') {
        throw new ForbiddenException({ code: 'FORBIDDEN', message: '권한 없음' });
      }
    }
    const ttl = isOwner ? S3_PRESIGN_TTL_SECONDS : PUBLIC_S3_PRESIGN_TTL_SECONDS;
    const cacheControl = isOwner ? PRIVATE_MEDIA_CACHE_CONTROL : PUBLIC_MEDIA_CACHE_CONTROL;

    const isReady = media.status === 'ready';
    const isImage = !!media.mime && mediaKind(media.mime) === 'image';
    const base = media.storageKey.replace(/\/original\.[^/]+$/, '');

    return {
      id: media.id.toString(),
      status: media.status,
      mime: media.mime,
      durationSec: media.durationSec,
      cropData: media.cropData, // MP-BE-009 — 완료 다이어리에서도 항상 동일 crop 기준으로 표시

      url: isReady ? await this.s3.presignGet(media.storageKey, ttl, cacheControl) : null,
      thumbUrl: media.thumbKey ? await this.s3.presignGet(media.thumbKey, ttl, cacheControl) : null,
      detailUrl: isReady && isImage ? await this.s3.presignGet(`${base}/detail.jpg`, ttl, cacheControl) : null,
      listUrl: isReady && isImage ? await this.s3.presignGet(`${base}/list.jpg`, ttl, cacheControl) : null,
    };
  }

  /**
   * MP-BE-009 흡수(P1) — crop을 원본(storageKey)과 완전히 분리 저장(재수정 가능, 원본 불변).
   * 어떤 다이어리/일자의 캔버스를 통해 보든 동일하게 표시되도록 media 단위로 독립 저장 —
   * DiaryEditorState.editorState 안에는 안 넣음(설계안 §1-2 판단 그대로).
   */
  async setCrop(userId: bigint, mediaId: bigint, dto: SetMediaCropDto) {
    const media = await this.prisma.media.findUnique({ where: { id: mediaId } });
    if (!media) throw new NotFoundException({ code: 'NOT_FOUND', message: '미디어를 찾을 수 없음' });
    if (media.ownerId !== userId) throw new ForbiddenException({ code: 'FORBIDDEN', message: '권한 없음' });

    const updated = await this.prisma.media.update({
      where: { id: mediaId },
      data: { cropData: { x: dto.x, y: dto.y, width: dto.width, height: dto.height, scale: dto.scale, rotation: dto.rotation } },
    });
    return { id: updated.id.toString(), cropData: updated.cropData };
  }

  /**
   * 미디어가 속한 Trip 조회(있으면) — 역참조 경로가 세 갈래라 전부 확인해야 함:
   * ① tripItemId 로 연결된 일반 기록 미디어, ② setCover() 로 tripItemId 없이 바로 지정된 표지 미디어
   * (Trip.coverMediaId), ③ MP-BE-007 흡수(P3) — Media.tripId 로 직접 귀속된 갤러리 업로드
   * (tripItemId도 coverMediaId도 아님, editor_state의 IMAGE 객체가 mediaId로만 참조). 하나라도
   * 빠지면 그 경로로 붙은 미디어는 공개 다이어리에서도 정당한 비소유자에게 403 나는 회귀가 생김.
   */
  private async resolveTripForMedia(mediaId: bigint, tripItemId: bigint | null, tripId: bigint | null) {
    if (tripItemId != null) {
      const item = await this.prisma.tripItem.findUnique({ where: { id: tripItemId }, select: { tripId: true } });
      if (item) {
        const trip = await this.prisma.trip.findUnique({
          where: { id: item.tripId },
          select: { visibility: true, isDeleted: true, hiddenAt: true },
        });
        if (trip) return trip;
      }
    }
    if (tripId != null) {
      const trip = await this.prisma.trip.findUnique({ where: { id: tripId }, select: { visibility: true, isDeleted: true, hiddenAt: true } });
      if (trip) return trip;
    }
    return this.prisma.trip.findFirst({ where: { coverMediaId: mediaId }, select: { visibility: true, isDeleted: true, hiddenAt: true } });
  }
}
