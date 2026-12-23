import {
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  forwardRef,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { IntroRequestType, Prisma, TeamStatus } from '@prisma/client';
import { CreateIntroRequestDto } from 'libs/contracts/src/schema';
import { MembersService } from '../members/members.service';
import { PrismaService } from '../shared/prisma.service';
import { enforceDeletedTeamHidden } from '../teams/team-public-visibility';
import { introRequestTelegramText, requesterTeamLabel } from './intro-request-message';
import { PL_INFRA_POLICY_ASSIGNMENT_WHERE, portfolioTeamRoleWhere } from './intro-requester-where';
import { IntroRequestTelegram, IntroRequestTelegramError, redactAsksBotToken } from './intro-request-telegram';

const NOT_ELIGIBLE = 'Only members of portfolio teams and PL Infra can send an intro request';
const CLAIM_STALE_MS = 10 * 60 * 1000;
const RETRY_BATCH = 20;
const MINUTE_MS = 60 * 1000;
/** LAB-3737: attempts per request, the first post included. A 429 does not count. */
export const INTRO_REQUEST_MAX_ATTEMPTS = 5;
/** LAB-3737: the wait after failed attempts 1 to 4. */
export const INTRO_REQUEST_RETRY_DELAYS_MS = [1, 5, 30, 120].map((minutes) => minutes * MINUTE_MS);

type Outcome = { failed: boolean; retryAt?: Date; counts: boolean };

/**
 * LAB-3457: a check that the C3 route (`POST /v1/intro-requests`) runs before it sends. `send` is the plain C3 send. The
 * LabOS agent registers one so an intro draft that is saved in a chat thread is never sent twice (C3 and C5).
 */
export type IntroRequestRouteGate = (
  email: string,
  input: CreateIntroRequestDto,
  send: () => Promise<{ uid: string }>
) => Promise<{ uid: string }>;

export type RequesterRow = {
  uid: string;
  name: string;
  teamMemberRoles: { mainTeam: boolean; team: { name: string } }[];
  policyAssignmentsV2: { uid: string }[];
};

@Injectable()
export class IntroRequestsService {
  private readonly logger = new Logger(IntroRequestsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly telegram: IntroRequestTelegram,
    @Inject(forwardRef(() => MembersService)) private readonly membersService: MembersService
  ) {}

  private routeGate?: IntroRequestRouteGate;

  /** LAB-3457: set by the LabOS agent at start (`LabosAgentThreadsService`). Only the C3 route uses it. */
  useRouteGate(gate: IntroRequestRouteGate): void {
    this.routeGate = gate;
  }

  /**
   * C3, the HTTP route. With a gate, the gate decides and calls the plain send. Other callers (the LabOS agent C5) call
   * `create` and do not pass the gate.
   */
  async createFromRoute(email: string | undefined, input: CreateIntroRequestDto): Promise<{ uid: string }> {
    const send = () => this.create(email, input);
    if (!this.routeGate || !email?.trim()) return send();
    return this.routeGate(email, input, send);
  }

  async create(email: string | undefined, input: CreateIntroRequestDto): Promise<{ uid: string }> {
    if (!email?.trim()) {
      throw new UnauthorizedException('Invalid Session. Please login and try again');
    }

    const requester = await this.loadEligibleRequester(email);
    await this.requireTarget(input.type, input.targetId, email);
    const row = await this.prisma.introRequest.create({
      data: {
        requesterUid: requester.uid,
        type: input.type,
        targetUid: input.targetId,
        text: input.text,
      },
    });

    try {
      await this.deliver(row.uid);
    } catch (error) {
      this.logger.error(`Intro request ${row.uid} Telegram post failed: ${this.errorText(error)}`);
    }

    return { uid: row.uid };
  }

  /** The oldest due requests first. Failed, waiting and claimed requests are not due, so they never block newer ones. */
  async retryPending(): Promise<void> {
    const pending = await this.prisma.introRequest.findMany({
      where: this.unsentWhere(new Date()),
      orderBy: { createdAt: 'asc' },
      take: RETRY_BATCH,
      select: { uid: true },
    });

    for (const row of pending) {
      try {
        await this.deliver(row.uid);
      } catch (error) {
        this.logger.error(`Intro request ${row.uid} Telegram post failed: ${this.errorText(error)}`);
      }
    }
  }

  /**
   * One attempt. The claim counts the attempt, so a cut-off attempt still counts. Right before the send, the claim is
   * renewed only if this worker still holds it, so a slow read never sends after another worker took the claim. Later
   * writes need that claim, or an empty message id. This is not exactly-once: if the process stops after Telegram
   * accepts the message but before the id is stored, a later attempt posts it again.
   */
  private async deliver(uid: string): Promise<void> {
    const claimedAt = new Date();
    const claimed = await this.prisma.introRequest.updateMany({
      where: { uid, ...this.unsentWhere(claimedAt) },
      data: { telegramClaimedAt: claimedAt, telegramAttempts: { increment: 1 } },
    });
    if (claimed.count !== 1) {
      return;
    }

    let message: { text: string; attempt: number };
    try {
      message = await this.messageFor(uid);
    } catch (error) {
      await this.endAttempt(uid, claimedAt, { failed: false, retryAt: this.later(MINUTE_MS), counts: false });
      throw error;
    }
    if (message.attempt > INTRO_REQUEST_MAX_ATTEMPTS) {
      await this.endAttempt(uid, claimedAt, { failed: true, counts: false });
      throw new Error('a restart cut off the last Telegram attempt; no retry');
    }

    const sendAt = new Date(Math.max(Date.now(), claimedAt.getTime() + 1));
    const renewed = await this.prisma.introRequest.updateMany({
      where: { uid, telegramClaimedAt: claimedAt, telegramMessageId: null },
      data: { telegramClaimedAt: sendAt },
    });
    if (renewed.count !== 1) return; // Another worker took the claim.

    let messageId: string;
    try {
      messageId = await this.telegram.send(message.text);
    } catch (error) {
      const outcome = this.outcomeFor(error, message.attempt);
      await this.endAttempt(uid, sendAt, outcome);
      throw outcome.failed ? new Error(`${this.errorText(error)}; no retry after attempt ${message.attempt}`) : error;
    }

    await this.prisma.introRequest.updateMany({
      where: { uid, telegramMessageId: null },
      data: { telegramMessageId: messageId, telegramClaimedAt: null, telegramRetryAt: null },
    });
  }

  /** LAB-3737: 400 fails now. 429 waits `retry_after`. No config: no call, no count. Others back off, 5 at most. */
  private outcomeFor(error: unknown, attempt: number): Outcome {
    const failure = error instanceof IntroRequestTelegramError ? error.failure : undefined;
    if (failure?.status === 400) return { failed: true, counts: true };
    if (failure?.status === 429) {
      return { failed: false, retryAt: this.later((failure.retryAfterSeconds ?? 60) * 1000), counts: false };
    }
    if (failure?.notConfigured) return { failed: false, retryAt: this.later(MINUTE_MS), counts: false };
    if (attempt >= INTRO_REQUEST_MAX_ATTEMPTS) return { failed: true, counts: true };
    const delay = INTRO_REQUEST_RETRY_DELAYS_MS[Math.min(attempt, INTRO_REQUEST_RETRY_DELAYS_MS.length) - 1];
    return { failed: false, retryAt: this.later(delay), counts: true };
  }

  private async endAttempt(uid: string, claimedAt: Date, outcome: Outcome): Promise<void> {
    await this.prisma.introRequest.updateMany({
      where: { uid, telegramClaimedAt: claimedAt },
      data: {
        telegramClaimedAt: null,
        telegramRetryAt: outcome.failed ? null : outcome.retryAt,
        ...(outcome.failed ? { telegramFailedAt: new Date() } : {}),
        ...(outcome.counts ? {} : { telegramAttempts: { decrement: 1 } }),
      },
    });
  }

  private later(ms: number): Date {
    return new Date(Date.now() + ms);
  }

  /**
   * The intro sender rule, shared by C3 (`create`) and the LabOS agent `draft_intro` tool (LAB-3300): a live member
   * with a current role on a PL Portfolio team, or with the PL Infra policy. Returns the member, or null.
   */
  async findEligibleRequester(email: string | null | undefined): Promise<RequesterRow | null> {
    if (!email?.trim()) return null;
    const requester = (await this.prisma.member.findFirst({
      where: { email: email.toLowerCase().trim(), deletedAt: null },
      select: this.requesterSelect(new Date()),
    })) as RequesterRow | null;
    return requester && this.isEligible(requester) ? requester : null;
  }

  /**
   * The LabOS agent target lookup (LAB-3300 C1 and `draft_intro`): a member with no `deletedAt`, or a team that is
   * not deleted (status INACTIVE, LAB-3192). Returns the target name, or null. This mirrors `GET /v1/teams/:uid`, which
   * gives a non-admin 404 for a deleted team (`enforceDeletedTeamHidden`). The agent has no admin exception. C3
   * (`create`) checks a team target with `requireVisibleTeam` (LAB-3323).
   */
  async findAgentTargetName(type: IntroRequestType, targetId: string): Promise<string | null> {
    if (type === 'MEMBER') return this.lookupTargetName(type, targetId);
    const team = await this.prisma.team.findFirst({
      where: { uid: targetId, status: { not: TeamStatus.INACTIVE } },
      select: { name: true },
    });
    return team?.name ?? null;
  }

  private async loadEligibleRequester(email: string): Promise<RequesterRow> {
    const requester = await this.findEligibleRequester(email);
    if (!requester) {
      throw new ForbiddenException(NOT_ELIGIBLE);
    }
    return requester;
  }

  private isEligible(requester: RequesterRow): boolean {
    return requester.teamMemberRoles.length > 0 || requester.policyAssignmentsV2.length > 0;
  }

  private async requireTarget(type: IntroRequestType, targetId: string, email: string): Promise<void> {
    if (type === 'TEAM') {
      await this.requireVisibleTeam(targetId, email);
      return;
    }
    const name = await this.lookupTargetName(type, targetId);
    if (!name) {
      throw new NotFoundException('Member not found');
    }
  }

  /**
   * The rule of `GET /v1/teams/:uid` (enforceDeletedTeamHidden, LAB-3192): a deleted (INACTIVE) team is
   * "Team not found" to everyone except a directory admin (LAB-3323).
   */
  private async requireVisibleTeam(teamUid: string, email: string): Promise<void> {
    const team = await this.prisma.team.findUnique({
      where: { uid: teamUid },
      select: { uid: true, status: true },
    });
    if (!team) {
      throw new NotFoundException('Team not found');
    }
    try {
      await enforceDeletedTeamHidden(team, email, (userEmail) => this.isDirectoryAdminEmail(userEmail));
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw new NotFoundException('Team not found');
      }
      throw error;
    }
  }

  /** The same admin check as `TeamsService.isDirectoryAdminEmail`. */
  private async isDirectoryAdminEmail(email: string): Promise<boolean> {
    const member = await this.membersService.findMemberByEmail(email);
    return !!member?.isDirectoryAdmin;
  }

  private async messageFor(uid: string): Promise<{ text: string; attempt: number }> {
    const row = await this.prisma.introRequest.findUnique({ where: { uid } });
    if (!row) {
      throw new Error(`Intro request ${uid} was not found`);
    }

    const requester = (await this.prisma.member.findUnique({
      where: { uid: row.requesterUid },
      select: this.requesterSelect(new Date()),
    })) as RequesterRow | null;
    const targetName = (await this.lookupTargetName(row.type, row.targetUid)) ?? row.targetUid;
    const text = introRequestTelegramText({
      requesterName: requester?.name ?? row.requesterUid,
      requesterUid: row.requesterUid,
      teamLabel: requesterTeamLabel(
        (requester?.teamMemberRoles ?? []).map((role) => ({ mainTeam: role.mainTeam, teamName: role.team.name })),
        (requester?.policyAssignmentsV2.length ?? 0) > 0
      ),
      type: row.type,
      targetName,
      targetUid: row.targetUid,
      text: row.text,
    });
    return { text, attempt: row.telegramAttempts };
  }

  private async lookupTargetName(type: IntroRequestType, targetId: string): Promise<string | null> {
    if (type === 'MEMBER') {
      const member = await this.prisma.member.findFirst({
        where: { uid: targetId, deletedAt: null },
        select: { name: true },
      });
      return member?.name ?? null;
    }
    const team = await this.prisma.team.findUnique({
      where: { uid: targetId },
      select: { name: true },
    });
    return team?.name ?? null;
  }

  private requesterSelect(now: Date) {
    return {
      uid: true,
      name: true,
      teamMemberRoles: {
        where: portfolioTeamRoleWhere(now),
        select: { mainTeam: true, team: { select: { name: true } } },
      },
      policyAssignmentsV2: {
        where: PL_INFRA_POLICY_ASSIGNMENT_WHERE,
        select: { uid: true },
      },
    };
  }

  /** Not sent, not failed, its wait is over, and no fresh claim. */
  private unsentWhere(now: Date): Prisma.IntroRequestWhereInput {
    return {
      telegramMessageId: null,
      telegramFailedAt: null,
      AND: [
        { OR: [{ telegramRetryAt: null }, { telegramRetryAt: { lte: now } }] },
        { OR: [{ telegramClaimedAt: null }, { telegramClaimedAt: { lt: new Date(now.getTime() - CLAIM_STALE_MS) } }] },
      ],
    };
  }

  private errorText(error: unknown): string {
    const message = error instanceof Error ? error.message : 'Telegram send failed';
    return redactAsksBotToken(message);
  }
}
