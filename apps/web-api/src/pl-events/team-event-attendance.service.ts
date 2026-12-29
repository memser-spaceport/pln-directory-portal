import {
  BadRequestException,
  ForbiddenException,
  forwardRef,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type {
  ResponseTeamEventAttendance,
  ResponseTeamEventAttendanceSave,
} from 'libs/contracts/src/schema/team-event-attendance';
import { ProfileActivityService } from '../activation-emails/profile-activity.service';
import { PushNotificationsService } from '../push-notifications/push-notifications.service';
import { LogService } from '../shared/log.service';
import { PrismaService } from '../shared/prisma.service';
import { TeamsService } from '../teams/teams.service';
import { CacheService } from '../utils/cache/cache.service';
import { PLEventLocationsService } from './pl-event-locations.service';
import { VISIBLE_PL_EVENT_WHERE } from './pl-event-visibility';
import { currentTeamMemberRoleWhere } from './profile-events';
import { IrlGatheringPushCandidatesService } from './push/irl-gathering-push-candidates.service';
import { diffTeamEventAttendance } from './team-event-attendance-diff';
import { teamEventAttendanceNotification } from './team-event-attendance-notification';
import type {
  TeamEventAttendanceEvent as AttendanceEvent,
  TeamEventAttendanceMember as AttendanceMember,
  TeamEventAttendanceRequester as Requester,
  TeamEventAttendanceState as AttendanceState,
  TeamEventAttendanceTarget as AttendanceTarget,
  TeamEventAttendanceTeam as Team,
} from './team-event-attendance.types';

type Db = Prisma.TransactionClient;

interface SaveAttendanceInput extends AttendanceTarget {
  memberUids: string[];
}

interface WriteAttendanceInput {
  tx: Db;
  teamUid: string;
  eventUid: string;
  locationUid: string;
  memberUids: string[];
}

interface ApplyDiffInput {
  tx: Db;
  teamUid: string;
  eventUid: string;
  locationUid: string;
  added: string[];
  removed: string[];
}

interface AttendanceStateInput {
  db: Db;
  eventUid: string;
  memberUids: string[];
}

interface NotifyAddedInput {
  added: string[];
  requester: Requester;
  team: Team;
  event: AttendanceEvent;
}

interface FollowUpsInput {
  teamUid: string;
  eventUid: string;
  locationUid: string;
  added: string[];
  removed: string[];
  editorEmail: string;
}

/** `GET` and `PUT /v1/teams/:uid/events/:eventUid/attendance` (LAB-3488): a team lead or an admin sets who is going. */
@Injectable()
export class TeamEventAttendanceService {
  constructor(
    private prisma: PrismaService,
    @Inject(forwardRef(() => TeamsService))
    private teamsService: TeamsService,
    @Inject(forwardRef(() => PLEventLocationsService))
    private eventLocationsService: PLEventLocationsService,
    @Inject(forwardRef(() => IrlGatheringPushCandidatesService))
    private pushCandidatesService: IrlGatheringPushCandidatesService,
    private cacheService: CacheService,
    @Inject(forwardRef(() => PushNotificationsService))
    private pushNotificationsService: PushNotificationsService,
    private profileActivity: ProfileActivityService,
    private logger: LogService
  ) {}

  async getAttendance(target: AttendanceTarget): Promise<ResponseTeamEventAttendance> {
    const { teamUid, eventUid, requester } = target;
    await this.manageableTeam(teamUid, requester);
    await this.existingEvent(eventUid);
    const members = await this.currentMembers(this.prisma, teamUid);
    const memberUids = members.map((member) => member.uid);
    const { going, locked } = await this.attendanceState({ db: this.prisma, eventUid, memberUids });
    return {
      members: members.map((member) => ({ uid: member.uid, name: member.name, imageUrl: member.image?.url ?? null })),
      memberUids: going,
      lockedUids: locked,
    };
  }

  async saveAttendance(input: SaveAttendanceInput): Promise<ResponseTeamEventAttendanceSave> {
    const { teamUid, eventUid, requester, memberUids } = input;
    const team = await this.manageableTeam(teamUid, requester);
    const event = await this.existingEvent(eventUid);
    const locationUid = this.assertOpenForAttendance(event, new Date());
    const { added, removed } = await this.prisma.$transaction((tx) =>
      this.writeAttendance({ tx, teamUid, eventUid, locationUid, memberUids })
    );
    if (added.length || removed.length) {
      await this.notifyAdded({ added, requester, team, event });
      await this.runFollowUps({ teamUid, eventUid, locationUid, added, removed, editorEmail: requester.email });
    }
    return { memberUids, added, removed };
  }

  private async manageableTeam(teamUid: string, requester: Requester): Promise<Team> {
    const team = await this.prisma.team.findUnique({ where: { uid: teamUid }, select: { uid: true, name: true } });
    if (!team) {
      throw new NotFoundException(`Team not found with uid ${teamUid}.`);
    }
    if (!requester.isAdmin && !(await this.teamsService.hasTeamRight(teamUid, requester.uid, 'manageAttendance'))) {
      throw new ForbiddenException(
        'Only a lead or an admin of this team or a directory admin can manage its event attendance.'
      );
    }
    return team;
  }

  private async existingEvent(eventUid: string): Promise<AttendanceEvent> {
    // pl-event-visibility: any existing event is found here; a write refuses an event that is not visible (400).
    const event = await this.prisma.pLEvent.findUnique({
      where: { uid: eventUid },
      select: { uid: true, name: true, endDate: true, locationUid: true, status: true, isDeleted: true },
    });
    if (!event) {
      throw new NotFoundException(`Event not found with uid ${eventUid}.`);
    }
    return event;
  }

  private async writeAttendance(input: WriteAttendanceInput): Promise<{ added: string[]; removed: string[] }> {
    const { tx, teamUid, eventUid, locationUid, memberUids } = input;
    // Saves for one event wait for each other, so two concurrent saves cannot both add the same member.
    await tx.$queryRaw`SELECT "uid" FROM "PLEvent" WHERE "uid" = ${eventUid} FOR UPDATE`;
    const teamMemberUids = (await this.currentMembers(tx, teamUid)).map((member) => member.uid);
    this.assertAllTeamMembers(memberUids, teamMemberUids);
    const { going, locked } = await this.attendanceState({ db: tx, eventUid, memberUids: teamMemberUids });
    this.assertKeepsLocked(memberUids, locked);
    const diff = diffTeamEventAttendance(going, memberUids);
    await this.applyDiff({ tx, teamUid, eventUid, locationUid, ...diff });
    return diff;
  }

  private async currentMembers(db: Db, teamUid: string): Promise<AttendanceMember[]> {
    const roles = await db.teamMemberRole.findMany({
      where: { ...currentTeamMemberRoleWhere(teamUid, new Date()), member: { deletedAt: null } },
      select: { member: { select: { uid: true, name: true, image: { select: { url: true } } } } },
      orderBy: { member: { name: 'asc' } },
    });
    return roles.map((role) => role.member);
  }

  private async attendanceState(input: AttendanceStateInput): Promise<AttendanceState> {
    const { db, eventUid, memberUids } = input;
    const rows = await db.pLEventGuest.findMany({
      where: { eventUid, memberUid: { in: memberUids } },
      select: { memberUid: true, isHost: true, isSpeaker: true, isSponsor: true, associationUid: true },
    });
    const locked = rows.filter((row) => row.isHost || row.isSpeaker || row.isSponsor || !!row.associationUid);
    return {
      going: [...new Set(rows.map((row) => row.memberUid))],
      locked: [...new Set(locked.map((row) => row.memberUid))],
    };
  }

  private async applyDiff(input: ApplyDiffInput) {
    const { tx, teamUid, eventUid, locationUid, added, removed } = input;
    if (removed.length) {
      await tx.pLEventGuest.deleteMany({ where: { eventUid, memberUid: { in: removed } } });
    }
    if (added.length) {
      await tx.pLEventGuest.createMany({
        data: added.map((memberUid) => ({
          memberUid,
          eventUid,
          locationUid,
          teamUid,
          topics: [],
          isHost: false,
          isSpeaker: false,
          isSponsor: false,
        })),
      });
    }
  }

  private async notifyAdded(input: NotifyAddedInput) {
    const { added, requester, team, event } = input;
    for (const recipientUid of added.filter((uid) => uid !== requester.uid)) {
      await this.attempt(`notifying ${recipientUid} about event ${event.uid}`, () =>
        this.pushNotificationsService.create(
          teamEventAttendanceNotification({ recipientUid, requesterName: requester.name, team, event })
        )
      );
    }
  }

  /** The follow-ups of the IRL guest create and delete. The save is committed, so none of them may fail it. */
  private async runFollowUps(input: FollowUpsInput) {
    const { teamUid, eventUid, locationUid, added, removed, editorEmail } = input;
    for (const memberUid of added) {
      await this.attempt(`subscribing ${memberUid} to location ${locationUid}`, () =>
        this.eventLocationsService.subscribeLocationByUid(locationUid, memberUid)
      );
    }
    await this.attempt(`refreshing push candidates for event ${eventUid}`, () =>
      this.pushCandidatesService.refreshCandidatesForEventsAndUpdateNotifications([eventUid])
    );
    if (removed.length) {
      await this.attempt(`refreshing push notifications for location ${locationUid}`, () =>
        this.pushCandidatesService.refreshNotificationsForLocation(locationUid)
      );
    }
    await this.attempt('resetting the guest cache', () => this.cacheService.reset({ service: 'PLEventGuest' }));
    await this.attempt(`stamping profile activity of team ${teamUid}`, () =>
      this.profileActivity.teamEdited(teamUid, editorEmail)
    );
  }

  private async attempt(step: string, run: () => Promise<unknown>) {
    try {
      await run();
    } catch (error) {
      this.logger.error(`Team event attendance: ${step} failed: ${String(error)}`);
    }
  }

  /** The event's gathering, which every guest row needs; 400 for an event that has ended, is not visible or has none. */
  private assertOpenForAttendance(event: AttendanceEvent, now: Date): string {
    const visible =
      event.status === VISIBLE_PL_EVENT_WHERE.status && event.isDeleted === VISIBLE_PL_EVENT_WHERE.isDeleted;
    if (!visible || event.endDate <= now) {
      throw new BadRequestException('Attendance can only be set for an upcoming event.');
    }
    if (!event.locationUid) {
      throw new BadRequestException('This event has no gathering, so attendance cannot be recorded.');
    }
    return event.locationUid;
  }

  private assertAllTeamMembers(memberUids: string[], teamMemberUids: string[]) {
    const members = new Set(teamMemberUids);
    const outsiders = memberUids.filter((uid) => !members.has(uid));
    if (outsiders.length) {
      throw new BadRequestException(`Not current members of this team: ${outsiders.join(', ')}`);
    }
  }

  private assertKeepsLocked(memberUids: string[], locked: string[]) {
    const wanted = new Set(memberUids);
    const dropped = locked.filter((uid) => !wanted.has(uid));
    if (dropped.length) {
      throw new BadRequestException(
        `These members host, speak at or sponsor this event, or come from an event association, so they cannot be removed here: ${dropped.join(
          ', '
        )}`
      );
    }
  }
}
