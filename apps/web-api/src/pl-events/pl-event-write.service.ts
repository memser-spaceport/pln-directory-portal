import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import {
  AssociationEntityType,
  AssociationRole,
  PLEvent,
  PLEventLocationStatus,
  PLEventStatus,
  Prisma,
} from '@prisma/client';
import {
  eventDateIssues,
  eventIssuesMessage,
  eventSubmissionIssues,
  isDateOnly,
  PLEventBodyAssociation,
  PLEventBodyFields,
} from 'libs/contracts/src/schema/pl-event-body';
import {
  ADMIN_PERMISSIONS,
  FORUM_PERMISSIONS,
  MEMBER_PERMISSIONS,
} from '../access-control-v2/access-control-v2.constants';
import { AccessControlV2Service } from '../access-control-v2/services/access-control-v2.service';
import { LogService } from '../shared/log.service';
import { PrismaService } from '../shared/prisma.service';
import { CacheService } from '../utils/cache/cache.service';
import { isDirectoryAdmin } from '../utils/constants';
import type { HostLinksBackfillCounts } from 'libs/contracts/src/schema/pl-event-host-links-backfill';
import { assembleEventDetails } from './pl-event-details.mapper';
import { hasHostLinkChanges, HostLinkState, hostLinkChanges } from './pl-event-host-links-backfill';
import { eventHostRefs, HostEmailRights, HostLink, HostMatcher, hostRefsList, matchOf } from './pl-event-host-match';
import { IrlGatheringPushCandidatesService } from './push/irl-gathering-push-candidates.service';
import { ensureOnlineGathering } from './pl-event-online-gathering';
import {
  EventActor,
  eventSlug,
  eventWriteData,
  guestFlagsOfRole,
  hostEmailRowsToMatch,
  readEventContacts,
  resolveEventDate,
  sentHostLinks,
  statusOnSubmit,
} from './pl-event-write';

type Tx = Prisma.TransactionClient;

/** A body with any subset of the event fields: a full body on create, a patch on edit. */
export type EventBodyInput = Partial<PLEventBodyFields>;

export type CreateEventOptions = {
  /** Store a draft: only its submitter sees it, and the submission checks wait for `submit`. */
  draft?: boolean;
  /** The source's own id of a partner event; unique per source team. */
  externalId?: string;
};

export type UpdateEventOptions = {
  /** Send a draft for approval: the submission checks run, then the status follows the rule for new submissions. */
  submit?: boolean;
  /** Set by a directory admin, or by a curator's decision. */
  status?: PLEventStatus;
};

export type EventWriteResult = { uid: string; status: PLEventStatus };

const LOG_CONTEXT = 'PLEventWriteService';
const DEFAULT_TIMEZONE = 'UTC';

function badRequest(issues: Array<{ path: string; message: string }>): never {
  throw new BadRequestException(eventIssuesMessage(issues));
}

/** Thrown at the end of a dry run's transaction so that nothing it wrote is kept; carries what it counted. */
class DryRunRollback extends Error {
  constructor(readonly changes: HostLinksBackfillCounts) {
    super('Dry run: rolled back');
  }
}

/**
 * The one write path for events (LAB-3325, OpenSpec change `events-on-labos-stack`, design D4). A member submit and
 * edit, a curator's upsert and decision, and the MCP submit tool all go through it with a different actor. It
 * derives `type`, resolves the gathering from the address, stores the links to members and teams, and decides the
 * status. Guest rows of named members exist only while the event is approved.
 */
@Injectable()
export class PLEventWriteService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly logger: LogService,
    private readonly cacheService: CacheService,
    private readonly pushCandidates: IrlGatheringPushCandidatesService,
    private readonly accessControl: AccessControlV2Service
  ) {}

  /** The actor of a signed-in member. Forum access is checked on the server, with the check the forum tools use. */
  async memberActor(member: { uid: string; isDirectoryAdmin?: boolean | null }): Promise<EventActor> {
    const access = await this.accessControl.hasPermission(member.uid, FORUM_PERMISSIONS.WRITE);
    return {
      kind: 'member',
      memberUid: member.uid,
      trusted: access.allowed === true,
      isAdmin: member.isDirectoryAdmin === true,
    };
  }

  /**
   * Stores a new event. The body is already parsed with the caller's schema (member or partner); this method
   * checks what needs the database (members, teams, images) and applies the rules that do not depend on the caller.
   */
  async createEvent(
    body: PLEventBodyFields,
    actor: EventActor,
    options: CreateEventOptions = {}
  ): Promise<EventWriteResult> {
    if (options.draft && actor.kind !== 'member') {
      throw new BadRequestException('Only a member can save a draft');
    }
    await this.assertReferencesExist(body);
    const emailMatches = await this.matchHostEmails(body, null, actor);

    const event = await this.prisma.$transaction(async (tx) => {
      // LAB-3655: the picked members and teams that are visible, with their directory names.
      const linkNames = await HostMatcher.visibleLinkNames(tx, sentHostLinks(body));
      const data = eventWriteData(body, null, linkNames, emailMatches);
      const contacts = readEventContacts(data.privateDetails);
      const gathering = await this.resolveGathering(data.format, contacts.address, body, tx);
      const timezone = body.timezone ?? gathering.timezone ?? DEFAULT_TIMEZONE;
      const startDate = resolveEventDate(body.startDate, 'start', timezone);
      const endDate = resolveEventDate(body.endDate ?? body.startDate, 'end', timezone);
      const status = options.draft ? PLEventStatus.DRAFT : statusOnSubmit(actor);

      const created = await tx.pLEvent.create({
        data: {
          ...data,
          name: body.name,
          slugURL: eventSlug(body.name),
          startDate,
          endDate,
          isAllDay: body.allDay === true,
          timezone,
          status,
          reviewedAt: null,
          externalId: options.externalId ?? null,
          submitterUid: actor.kind === 'member' ? actor.memberUid : null,
          sourceTeamUid: actor.kind === 'integration' ? actor.teamUid : null,
          locationUid: gathering.locationUid,
          pLEventLocationAssociationUid: gathering.associationUid,
          locationStatus: gathering.locationUid ? PLEventLocationStatus.AUTO_MAPPED : null,
        },
      });
      await this.replaceAssociations(created.uid, body.associations ?? [], tx);
      await this.syncHostLinks(created, tx);
      await this.syncNamedGuests(created, tx);
      return created;
    });

    await this.afterWrite(event.uid);
    this.logger.info(`Created event uid=${event.uid} status=${event.status} actor=${actor.kind}`, LOG_CONTEXT);
    return { uid: event.uid, status: event.status };
  }

  /**
   * Applies a patch to an event. A missing field keeps its value and `null` clears it. The status changes only
   * through `options`: an edit never changes it by itself.
   */
  async updateEvent(
    event: PLEvent,
    patch: EventBodyInput,
    actor: EventActor,
    options: UpdateEventOptions = {}
  ): Promise<EventWriteResult> {
    await this.assertReferencesExist(patch);
    const emailMatches = await this.matchHostEmails(patch, event, actor);

    const timezone = patch.timezone === undefined ? event.timezone : patch.timezone;
    const isAllDay = patch.allDay === undefined || patch.allDay === null ? event.isAllDay : patch.allDay;
    const dates = this.patchedDates(event, patch, isAllDay, timezone ?? DEFAULT_TIMEZONE);

    const wasDraft = event.status === PLEventStatus.DRAFT;
    const submitting = wasDraft && options.submit === true;
    let status: PLEventStatus = event.status;
    if (submitting) status = statusOnSubmit(actor);
    if (options.status) status = options.status;

    const updated = await this.prisma.$transaction(async (tx) => {
      // LAB-3655: the picked members and teams that are visible, with their directory names.
      const linkNames = await HostMatcher.visibleLinkNames(tx, sentHostLinks(patch));
      const data = eventWriteData(patch, event, linkNames, emailMatches);
      const name = patch.name ?? event.name;

      // A member's own event keeps what a submission needs; a draft waits for `submit`.
      if (actor.kind === 'member' && !actor.isAdmin && (submitting || !wasDraft)) {
        const issues = eventSubmissionIssues(
          { endDate: dates.endDate, timezone, format: data.format, tags: data.tags, hostName: data.hostName },
          { draft: false }
        );
        if (issues.length) badRequest(issues);
      } else if (actor.kind !== 'member' && !data.format) {
        badRequest([{ path: 'format', message: 'format is required' }]);
      }

      const addressChanged = patch.address !== undefined || patch.format !== undefined;
      const gathering = addressChanged
        ? await this.resolveGathering(data.format, readEventContacts(data.privateDetails).address, patch, tx)
        : null;

      const saved = await tx.pLEvent.update({
        where: { uid: event.uid },
        data: {
          ...data,
          name,
          startDate: dates.startDate,
          endDate: dates.endDate,
          isAllDay,
          timezone,
          status,
          ...(status !== event.status && !submitting ? { reviewedAt: new Date() } : {}),
          ...(gathering
            ? {
                locationUid: gathering.locationUid,
                pLEventLocationAssociationUid: gathering.associationUid,
                locationStatus: gathering.locationUid ? PLEventLocationStatus.AUTO_MAPPED : null,
              }
            : {}),
        },
      });
      const namedBefore = await this.namedMemberUids(event.uid, tx);
      if (patch.associations !== undefined) {
        await this.replaceAssociations(event.uid, patch.associations ?? [], tx);
      }
      // LAB-3638: every edit re-derives the host links, so a changed host or co-host moves them.
      await this.syncHostLinks(saved, tx);
      await this.syncNamedGuests(saved, tx, namedBefore);
      return saved;
    });

    await this.afterWrite(event.uid);
    return { uid: updated.uid, status: updated.status };
  }

  /**
   * Sets the approval status of an event, with an optional note. Repeating a decision changes nothing. Guest rows of
   * the members the event names follow the status in the same transaction.
   */
  async decide(event: PLEvent, status: PLEventStatus, note?: string | null): Promise<EventWriteResult> {
    if (event.status === status) {
      return { uid: event.uid, status: event.status };
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      const saved = await tx.pLEvent.update({
        where: { uid: event.uid },
        data: { status, reviewedAt: new Date(), reviewNote: note ?? null },
      });
      await this.syncNamedGuests(saved, tx);
      return saved;
    });
    await this.afterWrite(event.uid);
    this.logger.info(`Event uid=${event.uid} decided ${event.status} → ${status}`, LOG_CONTEXT);
    return { uid: updated.uid, status: updated.status };
  }

  /** Soft-deletes an event; it leaves every read. Its guest rows of named members go with it. */
  async deleteEvent(event: PLEvent): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const saved = await tx.pLEvent.update({ where: { uid: event.uid }, data: { isDeleted: true } });
      await this.syncNamedGuests(saved, tx);
    });
    await this.afterWrite(event.uid);
  }

  /**
   * LAB-3681: runs the host links and named guests sync of a save (`syncHostLinks`, then `syncNamedGuests`) on one
   * stored event, in its own transaction, and counts the rows it added, removed or changed. Events approved before
   * LAB-3638 never went through it. A dry run makes the same writes and then rolls them back, so its counts are the
   * ones a write run makes. A second write run changes nothing. No email is sent.
   */
  async backfillHostLinks(eventUid: string, options: { dryRun: boolean }): Promise<HostLinksBackfillCounts> {
    let changes: HostLinksBackfillCounts;
    try {
      changes = await this.prisma.$transaction(async (tx) => {
        // pl-event-visibility: the caller picked the event; syncNamedGuests decides from its status, as on a save.
        const event = await tx.pLEvent.findFirst({ where: { uid: eventUid, isDeleted: false } });
        if (!event) throw new NotFoundException(`Event not found with uid: ${eventUid}.`);
        const before = await this.hostLinkState(event.uid, tx);
        await this.syncHostLinks(event, tx);
        await this.syncNamedGuests(event, tx);
        const counted = hostLinkChanges(before, await this.hostLinkState(event.uid, tx));
        if (options.dryRun) throw new DryRunRollback(counted);
        return counted;
      });
    } catch (error) {
      if (error instanceof DryRunRollback) return error.changes;
      throw error;
    }
    if (hasHostLinkChanges(changes)) await this.afterWrite(eventUid);
    return changes;
  }

  /** Whether the actor may edit the event: the member who submitted it, a directory admin, or a curator key. */
  assertCanEdit(event: PLEvent, actor: EventActor): void {
    if (actor.kind === 'integration') return;
    if (actor.kind === 'member' && (actor.isAdmin || event.submitterUid === actor.memberUid)) return;
    throw new ForbiddenException('Only the member who submitted this event can change it');
  }

  /**
   * Whether the actor may delete the event. A submitter cannot delete their approved event; a directory admin can.
   * A curator key deletes only the events its own team published.
   */
  assertCanDelete(event: PLEvent, actor: EventActor): void {
    if (actor.kind === 'integration') {
      if (event.sourceTeamUid && event.sourceTeamUid === actor.teamUid) return;
      throw new ForbiddenException('An integration key can delete only the events its team published');
    }
    if (actor.kind === 'member' && actor.isAdmin) return;
    if (actor.kind === 'member' && event.submitterUid === actor.memberUid) {
      if (event.status === PLEventStatus.APPROVED) {
        throw new ForbiddenException('A published event can be removed by a directory admin only');
      }
      return;
    }
    throw new ForbiddenException('Only the member who submitted this event can delete it');
  }

  /** A non-deleted event by uid, whatever its status. The write path and the owner's read use it. */
  async findEvent(uid: string): Promise<PLEvent> {
    // pl-event-visibility: the write path and the submitter's own read see an event in every status.
    const event = await this.prisma.pLEvent.findFirst({ where: { uid, isDeleted: false } });
    if (!event) throw new NotFoundException(`Event not found with uid: ${uid}.`);
    return event;
  }

  /** The dates of the event with the patch applied, checked as a whole. */
  private patchedDates(event: PLEvent, patch: EventBodyInput, isAllDay: boolean, timezone: string) {
    for (const [path, value] of [
      ['startDate', patch.startDate],
      ['endDate', patch.endDate],
    ] as const) {
      if (value && isDateOnly(value) !== isAllDay) {
        badRequest(eventDateIssues({ [path]: value, allDay: isAllDay }));
      }
    }
    if (isAllDay !== event.isAllDay && !(patch.startDate && patch.endDate)) {
      badRequest([{ path: 'allDay', message: 'send startDate and endDate when allDay changes' }]);
    }
    const startDate = patch.startDate ? resolveEventDate(patch.startDate, 'start', timezone) : event.startDate;
    const endDate = patch.endDate ? resolveEventDate(patch.endDate, 'end', timezone) : event.endDate;
    if (endDate < startDate) {
      badRequest([{ path: 'endDate', message: 'endDate is before startDate' }]);
    }
    return { startDate, endDate };
  }

  /**
   * LAB-3755: the members and teams the emails of new and changed host and co-host rows belong to, as far as the actor
   * may look them up. The submitter reads the event too, so on an edit by anyone else a member must be one the
   * submitter may look up as well: else an admin's edit would tell the submitter whose address it is. Every create and
   * edit goes through here. An email that is not found and one that may not be looked up give the same result and no
   * error.
   */
  private async matchHostEmails(
    body: EventBodyInput,
    stored: PLEvent | null,
    actor: EventActor
  ): Promise<Map<string, HostLink>> {
    const rows = hostEmailRowsToMatch(body, stored);
    if (!rows.length) return new Map();
    const rights = [await this.hostEmailRights(actor)];
    if (stored && !(actor.kind === 'member' && actor.memberUid === stored.submitterUid)) {
      rights.push(await this.submitterEmailRights(stored.submitterUid));
    }
    return await HostMatcher.matchEmails(this.prisma, rows, rights);
  }

  /** Whom the submitter of an event may find by email. Nobody when a partner key sent it, or they are gone. */
  private async submitterEmailRights(submitterUid: string | null): Promise<HostEmailRights> {
    const submitter = submitterUid
      ? await this.prisma.member.findFirst({
          where: { uid: submitterUid, deletedAt: null },
          select: { uid: true, memberRoles: { select: { name: true } } },
        })
      : null;
    if (!submitter) return { members: 'none' };
    // The rule of the signed-in member: the role, or the permission through a policy.
    const isAdmin =
      isDirectoryAdmin({ memberRoles: submitter.memberRoles }) ||
      (await this.hasRight(submitter.uid, ADMIN_PERMISSIONS.DIRECTORY_FULL));
    return await this.memberEmailRights(submitter.uid, isAdmin);
  }

  private async hostEmailRights(actor: EventActor): Promise<HostEmailRights> {
    if (actor.kind !== 'member') return { members: 'none' };
    return await this.memberEmailRights(actor.memberUid, actor.isAdmin);
  }

  /** Whom a member may find by email: the global search rule, plus themselves; a directory admin finds everyone. */
  private async memberEmailRights(memberUid: string, isAdmin: boolean): Promise<HostEmailRights> {
    if (isAdmin) return { members: 'all' };
    const canReadContacts = await this.hasRight(memberUid, MEMBER_PERMISSIONS.CONTACTS_READ);
    return { members: canReadContacts ? 'shown' : 'own', ownUid: memberUid };
  }

  /** Whether a member has a permission. As in global search, a check that fails gives no right. */
  private async hasRight(memberUid: string, permission: string): Promise<boolean> {
    try {
      return (await this.accessControl.hasPermission(memberUid, permission)).allowed === true;
    } catch (error) {
      this.logger.error(`Permission check failed (${permission}): ${error?.message}`, error?.stack, LOG_CONTEXT);
      return false;
    }
  }

  /** Members, teams and images a body names must exist; an unknown uid answers 400 before anything is stored. */
  private async assertReferencesExist(body: EventBodyInput): Promise<void> {
    const associations = body.associations ?? [];
    const memberUids = [...new Set(associations.map((item) => item.memberUid).filter((uid): uid is string => !!uid))];
    const teamUids = [...new Set(associations.map((item) => item.teamUid).filter((uid): uid is string => !!uid))];
    const imageUids = [body.logoUid, body.bannerUid].filter((uid): uid is string => !!uid);

    const [members, teams, images] = await Promise.all([
      memberUids.length
        ? this.prisma.member.findMany({ where: { uid: { in: memberUids } }, select: { uid: true } })
        : [],
      teamUids.length ? this.prisma.team.findMany({ where: { uid: { in: teamUids } }, select: { uid: true } }) : [],
      imageUids.length ? this.prisma.image.findMany({ where: { uid: { in: imageUids } }, select: { uid: true } }) : [],
    ]);
    const missing = (wanted: string[], found: Array<{ uid: string }>) =>
      wanted.filter((uid) => !found.some((row) => row.uid === uid));

    const unknownMembers = missing(memberUids, members);
    const unknownTeams = missing(teamUids, teams);
    const unknownImages = missing([...new Set(imageUids)], images);
    if (unknownMembers.length) throw new BadRequestException(`Unknown member: ${unknownMembers.join(', ')}`);
    if (unknownTeams.length) throw new BadRequestException(`Unknown team: ${unknownTeams.join(', ')}`);
    if (unknownImages.length) throw new BadRequestException(`Unknown image: ${unknownImages.join(', ')}`);
  }

  /**
   * The gathering of an event, from its city, state and country (design D6). A known triple reuses its gathering.
   * An unknown one creates a gathering named from the city and country, with the event's time zone, and an
   * association. A virtual event, and an event with no city, uses the shared Online gathering.
   */
  private async resolveGathering(
    format: string | null,
    address: { city: string | null; state: string | null; country: string | null },
    body: EventBodyInput,
    tx: Tx
  ): Promise<{ locationUid: string | null; associationUid: string | null; timezone: string | null }> {
    if (format === 'VIRTUAL' || !address.city) {
      const online = await ensureOnlineGathering(tx);
      return { locationUid: online.uid, associationUid: null, timezone: online.timezone };
    }
    const triple = { city: address.city, state: address.state, country: address.country };

    const association = await tx.pLEventLocationAssociation.findFirst({
      where: {
        city: { equals: triple.city, mode: 'insensitive' },
        state: triple.state ? { equals: triple.state, mode: 'insensitive' } : null,
        country: triple.country ? { equals: triple.country, mode: 'insensitive' } : null,
        isDeleted: false,
        location: { isDeleted: false },
      },
      orderBy: { createdAt: 'desc' },
      select: { uid: true, locationUid: true, location: { select: { timezone: true } } },
    });
    if (association) {
      return {
        locationUid: association.locationUid,
        associationUid: association.uid,
        timezone: association.location.timezone,
      };
    }

    const name = triple.country ? `${triple.city}, ${triple.country}` : triple.city;
    // A gathering named only by its city ("Lisbon") is reused when its country is unknown or is the event's
    // country, so an event in Lisbon, Portugal never lands in a "Lisbon" gathering of another country.
    const cityOnly: Prisma.PLEventLocationWhereInput = triple.country
      ? {
          location: { equals: triple.city, mode: 'insensitive' },
          OR: [{ country: null }, { country: '' }, { country: { equals: triple.country, mode: 'insensitive' } }],
        }
      : { location: { equals: triple.city, mode: 'insensitive' } };
    const existing = await tx.pLEventLocation.findFirst({
      where: { isDeleted: false, OR: [{ location: { equals: name, mode: 'insensitive' } }, cityOnly] },
      orderBy: { createdAt: 'asc' },
      select: { uid: true, timezone: true },
    });
    const location =
      existing ??
      (await tx.pLEventLocation.create({
        data: {
          location: name,
          country: triple.country,
          timezone: body.timezone ?? null,
          latitude: body.address?.latitude != null ? body.address.latitude.toFixed(2) : null,
          longitude: body.address?.longitude != null ? body.address.longitude.toFixed(2) : null,
        },
        select: { uid: true, timezone: true },
      }));

    const created = await tx.pLEventLocationAssociation.create({
      data: {
        locationUid: location.uid,
        googlePlaceId: '',
        locationName: body.address?.address ?? name,
        city: triple.city,
        state: triple.state,
        country: triple.country,
      },
      select: { uid: true },
    });
    this.logger.info(
      `Gathering ${location.uid} mapped for "${name}" (${existing ? 'reused' : 'created'})`,
      LOG_CONTEXT
    );
    return { locationUid: location.uid, associationUid: created.uid, timezone: location.timezone };
  }

  /**
   * Replaces the event's sent links to members and teams with the given list. The links derived from the host and
   * co-host names (`fromHostName`, LAB-3638) are left to `syncHostLinks`, and a sent link that one of them already has
   * (a client sending back an older read) is not stored, so the derived link and its guest row stay.
   */
  private async replaceAssociations(eventUid: string, associations: PLEventBodyAssociation[], tx: Tx): Promise<void> {
    // Guest rows that came from a link are removed with it (cascade); syncNamedGuests writes the current ones.
    await tx.pLEventAssociation.deleteMany({ where: { eventUid, fromHostName: false } });
    const keyOf = (role: string, memberUid: string | null | undefined, teamUid: string | null | undefined) =>
      `${role}:${memberUid ?? ''}:${teamUid ?? ''}`;
    const derived = await tx.pLEventAssociation.findMany({
      where: { eventUid, fromHostName: true },
      select: { role: true, memberUid: true, teamUid: true },
    });
    const seen = new Set<string>(derived.map((link) => keyOf(link.role, link.memberUid, link.teamUid)));
    for (const item of associations) {
      const key = keyOf(item.role, item.memberUid, item.teamUid);
      if (seen.has(key)) continue;
      seen.add(key);
      await tx.pLEventAssociation.create({
        data: {
          eventUid,
          role: AssociationRole[item.role],
          entityType: item.memberUid ? AssociationEntityType.MEMBER : AssociationEntityType.TEAM,
          memberUid: item.memberUid ?? null,
          teamUid: item.teamUid ?? null,
        },
      });
    }
  }

  /**
   * LAB-3638 (design D5): links the host and the co-hosts to the member their name matches (`HostMatcher`: exactly one
   * visible member or team, trimmed, ignoring case) as `HOST` / `CO_HOST`, with `fromHostName: true`. LAB-3655: a host
   * or co-host with a saved link uses it instead of its name (a visible linked member is linked whatever the name rule
   * says; a hidden one links nobody), and LAB-3755: one whose name alone matches nobody, or several, uses its stored
   * email match while that member or team is visible. It is the same match the reads show. A match to a team links
   * nobody. A pair a sent link already has is not linked again. Derived links that no longer match are deleted (their
   * guest rows go with them); the ones that stay are left alone, so their guest rows keep `createdAt`. Runs on every
   * create and edit, whoever the actor is (member, MCP, partner key).
   */
  private async syncHostLinks(event: PLEvent, tx: Tx): Promise<void> {
    const details = assembleEventDetails(event.additionalInfo, event);
    const refs = eventHostRefs(details, event.privateDetails);
    const matches = await HostMatcher.resolve(tx, hostRefsList(refs));
    const linkKey = (role: AssociationRole, memberUid: string) => `${role}:${memberUid}`;

    const wanted = new Map<string, { role: AssociationRole; memberUid: string }>();
    const want = (role: AssociationRole, ref: Parameters<typeof matchOf>[1]) => {
      const match = matchOf(matches, ref);
      if (match?.kind === 'member') wanted.set(linkKey(role, match.uid), { role, memberUid: match.uid });
    };
    want(AssociationRole.HOST, refs.host);
    refs.coHosts.forEach((coHost) => want(AssociationRole.CO_HOST, coHost));

    const rows = await tx.pLEventAssociation.findMany({
      where: { eventUid: event.uid, entityType: AssociationEntityType.MEMBER, memberUid: { not: null } },
      select: { uid: true, role: true, memberUid: true, fromHostName: true },
    });
    const links = rows.flatMap((row) => (row.memberUid ? [{ ...row, key: linkKey(row.role, row.memberUid) }] : []));
    const sent = new Set(links.filter((link) => !link.fromHostName).map((link) => link.key));
    sent.forEach((key) => wanted.delete(key));

    const derived = links.filter((link) => link.fromHostName);
    const stale = derived.filter((link) => !wanted.has(link.key));
    if (stale.length) {
      await tx.pLEventAssociation.deleteMany({ where: { uid: { in: stale.map((link) => link.uid) } } });
    }
    const kept = new Set(derived.map((link) => link.key));
    for (const [key, link] of wanted) {
      if (kept.has(key)) continue;
      await tx.pLEventAssociation.create({
        data: {
          eventUid: event.uid,
          role: link.role,
          entityType: AssociationEntityType.MEMBER,
          memberUid: link.memberUid,
          fromHostName: true,
        },
      });
    }
  }

  /**
   * Keeps the guest rows of the members an event names in step with its status (design D5): written when the event
   * is approved, visible and has a gathering, removed otherwise. So a member never shows as going to an event that
   * is not approved. Rows of members who chose "I'm going" themselves are left alone.
   *
   * LAB-3638 (R14): a named member who said "not going" (`PLEventGuestOptOut`) and has no row is not added back. A
   * named member who has a row (they said "going" again) keeps it and gets their flags.
   *
   * A row the member made themselves (`associationUid` null) stays theirs: naming them sets only its role flags and
   * never links it, so a link that goes away cannot delete it (cascade). When an edit stops naming them
   * (`formerlyNamed`, read before the edit changed the links), its flags go back to false.
   *
   * A row that already has the right values is not written, so its `updatedAt` stays (LAB-3719).
   */
  private async syncNamedGuests(event: PLEvent, tx: Tx, formerlyNamed: string[] = []): Promise<void> {
    const visible = event.status === PLEventStatus.APPROVED && !event.isDeleted && !!event.locationUid;
    const links = await tx.pLEventAssociation.findMany({
      where: { eventUid: event.uid, entityType: AssociationEntityType.MEMBER, memberUid: { not: null } },
      select: { uid: true, memberUid: true, role: true },
    });

    const named = new Set(links.map((link) => link.memberUid));
    const unnamed = formerlyNamed.filter((memberUid) => !named.has(memberUid));
    if (unnamed.length) {
      await tx.pLEventGuest.updateMany({
        where: { eventUid: event.uid, associationUid: null, memberUid: { in: unnamed } },
        data: { isHost: false, isSpeaker: false, isSponsor: false },
      });
    }

    if (!visible || !event.locationUid) {
      await tx.pLEventGuest.deleteMany({ where: { eventUid: event.uid, associationUid: { not: null } } });
      return;
    }

    // One row per member: a member named twice (host and speaker) gets both flags.
    const byMember = new Map<
      string,
      { associationUid: string; isHost: boolean; isSpeaker: boolean; isSponsor: boolean }
    >();
    for (const link of links) {
      if (!link.memberUid) continue;
      const flags = guestFlagsOfRole(link.role);
      const entry = byMember.get(link.memberUid) ?? {
        associationUid: link.uid,
        isHost: false,
        isSpeaker: false,
        isSponsor: false,
      };
      byMember.set(link.memberUid, {
        associationUid: entry.associationUid,
        isHost: entry.isHost || flags.isHost,
        isSpeaker: entry.isSpeaker || flags.isSpeaker,
        isSponsor: entry.isSponsor || flags.isSponsor,
      });
    }

    await tx.pLEventGuest.deleteMany({
      where: {
        eventUid: event.uid,
        associationUid: { not: null },
        memberUid: { notIn: [...byMember.keys()] },
      },
    });

    const optedOut = new Set(
      byMember.size
        ? (
            await tx.pLEventGuestOptOut.findMany({
              where: { eventUid: event.uid, memberUid: { in: [...byMember.keys()] } },
              select: { memberUid: true },
            })
          ).map((row) => row.memberUid)
        : []
    );

    for (const [memberUid, entry] of byMember) {
      const existing = await tx.pLEventGuest.findFirst({
        where: { memberUid, eventUid: event.uid },
        select: {
          uid: true,
          associationUid: true,
          locationUid: true,
          isHost: true,
          isSpeaker: true,
          isSponsor: true,
        },
      });
      if (!existing && optedOut.has(memberUid)) continue;
      if (existing) {
        const { associationUid, ...flags } = entry;
        const next = {
          ...flags,
          associationUid: existing.associationUid ? associationUid : null,
          locationUid: event.locationUid,
        };
        const changed = (Object.keys(next) as Array<keyof typeof next>).some((key) => existing[key] !== next[key]);
        if (changed) await tx.pLEventGuest.update({ where: { uid: existing.uid }, data: next });
        continue;
      }
      // PLEventGuest holds one team per member; the main team, as the events sync chose it.
      const teamRole = await tx.teamMemberRole.findFirst({
        where: { memberUid },
        orderBy: { mainTeam: 'desc' },
        select: { teamUid: true },
      });
      await tx.pLEventGuest.create({
        data: {
          memberUid,
          eventUid: event.uid,
          locationUid: event.locationUid,
          teamUid: teamRole?.teamUid ?? null,
          ...entry,
        },
      });
    }
  }

  /** The event's links and guest rows, for the backfill's counts. */
  private async hostLinkState(eventUid: string, tx: Tx): Promise<HostLinkState> {
    const links = await tx.pLEventAssociation.findMany({ where: { eventUid }, select: { uid: true } });
    const guests = await tx.pLEventGuest.findMany({
      where: { eventUid },
      select: {
        uid: true,
        associationUid: true,
        locationUid: true,
        isHost: true,
        isSpeaker: true,
        isSponsor: true,
      },
    });
    return { links, guests };
  }

  /** The members the event links (sent or derived), before an edit changes the links. */
  private async namedMemberUids(eventUid: string, tx: Tx): Promise<string[]> {
    const links = await tx.pLEventAssociation.findMany({
      where: { eventUid, entityType: AssociationEntityType.MEMBER, memberUid: { not: null } },
      select: { memberUid: true },
    });
    return links.flatMap((link) => (link.memberUid ? [link.memberUid] : []));
  }

  /** Caches and push candidates read events; they are refreshed after the transaction commits. */
  private async afterWrite(eventUid: string): Promise<void> {
    this.cacheService.reset({ service: 'PLEventGuest' });
    try {
      await this.pushCandidates.refreshCandidatesForEvents([eventUid]);
    } catch (error) {
      this.logger.error(
        `Push candidates refresh failed for event ${eventUid}: ${error?.message}`,
        error?.stack,
        LOG_CONTEXT
      );
    }
  }
}
