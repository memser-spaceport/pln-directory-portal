import { createZodDto } from 'nestjs-zod';
import { z } from 'nestjs-zod/z';

// nestjs-zod bundles zod 3.14, which has no `.trim()`; its pipe answers 400 where `@abitia/zod-dto` answers 422.
const CreateTimeRequestSchema = z.object({
  targetMemberUid: z.string().min(1),
  message: z.preprocess((value) => (typeof value === 'string' ? value.trim() : value), z.string().min(1).max(1000)),
});

const CreateTimeRequestResponseSchema = z.object({
  uid: z.string(),
});

export class CreateTimeRequestDto extends createZodDto(CreateTimeRequestSchema) {}
export class CreateTimeRequestResponseDto extends createZodDto(CreateTimeRequestResponseSchema) {}
