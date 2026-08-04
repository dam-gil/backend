import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { S3Service } from '../../integrations/s3/s3.service';
import { MediaProcessor } from './media.processor';
import { CreateUploadDto } from './dto/media.dto';

const EXT: Record<string, string> = {
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

@Injectable()
export class MediaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly s3: S3Service,
    private readonly processor: MediaProcessor,
  ) {}

  /** 1) presigned 업로드 URL 발급 + Media(pending) 생성 */
  async createUploadUrl(userId: bigint, dto: CreateUploadDto) {
    const ext = EXT[dto.mime.toLowerCase()] ?? 'bin';
    // mediaId 를 키에 쓰기 위해 먼저 생성 후 storageKey 확정
    const media = await this.prisma.media.create({
      data: { ownerId: userId, mime: dto.mime, bytes: BigInt(dto.bytes), status: 'pending', storageKey: '' },
    });
    const storageKey = `media/${userId}/${media.id}/original.${ext}`;
    await this.prisma.media.update({ where: { id: media.id }, data: { storageKey } });
    const uploadUrl = await this.s3.presignPut(storageKey, dto.mime);
    return { mediaId: media.id.toString(), storageKey, uploadUrl, expiresIn: 300 };
  }

  /** 2) 업로드 완료 통지 → 인코딩/썸네일 처리 트리거 */
  async complete(userId: bigint, mediaId: bigint) {
    const media = await this.prisma.media.findUnique({ where: { id: mediaId } });
    if (!media) throw new NotFoundException({ code: 'NOT_FOUND', message: '미디어를 찾을 수 없음' });
    if (media.ownerId !== userId) throw new ForbiddenException({ code: 'FORBIDDEN', message: '권한 없음' });
    if (media.status !== 'pending') {
      throw new BadRequestException({ code: 'INVALID_STATE', message: `이미 처리됨(${media.status})` });
    }
    await this.prisma.media.update({ where: { id: mediaId }, data: { status: 'encoding' } });

    // 로컬: 인라인 비동기 처리(Redis 없음). 운영: BullMQ 큐잉으로 교체(§11.7).
    void this.processor.process(mediaId);

    return { mediaId: mediaId.toString(), status: 'encoding' };
  }

  /** 3) 상태/재생 URL 조회 — 버킷이 비공개라 presigned GET 으로 발급(TR-SRV-001). */
  async get(userId: bigint, mediaId: bigint) {
    const media = await this.prisma.media.findUnique({ where: { id: mediaId } });
    if (!media) throw new NotFoundException({ code: 'NOT_FOUND', message: '미디어를 찾을 수 없음' });
    if (media.ownerId !== userId) throw new ForbiddenException({ code: 'FORBIDDEN', message: '권한 없음' });
    return {
      id: media.id.toString(),
      status: media.status,
      mime: media.mime,
      durationSec: media.durationSec,
      url: media.status === 'ready' ? await this.s3.presignGet(media.storageKey) : null,
      thumbUrl: media.thumbKey ? await this.s3.presignGet(media.thumbKey) : null,
    };
  }
}
