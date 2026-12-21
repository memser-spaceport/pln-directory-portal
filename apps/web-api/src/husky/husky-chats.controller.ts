import { ZodValidationPipe } from '@abitia/zod-dto';
import { Throttle } from '@nestjs/throttler';
import { Body, Controller, Delete, Param, Post, Req, Res, UseGuards } from '@nestjs/common';
import { HuskyService } from './husky.service';
import { HuskyChatDto, HuskyFeedbackDto } from '../../../../libs/contracts/src/schema/husky-chat';
import { Response } from 'express';
import { HuskyAiService } from './husky-ai.service';
import { OptionalUserTokenCheckGuard } from '../guards/user-token-check.guard';
import { UserAccessTokenValidateGuard } from '../guards/user-access-token-validate.guard';

@Controller()
export class HuskyChatsController {
  constructor(private huskyService: HuskyService, private huskyAiService: HuskyAiService) {}

  // 10 requests per 60 seconds per client; the global throttler guard enforces it.
  @Throttle(10, 60)
  @UseGuards(OptionalUserTokenCheckGuard)
  @Post('v1/husky/chat/contextual-tools')
  async huskyChatAssistantTools(@Body(new ZodValidationPipe()) body: HuskyChatDto, @Res() res: Response, @Req() req) {
    const stream = await this.huskyAiService.createContextualToolsResponse({ ...body }, !!req.userEmail, req.userEmail);
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Transfer-Encoding', 'chunked');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    try {
      await stream.pipeTo(
        new WritableStream({
          write(chunk) {
            res.write(chunk);
          },
          close() {
            res.end();
          },
        })
      );
    } catch (error) {
      // Headers (and possibly part of the answer) are already on the wire, so an
      // error response is impossible; aborting the connection lets the client
      // detect the failure instead of receiving a truncated JSON body.
      res.destroy(error);
    }
  }

  @UseGuards(UserAccessTokenValidateGuard)
  @Post('v1/husky/chat/feedback')
  async huskyChatFeedback(@Body() body: HuskyFeedbackDto, @Req() req) {
    await this.huskyService.addHuskyFeedback({ ...body, email: req.userEmail ?? body.email }, req.userEmail);
  }

  @UseGuards(UserAccessTokenValidateGuard)
  @Delete('v1/husky/chat/feedback/:questionId')
  async removeHuskyChatFeedback(@Param('questionId') questionId: string, @Req() req) {
    await this.huskyService.removeHuskyFeedback(questionId, req.userEmail);
  }
}
