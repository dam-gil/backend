import { Injectable, Logger } from '@nestjs/common';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ffmpeg from 'fluent-ffmpeg';
import sharp from 'sharp';
import { PrismaService } from '../../prisma/prisma.service';
import { S3Service } from '../../integrations/s3/s3.service';

// 숏폼 영상 허용 길이(초) — 3~5초 기준 + 여유 (docs/04 §11.7)
const MIN_SEC = 1;
const MAX_SEC = 8;

// 사진 다중 사이즈(TR-SRV-003) — 원본은 무변경 유지, 아래 3개만 storageKey 기반으로 파생 생성.
const PHOTO_SIZES: Record<string, number> = {
  thumb: 200,
  list: 480,
  detail: 1080,
};

@Injectable()
export class MediaProcessor {
  private readonly logger = new Logger(MediaProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly s3: S3Service,
  ) {}

  /**
   * 업로드 완료된 원본을 인코딩/썸네일 처리 → ready.
   * 현재는 로컬·운영 모두 인라인 호출(BullMQ 워커 전환은 TR-BE-004 후속 과제로 분리).
   * 절대 throw 하지 않음 — 실패 시 status=failed 로 기록.
   */
  async process(mediaId: bigint): Promise<void> {
    const media = await this.prisma.media.findUnique({ where: { id: mediaId } });
    if (!media) return;

    const dir = await mkdtemp(join(tmpdir(), 'triplog-media-'));
    try {
      const buf = await this.s3.getObjectBuffer(media.storageKey);
      const inPath = join(dir, 'in');
      await writeFile(inPath, buf);

      const isVideo = (media.mime ?? '').startsWith('video/');
      const base = media.storageKey.replace(/\/original\.[^/]+$/, '');

      if (isVideo) {
        const duration = await this.probeDuration(inPath);
        if (duration < MIN_SEC || duration > MAX_SEC) {
          await this.fail(mediaId, `영상 길이 ${duration.toFixed(1)}s (허용 ${MIN_SEC}~${MAX_SEC}s)`);
          return;
        }
        const outPath = join(dir, 'out.mp4');
        const thumbPath = join(dir, 'thumb.jpg');
        await this.transcode(inPath, outPath);
        await this.videoThumbnail(inPath, dir, 'thumb.jpg');

        const outKey = `${base}/play.mp4`;
        const thumbKey = `${base}/thumb.jpg`;
        await this.s3.putObject(outKey, await readFile(outPath), 'video/mp4');
        await this.s3.putObject(thumbKey, await readFile(thumbPath), 'image/jpeg');

        await this.prisma.media.update({
          where: { id: mediaId },
          data: { status: 'ready', storageKey: outKey, thumbKey, durationSec: Math.round(duration) },
        });
        this.logger.log(`media ${mediaId} ready (video ${duration.toFixed(1)}s)`);
      } else {
        // 사진: 원본(storageKey)은 무변경(TR-SRV-001/002 경로 그대로) — thumb/list/detail 3 사이즈만 파생.
        for (const [name, width] of Object.entries(PHOTO_SIZES)) {
          const outPath = join(dir, `${name}.jpg`);
          await sharp(buf)
            .resize({ width, withoutEnlargement: true, fit: 'inside' })
            .jpeg({ quality: 82 })
            .toFile(outPath);
          await this.s3.putObject(`${base}/${name}.jpg`, await readFile(outPath), 'image/jpeg');
        }
        await this.prisma.media.update({
          where: { id: mediaId },
          data: { status: 'ready', thumbKey: `${base}/thumb.jpg` },
        });
        this.logger.log(`media ${mediaId} ready (photo, 3 sizes)`);
      }
    } catch (e) {
      await this.fail(mediaId, (e as Error).message);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  private async fail(mediaId: bigint, reason: string) {
    this.logger.warn(`media ${mediaId} failed: ${reason}`);
    await this.prisma.media.update({ where: { id: mediaId }, data: { status: 'failed' } }).catch(() => undefined);
  }

  private probeDuration(inPath: string): Promise<number> {
    return new Promise((resolve, reject) => {
      ffmpeg.ffprobe(inPath, (err, data) => {
        if (err) return reject(err);
        resolve(Number(data.format?.duration ?? 0));
      });
    });
  }

  private transcode(inPath: string, outPath: string): Promise<void> {
    return new Promise((resolve, reject) => {
      ffmpeg(inPath)
        .outputOptions(['-c:v libx264', '-preset veryfast', '-c:a aac', '-movflags +faststart', '-pix_fmt yuv420p'])
        .on('end', () => resolve())
        .on('error', reject)
        .save(outPath);
    });
  }

  /** 영상 대표 프레임 추출(TR-SRV-004) — 정지 이미지엔 쓰지 않음(사진은 위 sharp 경로 사용). */
  private videoThumbnail(inPath: string, folder: string, filename: string): Promise<void> {
    return new Promise((resolve, reject) => {
      ffmpeg(inPath)
        .on('end', () => resolve())
        .on('error', reject)
        .screenshots({ timestamps: ['50%'], filename, folder, size: '360x?' });
    });
  }
}
