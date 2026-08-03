import { ApiProperty } from '@nestjs/swagger';

/** 여러 모듈의 "그냥 삭제됐다"만 알려주는 단순 응답이 전부 같은 모양이라 공유. */
export class DeletedResponseDto {
  @ApiProperty({ example: true })
  deleted!: boolean;
}
