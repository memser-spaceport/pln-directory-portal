import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { errorText, maybeSent } from '../activation-emails/activation-email.service';
import { PrismaService } from '../shared/prisma.service';
import { AwsService } from '../utils/aws/aws.service';
import { DEFAULT_MEMBER_SERVICES_EMAIL, defaultMemberServicesFrom } from '../utils/email/member-services-from';
import { maskEmail } from '../utils/mask-email';
import { CALENDAR_EMAIL_FAILED_RUNS, CALENDAR_EMAIL_SEND_ATTEMPTS } from './pl-event-calendar-notifications.constants';

/** A FAILED row that freed its key keeps it as `<key>#failed:<row uid>`. */
export const FAILED_KEY_MARK = '#failed:';

type Db = Prisma.TransactionClient;

/** SENT; PREVIEW (`IS_EMAIL_ENABLED` off); FAILED (SES surely did not take it); CLAIMED (SES may have it). */
export type CalendarEmailSendStatus = 'SENT' | 'PREVIEW' | 'FAILED' | 'CLAIMED';

export type CalendarEmailToSend = {
  memberUid: string;
  to: string;
  /** The signed stop token for every calendar email (`issueCalendarEmailStopToken`, scope `all`), for List-Unsubscribe. */
  token: string;
  subject: string;
  html: string;
  text: string;
};

/**
 * Sends each calendar email at most once (LAB-3751), whatever its cadence: the caller claims a row for the member and
 * a `sendKey` inside its own transaction, and calls `send` after the commit.
 *
 * `sendKey` is `<kind>:<period or change>` (`instant:<event>:<change>`, `combined:<UTC hour>`, `weekly:2027-W09`): two calls
 * with the same member and key are the same email, and only the first claims it. A row left CLAIMED (a pod that stopped
 * after the commit, or an SES answer that may mean it was taken) counts as sent and is never sent again. Only an error
 * SES surely did not take (`maybeSent` false: no connection, a 4xx) is tried again, and after the last try the row is
 * FAILED, its key freed for a later run (up to `CALENDAR_EMAIL_FAILED_RUNS`) and the caller's `release` reopens what
 * it carried.
 */
@Injectable()
export class PLEventCalendarEmailSender {
  private readonly logger = new Logger(PLEventCalendarEmailSender.name);

  constructor(private readonly prisma: PrismaService, private readonly aws: AwsService) {}

  /** Whether `send` calls SES; off it writes a local preview file (`IS_EMAIL_ENABLED`, as for activation emails). */
  sending(): boolean {
    return this.aws.isEmailServiceEnabled();
  }

  /**
   * In the caller's transaction: the row for this member and key, or null when that email was claimed before.
   * `createMany` with `skipDuplicates` is `INSERT ... ON CONFLICT DO NOTHING`, so a second run never fails the
   * transaction on the unique key.
   */
  async claim(
    tx: Db,
    claim: { uid: string; memberUid: string; sendKey: string; events: number; now: Date }
  ): Promise<string | null> {
    const { count } = await tx.pLEventCalendarEmail.createMany({
      data: [
        {
          uid: claim.uid,
          memberUid: claim.memberUid,
          sendKey: claim.sendKey,
          status: 'CLAIMED',
          events: claim.events,
          createdAt: claim.now,
        },
      ],
      skipDuplicates: true,
    });
    return count ? claim.uid : null;
  }

  /** Sends one claimed email and records how it went. `release` runs in the FAILED row's transaction. */
  async send(
    rowUid: string,
    email: CalendarEmailToSend,
    release: (tx: Db, rowUid: string) => Promise<void>
  ): Promise<CalendarEmailSendStatus> {
    if (!this.sending()) {
      this.preview(email);
      await this.record(rowUid, { status: 'PREVIEW', sentAt: new Date() });
      return 'PREVIEW';
    }
    let lastError: unknown;
    for (let attempt = 1; attempt <= CALENDAR_EMAIL_SEND_ATTEMPTS; attempt += 1) {
      try {
        const answer = await this.aws.sendHtmlEmail({
          from: defaultMemberServicesFrom(DEFAULT_MEMBER_SERVICES_EMAIL),
          to: [email.to],
          subject: email.subject,
          html: email.html,
          text: email.text,
          // The SDK must not repeat a call SES may have taken: only this loop retries, and only when it did not.
          maxRetries: 0,
          headers: {
            'List-Unsubscribe': `<${apiBase()}/v1/calendar-update-emails/stop?token=${encodeURIComponent(
              email.token
            )}>`,
            'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
          },
        });
        await this.record(rowUid, { status: 'SENT', sentAt: new Date(), sesMessageId: answer?.MessageId ?? null });
        return 'SENT';
      } catch (error) {
        lastError = error;
        if (maybeSent(error)) {
          this.logger.error(
            `Calendar email to member ${email.memberUid}: SES may have it (${errorText(error)}); kept as claimed`
          );
          await this.record(rowUid, { error: errorText(error) });
          return 'CLAIMED';
        }
        if (attempt < CALENDAR_EMAIL_SEND_ATTEMPTS) await this.pause(attempt * 1000);
      }
    }
    this.logger.error(`Calendar email to member ${email.memberUid} failed: ${errorText(lastError)}`);
    await this.prisma.$transaction(async (tx) => {
      const row = await tx.pLEventCalendarEmail.findUnique({
        where: { uid: rowUid },
        select: { memberUid: true, sendKey: true },
      });
      // The key is freed so a later run can try again, up to CALENDAR_EMAIL_FAILED_RUNS runs: an address SES keeps
      // refusing is not tried every minute. After that the key stays taken; the weekly email still carries the items.
      const failedBefore = row
        ? await tx.pLEventCalendarEmail.count({
            where: { memberUid: row.memberUid, sendKey: { startsWith: `${row.sendKey}${FAILED_KEY_MARK}` } },
          })
        : CALENDAR_EMAIL_FAILED_RUNS;
      const freeKey = !!row && failedBefore + 1 < CALENDAR_EMAIL_FAILED_RUNS;
      await tx.pLEventCalendarEmail.updateMany({
        where: { uid: rowUid },
        data: {
          status: 'FAILED',
          error: errorText(lastError),
          ...(freeKey ? { sendKey: `${row!.sendKey}${FAILED_KEY_MARK}${rowUid}` } : {}),
        },
      });
      await release(tx, rowUid);
    });
    return 'FAILED';
  }

  /** The List-Unsubscribe base; sending without it would mail a stop header that goes nowhere. */
  assertReady(): void {
    if (this.sending() && !apiBase()) {
      throw new Error('WEB_API_BASE_URL is not set; calendar email aborted (no List-Unsubscribe URL)');
    }
  }

  private async record(rowUid: string, data: Prisma.PLEventCalendarEmailUpdateManyMutationInput): Promise<void> {
    try {
      await this.prisma.pLEventCalendarEmail.updateMany({ where: { uid: rowUid }, data });
    } catch (error) {
      // The email went (or not) all the same; a CLAIMED row is never sent again.
      this.logger.error(`Calendar email row ${rowUid} not updated: ${errorText(error)}`);
    }
  }

  /** Waits between two tries; a method so a spec can skip the wait. */
  protected pause(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private preview(email: CalendarEmailToSend): void {
    try {
      const file = path.join(os.tmpdir(), `calendar-email-${email.memberUid}-${Date.now()}.html`);
      fs.writeFileSync(file, email.html, 'utf-8');
      this.logger.log(
        'info',
        `Calendar email preview (IS_EMAIL_ENABLED is not true) to ${maskEmail(email.to)}: file://${file}`
      );
    } catch (error) {
      this.logger.error(`Failed to write calendar email preview: ${errorText(error)}`);
    }
  }
}

function apiBase(): string {
  return (process.env.WEB_API_BASE_URL || '').replace(/\/+$/, '');
}
