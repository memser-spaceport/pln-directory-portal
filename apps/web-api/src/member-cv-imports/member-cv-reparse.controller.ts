import { BadRequestException, Body, Controller, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  CV_REPARSE_MAX_BATCH,
  CV_REPARSE_MAX_MEMBER_UIDS,
  CvReparseRequestSchema,
  type CvReparseResponse,
} from 'libs/contracts/src/schema/member-cv-reparse';
import { NoCache } from '../decorators/no-cache.decorator';
import { UserTokenValidation } from '../guards/user-token-validation.guard';
import { MemberCvReparseService } from './member-cv-reparse.service';

@ApiTags('Member CV imports - Admin')
@Controller()
export class MemberCvReparseController {
  constructor(private readonly reparse: MemberCvReparseService) {}

  /**
   * LAB-3784, Directory Admins only: reads stored CVs again whose import gave nothing or failed. A dry run unless
   * `dryRun` is `false`, and then the body names its scope: a list of member uids or `"all"`, else 400. One call reads
   * one small batch; repeat it until `remaining` is 0.
   */
  @Post('/v1/admin/cv-imports/reparse')
  @HttpCode(200)
  @NoCache()
  @UseGuards(UserTokenValidation)
  async run(@Req() req: { userEmail?: string }, @Body() body?: unknown): Promise<CvReparseResponse> {
    const requestStart = Date.now();
    const adminUid = await this.reparse.assertDirectoryAdmin(req.userEmail);
    const parsed = CvReparseRequestSchema.safeParse(body ?? {});
    if (!parsed.success) {
      const scope = parsed.error.issues.find((issue) => issue.code === 'custom');
      throw new BadRequestException(
        scope?.message ??
          `dryRun and retryClaimed must be booleans; memberUids "all" or 1 to ${CV_REPARSE_MAX_MEMBER_UIDS} uids; ` +
            `batchSize 1 to ${CV_REPARSE_MAX_BATCH}; no other keys`
      );
    }
    return this.reparse.run(parsed.data, adminUid, requestStart);
  }
}
