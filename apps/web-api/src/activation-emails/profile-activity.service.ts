import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../shared/prisma.service';
import { LAST_SEEN_CACHE_MAX_ENTRIES, LAST_SEEN_THROTTLE_MS } from './activation-emails.constants';

/**
 * The activity signals the activation-email send rules read (LAB-3506):
 * - `Member.lastSeenAt`: a signed-in member used the site (`LastSeenInterceptor`), at most once an hour.
 * - `Member.profileUpdatedAt` / `Team.profileUpdatedAt`: a member edited a profile through the app. Called by the
 *   edit route handlers after a successful write, never by `MembersService.updateMemberByUid` (which IRL RSVP,
 *   an internal route and MCP tools also call) or by background jobs.
 *
 * Each write is one targeted SQL UPDATE: `prisma.member.update` would bump `updatedAt`, and `updateMemberByUid`
 * would also reset the members cache. Every method logs a failure and never throws, so a stamp cannot fail the
 * request that caused it.
 */
@Injectable()
export class ProfileActivityService {
  private readonly logger = new Logger(ProfileActivityService.name);
  /** Lower-cased email → when this pod last wrote (or tried) `lastSeenAt` for it. Insertion-ordered, capped. */
  private readonly lastSeenWrites = new Map<string, number>();

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Stamps `Member.profileUpdatedAt` when `editorEmail` is the member's own email: an admin editing another
   * member's profile does not count. Call it after the write succeeded.
   */
  async memberEdited(memberUid: string | null | undefined, editorEmail: string | null | undefined): Promise<void> {
    if (!memberUid || !editorEmail) return;
    try {
      await this.prisma.$executeRaw`
        UPDATE "Member" SET "profileUpdatedAt" = now()
        WHERE uid = ${memberUid} AND lower(email) = lower(${editorEmail}) AND "deletedAt" IS NULL`;
    } catch (error) {
      this.logger.error(`profileUpdatedAt for member ${memberUid} failed: ${errorText(error)}`);
    }
  }

  /** Stamps `Team.profileUpdatedAt`: a signed-in member edited the team through the app. */
  async teamEdited(teamUid: string | null | undefined): Promise<void> {
    if (!teamUid) return;
    try {
      await this.prisma.$executeRaw`UPDATE "Team" SET "profileUpdatedAt" = now() WHERE uid = ${teamUid}`;
    } catch (error) {
      this.logger.error(`profileUpdatedAt for team ${teamUid} failed: ${errorText(error)}`);
    }
  }

  /**
   * Stamps `Member.lastSeenAt` for the signed-in member with this email, at most once an hour: this pod skips the
   * query for an hour after a write, and the SQL itself skips a member seen within the hour (other pods).
   * Emails are stored lower-cased (`findMemberByEmail` matches the same way), so the unique index serves it.
   */
  async seen(email: string, now = Date.now()): Promise<void> {
    const key = email.trim().toLowerCase();
    if (!key) return;
    const last = this.lastSeenWrites.get(key);
    if (last !== undefined && now - last < LAST_SEEN_THROTTLE_MS) return;
    this.remember(key, now);
    try {
      await this.prisma.$executeRaw`
        UPDATE "Member" SET "lastSeenAt" = now()
        WHERE email = ${key} AND "deletedAt" IS NULL
          AND ("lastSeenAt" IS NULL OR "lastSeenAt" < now() - interval '1 hour')`;
    } catch (error) {
      // Try again on the next request rather than in an hour.
      this.lastSeenWrites.delete(key);
      this.logger.error(`lastSeenAt failed: ${errorText(error)}`);
    }
  }

  private remember(key: string, now: number): void {
    this.lastSeenWrites.delete(key);
    while (this.lastSeenWrites.size >= LAST_SEEN_CACHE_MAX_ENTRIES) {
      const oldest = this.lastSeenWrites.keys().next().value;
      if (oldest === undefined) break;
      this.lastSeenWrites.delete(oldest);
    }
    this.lastSeenWrites.set(key, now);
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
