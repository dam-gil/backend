import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  ListObjectVersionsCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

/**
 * S3(또는 로컬 s3rver/minio) 접근 래퍼.
 * 클라이언트 직접 업로드용 presigned PUT + 서버측 put/get.
 */
@Injectable()
export class S3Service {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(config: ConfigService) {
    const endpoint = config.get<string>('S3_ENDPOINT');
    this.bucket = config.get<string>('S3_BUCKET') ?? 'triplog-media';
    const accessKeyId = config.get<string>('S3_ACCESS_KEY');
    const secretAccessKey = config.get<string>('S3_SECRET_KEY');
    this.client = new S3Client({
      endpoint,
      region: config.get<string>('S3_REGION') ?? 'us-east-1',
      forcePathStyle: config.get<string>('S3_FORCE_PATH_STYLE') !== 'false',
      // accessKey 미설정 시 credentials 자체를 생략 — SDK 기본 자격증명 체인(EC2 인스턴스
      // 역할/IMDS)이 적용되게 함. 정적 키를 빈 문자열로라도 넘기면 그 체인을 덮어써버림(TR-SRV-001).
      credentials: accessKeyId ? { accessKeyId, secretAccessKey: secretAccessKey ?? '' } : undefined,
    });
  }

  presignPut(key: string, contentType: string, expiresIn = 300): Promise<string> {
    return getSignedUrl(this.client, new PutObjectCommand({ Bucket: this.bucket, Key: key, ContentType: contentType }), {
      expiresIn,
    });
  }

  /**
   * 비공개 버킷 조회용 presigned GET (TR-SRV-001 — publicUrl 은 공개 버킷 가정이라 대체).
   * TR-SRV-005: cacheControl 을 넘기면 `ResponseCacheControl`로 서명에 실려 S3/minio가 응답에
   * 그 Cache-Control 헤더를 그대로 실어줌 — 브라우저가 같은(정확히 동일한) URL을 다시 요청할 때만
   * 캐시 히트(URL 자체가 발급마다 서명이 달라 회전하므로 효과는 그 재요청 창 안에서만 발생).
   */
  presignGet(key: string, expiresIn = 300, cacheControl?: string): Promise<string> {
    return getSignedUrl(
      this.client,
      new GetObjectCommand({ Bucket: this.bucket, Key: key, ResponseCacheControl: cacheControl }),
      { expiresIn },
    );
  }

  async putObject(key: string, body: Buffer, contentType: string): Promise<void> {
    await this.client.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, ContentType: contentType }));
  }

  async getObjectBuffer(key: string): Promise<Buffer> {
    const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    const bytes = await res.Body!.transformToByteArray();
    return Buffer.from(bytes);
  }

  /** 실제 업로드된 객체의 크기/신고 Content-Type 조회(TR-SRV-002 — complete 시점 사후검증용). */
  async headObject(key: string): Promise<{ contentLength: number; contentType: string | undefined }> {
    const res = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
    return { contentLength: res.ContentLength ?? 0, contentType: res.ContentType };
  }

  /** 앞부분 바이트만 조회(TR-SRV-002 — 매직넘버로 실제 포맷 검사, 전체 다운로드 불필요). */
  async getObjectHead(key: string, bytes: number): Promise<Buffer> {
    const res = await this.client.send(
      new GetObjectCommand({ Bucket: this.bucket, Key: key, Range: `bytes=0-${bytes - 1}` }),
    );
    const buf = await res.Body!.transformToByteArray();
    return Buffer.from(buf);
  }

  async deleteObject(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  /**
   * prefix 아래 모든 객체 삭제 (계정 삭제 시 사용자 미디어 하드삭제).
   * ListObjectsV2 로 1000개씩 페이지네이션 → DeleteObjects 로 일괄 삭제.
   * 삭제된 객체 수를 반환.
   */
  async deletePrefix(prefix: string): Promise<number> {
    let deleted = 0;
    let token: string | undefined;
    do {
      const list = await this.client.send(
        new ListObjectsV2Command({ Bucket: this.bucket, Prefix: prefix, ContinuationToken: token }),
      );
      const objects = (list.Contents ?? []).map((o) => ({ Key: o.Key! }));
      if (objects.length) {
        await this.client.send(
          new DeleteObjectsCommand({ Bucket: this.bucket, Delete: { Objects: objects, Quiet: true } }),
        );
        deleted += objects.length;
      }
      token = list.IsTruncated ? list.NextContinuationToken : undefined;
    } while (token);
    return deleted;
  }

  /**
   * prefix 아래 모든 객체의 **모든 버전 + delete marker**까지 영구 삭제(TR-SRV-007 — 계정삭제 purge 전용).
   * 일반 `deletePrefix()`는 버킷에 버저닝이 켜져 있으면 delete marker만 남기고 실제 데이터는
   * noncurrent 버전으로 보존됨(미디어 정리 스크립트의 "실수 삭제 복구" 목적엔 맞는 동작) — 하지만
   * 계정삭제는 프라이버시 요구사항상 완전삭제여야 하므로, VersionId 를 명시해 진짜로 지운다.
   * 버저닝이 꺼져있는 버킷/환경에서도 안전하게 동작(ListObjectVersions 는 버저닝 여부와 무관하게
   * 항상 쓸 수 있고, 버저닝 없으면 VersionId="null" 하나만 옴 — 그대로 지워도 정상적인 완전삭제).
   */
  async deletePrefixAllVersions(prefix: string): Promise<number> {
    let deleted = 0;
    let keyMarker: string | undefined;
    let versionIdMarker: string | undefined;
    do {
      const list = await this.client.send(
        new ListObjectVersionsCommand({
          Bucket: this.bucket,
          Prefix: prefix,
          KeyMarker: keyMarker,
          VersionIdMarker: versionIdMarker,
        }),
      );
      const objects = [...(list.Versions ?? []), ...(list.DeleteMarkers ?? [])].map((v) => ({
        Key: v.Key!,
        VersionId: v.VersionId,
      }));
      if (objects.length) {
        await this.client.send(
          new DeleteObjectsCommand({ Bucket: this.bucket, Delete: { Objects: objects, Quiet: true } }),
        );
        deleted += objects.length;
      }
      keyMarker = list.IsTruncated ? list.NextKeyMarker : undefined;
      versionIdMarker = list.IsTruncated ? list.NextVersionIdMarker : undefined;
    } while (keyMarker);
    return deleted;
  }
}
