import { Injectable, Logger } from '@nestjs/common';
import { IntroRequestTelegram } from '../intro-requests/intro-request-telegram';
import { escapeTelegramHtml } from '../utils/telegram/escape-telegram-html';
import { webUiBase } from './job-openings-url';

export const JOB_SUBMISSION_ALERT_FAILED = 'Job submission alert not sent';

export type JobSubmissionAlertInput = { teamUid: string; teamName: string; title: string };

/** LAB-3603 R10: the team's In review view. The team page checks access, so the link shows nothing private. */
export function inReviewLink(teamUid: string): string {
  return `${webUiBase()}/teams/${encodeURIComponent(teamUid)}?jobs=in-review`;
}

/** The alert text. Only the role title and the team: no author and no member data. */
export function jobSubmissionAlertText(input: JobSubmissionAlertInput): string {
  return [
    `New job in review: <b>${escapeTelegramHtml(input.title)}</b> · ${escapeTelegramHtml(input.teamName)}`,
    `Review: ${escapeTelegramHtml(inReviewLink(input.teamUid))}`,
  ].join('\n');
}

/**
 * LAB-3603 R10: one Telegram Asks post for each new submission. It uses the existing Asks transport and its
 * existing settings. Best effort: a failed send is logged and never fails the submission.
 */
@Injectable()
export class JobSubmissionTelegramAlert {
  private readonly logger = new Logger(JobSubmissionTelegramAlert.name);

  constructor(private readonly telegram: IntroRequestTelegram) {}

  async notifyNewSubmission(input: JobSubmissionAlertInput): Promise<void> {
    try {
      await this.telegram.send(jobSubmissionAlertText(input));
    } catch {
      // A fixed message: the error text can hold transport details, so it is not logged.
      this.logger.warn(JOB_SUBMISSION_ALERT_FAILED);
    }
  }
}
