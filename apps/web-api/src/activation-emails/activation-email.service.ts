import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { emailShell, FOOTER_REASON, MANAGE_PREFERENCES_TEXT, UNSUBSCRIBE_TEXT } from '../job-match/emails/email-layout';
import { webUiBase } from '../job-openings/job-openings-url';
import { AnalyticsService } from '../analytics/service/analytics.service';
import { PrismaService } from '../shared/prisma.service';
import { ANALYTICS_EVENTS } from '../utils/constants';
import { AwsService } from '../utils/aws/aws.service';
import { DEFAULT_MEMBER_SERVICES_EMAIL, defaultMemberServicesFrom } from '../utils/email/member-services-from';
import { maskEmail, redactEmails } from '../utils/mask-email';
import { hasActivationEmailTokenSecret, issueActivationEmailStopToken } from './activation-email-token.util';
import {
  ACTIVATION_EMAIL_GAP_DAYS,
  F1_REPEAT_DAYS,
  GAP_EXEMPT_KINDS,
  J3_REPEAT_DAYS,
  M1_REPEAT_DAYS,
  TEAM_UPDATE_REPEAT_DAYS,
  TEAM_MEMBER_FALLBACK_KINDS,
  TEAM_MEMBER_FALLBACK_REPEAT_DAYS,
  ACTIVATION_EMAIL_UTM,
  DAY_MS,
  PROFILE_UPDATE_PAUSE_DAYS,
  isActivationEmailDryRun,
  utcDateWindowStart,
  type ActivationEmailKind,
} from './activation-emails.constants';

const LABOS_COPIED_KINDS: readonly ActivationEmailKind[] = ['team-viewers', 'member-viewers', 'team-update'];

/** A copy of an F1, M1 or "update your team" send, when `LABOS_EMAIL` is set and it is not the recipient. J3 is not copied. */
function labosBcc(to: string, kind: ActivationEmailKind): string[] {
  if (!LABOS_COPIED_KINDS.includes(kind)) return [];
  const email = process.env.LABOS_EMAIL?.trim();
  if (!email || email.toLowerCase() === to.toLowerCase()) return [];
  return [email];
}

export type ActivationEmailSkipReason =
  | 'no-email'
  | 'opted-out'
  | 'came-back'
  | 'profile-updated'
  | 'cap'
  | 'service-account';

export type ActivationEmailResult =
  | { status: 'sent' }
  | { status: 'skipped'; reason: ActivationEmailSkipReason }
  /**
   * `reason: 'send-unconfirmed'` (the Candidates launch only): SES may have sent it and the claim is kept, so a rerun does
   * not send twice. Left out for every other failure: the claim is released and a rerun tries again.
   */
  | { status: 'failed'; reason?: 'send-unconfirmed' }
  /** `ACTIVATION_EMAIL_DRY_RUN` on: logged only. */
  | { status: 'dry-run' }
  /** `IS_EMAIL_ENABLED` off: rendered to a local preview file only. */
  | { status: 'preview' };

export interface ActivationEmailInput {
  memberUid: string;
  kind: ActivationEmailKind;
  /**
   * The caller's inactivity cut-off: a member seen at or after it has come back and is skipped. Null: no came-back
   * check (F1 with `ACTIVATION_F1_INACTIVE_DAYS` unset, LAB-3504).
   */
  notSeenSince: Date | null;
  /** The email asks for a profile update: skipped for 90 days after the member's (or `teamUid`'s) last one. */
  profilePrompt: boolean;
  /** The team the email is about (F1, "update your team", T2). */
  teamUid?: string | null;
  /** The member the email is about (T3, LAB-3626), recorded with the send. They are never told. */
  aboutMemberUid?: string | null;
  subject: string;
  preheader: string;
  /**
   * The email's own rows (`row(...)` helpers of `email-layout.ts`). The service wraps them in `emailShell` with the
   * activation footer, so every activation email ends with the same sign-off and stop link.
   */
  html: (stopUrl: string) => string;
  /** The plain-text body; the service appends the footer text with the stop link. */
  text: (stopUrl: string) => string;
  /** The email has text in weight 700 and loads Inter 700 for it (no email since "update your team" went to 600, LAB-3661). */
  interBold?: boolean;
  /** The logo at the left, over left-aligned text (`emailShell`'s `logoAlign`; "update your team" only, LAB-3661). */
  logoAlign?: 'left';
  /** The rows show another picture on a phone (`emailShell`'s `phoneSwap`; the Candidates launch only, LAB-3728). */
  phoneSwap?: boolean;
  /** The footer has no "You received this email because..." line, in both versions (the Candidates launch only, LAB-3725). */
  hideFooterReason?: boolean;
  /** Extra PostHog properties for `activation-email-sent` (F1: viewerCount, investorCount, missing). */
  trackProperties?: Record<string, string | number | boolean | string[] | null>;
}

type Mode = 'dry-run' | 'preview' | 'send';

type Recipient = { uid: string; email: string };

/**
 * The one way to send an activation email (LAB-3399, rules from LAB-3506). Checks, in order, right before the
 * send: an email to send to, the member's preference, came back since `notSeenSince`, the 90-day pause after a
 * profile update (profile prompts only), then the cap (LAB-3566): the 7-day gap across every kind (not for
 * `GAP_EXEMPT_KINDS`) and the email's own repeat window, claimed under a per-member lock before SES is called and
 * released again when SES fails.
 *
 * `ACTIVATION_EMAIL_DRY_RUN` (on unless `false`) only logs; `IS_EMAIL_ENABLED` off only writes a preview. Neither
 * claims the slot. Without `ACTIVATION_EMAIL_TOKEN_SECRET` anything but a dry run throws: no email goes out
 * without a working stop link.
 */
@Injectable()
export class ActivationEmailService {
  private readonly logger = new Logger(ActivationEmailService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly awsService: AwsService,
    private readonly analytics: AnalyticsService
  ) {}

  async send(input: ActivationEmailInput, now = new Date()): Promise<ActivationEmailResult> {
    const mode = this.mode();
    if (mode !== 'dry-run' && !hasActivationEmailTokenSecret()) {
      throw new Error('ACTIVATION_EMAIL_TOKEN_SECRET is not set; activation email aborted');
    }
    if (mode === 'send' && !apiBase()) {
      throw new Error('WEB_API_BASE_URL is not set; activation email aborted (no List-Unsubscribe URL)');
    }

    const checked = await this.check(input, now);
    if ('skip' in checked) return this.skipped(input, checked.skip);
    const recipient = checked.recipient;

    if (mode !== 'send') {
      // Read-only: a dry run or a preview never claims the slot.
      if (await this.capped(this.prisma, input, now)) return this.skipped(input, 'cap');
    }
    if (mode === 'dry-run') {
      this.logger.log(
        `DRY RUN would send activation email ${input.kind} to member ${input.memberUid}${
          input.teamUid ? ` about team ${input.teamUid}` : ''
        }: "${input.subject}"`
      );
      return { status: 'dry-run' };
    }

    const token = issueActivationEmailStopToken(input.memberUid, recipient.email, now.getTime());
    const stopUrl = activationStopUrlForToken(token);
    const email = renderActivationEmail(input, stopUrl);

    if (mode === 'preview') {
      this.preview(email, recipient, input.kind);
      return { status: 'preview' };
    }

    const claimUid = await this.claim(input, now);
    if (!claimUid) return this.skipped(input, 'cap');
    try {
      await this.awsService.sendHtmlEmail({
        from: defaultMemberServicesFrom(DEFAULT_MEMBER_SERVICES_EMAIL),
        to: [recipient.email],
        bcc: labosBcc(recipient.email, input.kind),
        ...(input.kind === 'candidates-launch' ? { maxRetries: 0 } : {}),
        subject: email.subject,
        html: email.html,
        text: email.text,
        headers: {
          'List-Unsubscribe': `<${apiBase()}/v1/activation-emails/stop?token=${encodeURIComponent(token)}>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        },
      });
    } catch (error) {
      this.logger.error(`activation email ${input.kind} to member ${input.memberUid} failed: ${errorText(error)}`);
      if (input.kind === 'candidates-launch' && maybeSent(error)) {
        this.logger.error(
          `activation email ${input.kind} to member ${input.memberUid}: SES may have sent it; claim ${claimUid} kept`
        );
        return { status: 'failed', reason: 'send-unconfirmed' };
      }
      await this.prisma.activationEmailSend.deleteMany({ where: { uid: claimUid } }).catch((deleteError) => {
        this.logger.error(`could not release activation email claim ${claimUid}: ${errorText(deleteError)}`);
      });
      return { status: 'failed' };
    }
    this.trackSent(input);
    return { status: 'sent' };
  }

  /**
   * Read-only: why `send` would skip this email now, null when it would go out. For a run that only lists who would get
   * the email (LAB-3598). Sends, records and claims nothing.
   */
  async skipReason(input: ActivationEmailInput, now = new Date()): Promise<ActivationEmailSkipReason | null> {
    const checked = await this.check(input, now);
    if ('skip' in checked) return checked.skip;
    return (await this.capped(this.prisma, input, now)) ? 'cap' : null;
  }

  /** `activation-email-sent` in PostHog (LAB-3504 goal metric). Fire-and-forget: a failure is only logged. */
  private trackSent(input: ActivationEmailInput): void {
    const fail = (error: unknown) =>
      this.logger.error(`analytics event ${ANALYTICS_EVENTS.ACTIVATION_EMAILS.SENT} failed: ${errorText(error)}`);
    try {
      Promise.resolve(
        this.analytics.trackEvent({
          name: ANALYTICS_EVENTS.ACTIVATION_EMAILS.SENT,
          distinctId: input.memberUid,
          properties: { ...input.trackProperties, kind: input.kind, teamUid: input.teamUid ?? null },
        })
      ).catch(fail);
    } catch (error) {
      fail(error);
    }
  }

  private mode(): Mode {
    if (isActivationEmailDryRun(process.env.ACTIVATION_EMAIL_DRY_RUN)) return 'dry-run';
    return this.awsService.isEmailServiceEnabled() ? 'send' : 'preview';
  }

  /** The send rules before the cap; the recipient when none of them skips the email. */
  private async check(
    input: ActivationEmailInput,
    now: Date
  ): Promise<{ skip: ActivationEmailSkipReason } | { recipient: Recipient }> {
    const member = await this.prisma.member.findUnique({
      where: { uid: input.memberUid },
      select: {
        email: true,
        hasInactiveEmail: true,
        isServiceAccount: true,
        deletedAt: true,
        activity: { select: { lastSeenAt: true, profileUpdatedAt: true } },
        notificationSetting: { select: { activationEmailsEnabled: true } },
      },
    });
    if (!member || !member.email || member.hasInactiveEmail || member.deletedAt) return { skip: 'no-email' };
    if (member.isServiceAccount) return { skip: 'service-account' };
    if (member.notificationSetting?.activationEmailsEnabled === false) return { skip: 'opted-out' };
    const lastSeenAt = member.activity?.lastSeenAt;
    if (input.notSeenSince && lastSeenAt && lastSeenAt.getTime() >= input.notSeenSince.getTime()) {
      return { skip: 'came-back' };
    }
    if (input.profilePrompt) {
      const pauseFrom = now.getTime() - PROFILE_UPDATE_PAUSE_DAYS * DAY_MS;
      const memberUpdatedAt = member.activity?.profileUpdatedAt;
      if (memberUpdatedAt && memberUpdatedAt.getTime() > pauseFrom) return { skip: 'profile-updated' };
      if (input.teamUid) {
        const team = await this.prisma.teamActivity.findUnique({
          where: { teamUid: input.teamUid },
          select: { profileUpdatedAt: true },
        });
        if (team?.profileUpdatedAt && team.profileUpdatedAt.getTime() > pauseFrom) return { skip: 'profile-updated' };
      }
    }
    return { recipient: { uid: input.memberUid, email: member.email } };
  }

  /**
   * Capped by either rule (LAB-3566):
   * - the gap: any activation email to this member, of any kind, on today's UTC date or the 6 before it; not checked for
   *   `GAP_EXEMPT_KINDS`;
   * - the email's own repeat window: M1 and J3 to this member in the last 30 UTC dates, "update your team" in the last 14
   *   UTC dates, whatever the team; F1 about the same team to this member in the last 14 days (a send about another team
   *   does not block F1); T2 about the same team, or T3 about the same viewed member, to this member, ever; and any T2
   *   or T3 to this member in the last 30 UTC dates (`TEAM_MEMBER_FALLBACK_REPEAT_DAYS`, LAB-3624); the Candidates launch
   *   to this member, ever (LAB-3728).
   */
  private async capped(
    db: Pick<PrismaService, 'activationEmailSend'>,
    input: ActivationEmailInput,
    now: Date
  ): Promise<boolean> {
    const repeat = repeatWhere(input, now);
    const gap = GAP_EXEMPT_KINDS.includes(input.kind)
      ? null
      : { sentAt: { gte: utcDateWindowStart(now, ACTIVATION_EMAIL_GAP_DAYS) } };
    const recent = await db.activationEmailSend.findFirst({
      where: {
        memberUid: input.memberUid,
        OR: [...(gap ? [gap] : []), ...(repeat ? [repeat] : [])],
      },
      select: { uid: true },
    });
    return Boolean(recent);
  }

  /**
   * Checks the cap and records the send in one transaction under a per-member advisory lock, so two senders
   * cannot both claim. Returns the new row's uid, or null when the member is capped.
   */
  private async claim(input: ActivationEmailInput, now: Date): Promise<string | null> {
    return this.prisma.$transaction(async (tx) => {
      // Held until the transaction ends; a second sender for the same member waits here, then sees this row.
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`activation-email:${input.memberUid}`}))::text`;
      if (await this.capped(tx, input, now)) return null;
      const row = await tx.activationEmailSend.create({
        data: {
          memberUid: input.memberUid,
          kind: input.kind,
          teamUid: input.teamUid ?? null,
          aboutMemberUid: input.aboutMemberUid ?? null,
          sentAt: now,
        },
        select: { uid: true },
      });
      return row.uid;
    });
  }

  private skipped(input: ActivationEmailInput, reason: ActivationEmailSkipReason): ActivationEmailResult {
    this.logger.log(`activation email ${input.kind} to member ${input.memberUid} skipped: ${reason}`);
    return { status: 'skipped', reason };
  }

  private preview(email: RenderedActivationEmail, recipient: Recipient, kind: ActivationEmailKind) {
    try {
      const previewPath = path.join(os.tmpdir(), `activation-email-${kind}-${recipient.uid}-${Date.now()}.html`);
      fs.writeFileSync(previewPath, email.html, 'utf-8');
      this.logger.log(
        '\n────── EMAIL PREVIEW (IS_EMAIL_ENABLED is not true) ──────\n' +
          `  To:       ${maskEmail(recipient.email)}\n` +
          `  Subject:  ${email.subject}\n` +
          `  Preview:  file://${previewPath}\n` +
          '─────────────────────────────────────────────────────────'
      );
    } catch (error) {
      this.logger.error(`Failed to write email preview: ${errorText(error)}`);
    }
  }
}

export type RenderedActivationEmail = { subject: string; html: string; text: string };

/** The full email: the caller's rows in the shell with the activation footer, and the text with its footer. */
/** The footer's Unsubscribe link for a signed stop token. */
export function activationStopUrlForToken(token: string): string {
  return `${webUiBase()}/settings/email/stop?token=${encodeURIComponent(token)}&${ACTIVATION_EMAIL_UTM}`;
}

/** The footer's Unsubscribe link in a rendered QA preview with no recipient or no token secret: no real token. */
export function activationPreviewStopUrl(): string {
  return `${webUiBase()}/settings/email/stop?token=preview&${ACTIVATION_EMAIL_UTM}`;
}

/** The footer's Unsubscribe link: a signed stop token for that member and the address the email goes to. */
export function activationStopUrl(memberUid: string, recipientEmail: string | null, now = Date.now()): string {
  return activationStopUrlForToken(issueActivationEmailStopToken(memberUid, recipientEmail, now));
}

export function renderActivationEmail(input: ActivationEmailInput, stopUrl: string): RenderedActivationEmail {
  return {
    subject: input.subject,
    html: emailShell({
      title: input.subject,
      preheader: input.preheader,
      rawRows: [input.html(stopUrl)],
      interBold: input.interBold,
      logoAlign: input.logoAlign,
      phoneSwap: input.phoneSwap,
      hideFooterReason: input.hideFooterReason,
      stopUrl,
      activationPreferencesUrl: activationPreferencesUrl(),
    }),
    text: `${input.text(stopUrl).trimEnd()}\n\n${activationTextFooter(stopUrl, input.hideFooterReason)}\n`,
  };
}

export function activationTextFooter(stopUrl: string, hideReason = false): string {
  const reason = hideReason ? '' : `${FOOTER_REASON}\n`;
  return `Cheers,\nThe LabOS Team\n\n${reason}${MANAGE_PREFERENCES_TEXT}: ${activationPreferencesUrl()}\n${UNSUBSCRIBE_TEXT}: ${stopUrl}`;
}

/** The footer's "Manage preferences": the email settings page (LAB-3504). */
export function activationPreferencesUrl(): string {
  return `${webUiBase()}/settings/email?${ACTIVATION_EMAIL_UTM}`;
}

/** The send of the same email inside its own repeat window (LAB-3566); null for F1 with no team. */
function repeatWhere(input: ActivationEmailInput, now: Date): Prisma.ActivationEmailSendWhereInput | null {
  switch (input.kind) {
    case 'team-viewers':
      if (!input.teamUid) return null;
      return {
        kind: 'team-viewers',
        teamUid: input.teamUid,
        sentAt: { gt: new Date(now.getTime() - F1_REPEAT_DAYS * DAY_MS) },
      };
    case 'new-roles':
      return { kind: 'new-roles', sentAt: { gte: utcDateWindowStart(now, J3_REPEAT_DAYS) } };
    case 'member-viewers':
      return { kind: 'member-viewers', sentAt: { gte: utcDateWindowStart(now, M1_REPEAT_DAYS) } };
    case 'team-update':
      // Per lead, not per team: two teams taking turns would fill every week and keep M1 and J3 behind the gap.
      return { kind: 'team-update', sentAt: { gte: utcDateWindowStart(now, TEAM_UPDATE_REPEAT_DAYS) } };
    case 'viewed-team':
      // Once per viewer and team, ever (LAB-3625); with no team, any earlier T2 blocks. Plus the T2/T3 window.
      return { OR: [{ kind: 'viewed-team', teamUid: input.teamUid ?? undefined }, ...fallbackWindow(now)] };
    case 'viewed-member':
      // Once per viewer and viewed member, ever; with no viewed member, any earlier T3 blocks. Plus the T2/T3 window.
      return {
        OR: [{ kind: 'viewed-member', aboutMemberUid: input.aboutMemberUid ?? undefined }, ...fallbackWindow(now)],
      };
    case 'candidates-launch':
      // Once per member, ever (LAB-3728): the row of the first send is the record, whatever the run.
      return { kind: 'candidates-launch' };
  }
}

/** A T2 or T3 to the member in the last `TEAM_MEMBER_FALLBACK_REPEAT_DAYS` UTC dates, whatever it was about (LAB-3624). */
function fallbackWindow(now: Date): Prisma.ActivationEmailSendWhereInput[] {
  const since = utcDateWindowStart(now, TEAM_MEMBER_FALLBACK_REPEAT_DAYS);
  return TEAM_MEMBER_FALLBACK_KINDS.map((kind) => ({ kind, sentAt: { gte: since } }));
}

function apiBase(): string {
  return (process.env.WEB_API_BASE_URL || '').replace(/\/+$/, '');
}

/**
 * Without email addresses: SES names the recipient in some of its errors, and no address belongs in the logs. Never
 * throws, whatever was thrown: aws-sdk v2 gives `message: null` and a numeric `code` for a 4xx or 5xx with an empty or
 * HTML body, and this runs in the catch before the claim is released or kept (LAB-3728).
 */
export function errorText(error: unknown): string {
  try {
    const { message, code } = (error ?? {}) as { message?: unknown; code?: unknown };
    return redactEmails(String(message || code || error));
  } catch {
    return 'unreadable error';
  }
}

/**
 * Whether SES may have the email, so the Candidates launch keeps its claim: a missed email is better than two.
 *
 * Not sent, claim released: an error before SES was reached (no credentials, no connection, a refused certificate)
 * and a 4xx (SES refused it: throttling, bad request). Maybe sent: a 2xx or 3xx (SES accepted it and the body was late
 * or unreadable), a 5xx, a timeout, a lost connection or any other socket error once connected. Any other error did not
 * come from a request (no region, bad parameters, a mail that could not be built), so it is not sent.
 *
 * aws-sdk v2 overwrites the Node `code` of a socket error with `NetworkingError`, and that with `UnknownEndpoint` whenever
 * the error has a numeric errno, also for a `read` or `write` after the request left. So the syscall tells whether there
 * was a connection, and a refused certificate is told by its message, only when there is no HTTP status.
 */
const NOT_CONNECTED_CODES = [
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  // A certificate SES's host presented and Node refused, in the TLS handshake before the request was sent.
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'ERR_TLS_CERT_ALTNAME_INVALID',
];
const CERTIFICATE_REFUSED_MESSAGE =
  /^(self[- ]signed certificate|certificate has expired|certificate is not yet valid|unable to verify the first certificate|unable to get (local )?issuer certificate|Hostname\/IP does not match certificate's altnames)/i;
const CONNECT_TIMEOUT_MESSAGE = /without establishing a connection/i;
/** TLS could not be agreed (version, cipher, a host that speaks no TLS): Node fails the queued request as a `write`. */
const TLS_HANDSHAKE_MESSAGE = /^write EPROTO\b/;
/** The steps before a connection exists. */
const CONNECT_SYSCALLS = ['connect', 'getaddrinfo'];
/** What aws-sdk v2 calls an error of the request itself. */
const REQUEST_ERROR_CODES = ['TimeoutError', 'NetworkingError', 'UnknownEndpoint', 'ECONNRESET'];

export function maybeSent(error: unknown): boolean {
  try {
    return readMaybeSent(error);
  } catch {
    // An error object that cannot be read (a throwing getter): not clear, so keep the claim.
    return true;
  }
}

function readMaybeSent(error: unknown): boolean {
  const { statusCode, code, syscall, message, errors, originalError } = (error ?? {}) as {
    statusCode?: unknown;
    code?: unknown;
    syscall?: unknown;
    message?: unknown;
    errors?: unknown;
    originalError?: { code?: unknown; syscall?: unknown; message?: unknown };
  };
  const codes = [code, originalError?.code];
  // Before the status: a 500 on this error comes from the credentials endpoint, not from SES.
  if (codes.includes('CredentialsError')) return false;
  if (typeof statusCode === 'number') return statusCode < 400 || statusCode >= 500;
  // Node 20+ tries every address of a host and throws one AggregateError with no syscall of its own.
  if (Array.isArray(errors) && errors.length && errors.every((each) => each?.syscall === 'connect')) return false;
  if (TLS_HANDSHAKE_MESSAGE.test(String(originalError?.message ?? message))) return false;
  const step = syscall ?? originalError?.syscall;
  if (typeof step === 'string') return !CONNECT_SYSCALLS.includes(step) && REQUEST_ERROR_CODES.includes(String(code));
  if (codes.some((value) => typeof value === 'string' && NOT_CONNECTED_CODES.includes(value))) return false;
  if (typeof message === 'string') {
    if (CERTIFICATE_REFUSED_MESSAGE.test(message)) return false;
    if (CONNECT_TIMEOUT_MESSAGE.test(message)) return false;
  }
  return REQUEST_ERROR_CODES.includes(String(code));
}
