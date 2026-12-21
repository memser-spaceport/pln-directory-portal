import { createZodDto } from '@abitia/zod-dto';
import { z } from 'zod';

/** Body posted by the LabOS connect page to `POST /v1/ai-apps/connect/:uid/approve`: the code the agent displays. */
export const ApproveConnectSchema = z.object({
  userCode: z.string().min(1).max(20),
});

export class ApproveConnectDto extends createZodDto(ApproveConnectSchema) {}
