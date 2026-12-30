import { MemberApprovalState, Prisma } from '@prisma/client';
import { TeamAdminRequestStatus, TeamAdminRequestView } from 'libs/contracts/src/schema/team-admin-request';
import { M1_APPROVED_STATES } from '../member-viewers/member-viewers.constants';
import { TEAM_ROLE_ROW_SELECT, teamStanding } from '../team-roles/team-rights';

/** An approved member who is not deleted: who may ask for Team Admin, and which leads review. */
export function approvedMemberWhere(): Prisma.MemberWhereInput {
  return {
    deletedAt: null,
    memberApproval: { state: { in: [...M1_APPROVED_STATES] as MemberApprovalState[] } },
  };
}

/** The member's row on the team, and what `isApprovedMember` reads. */
export const applicantSelect = (teamUid: string) => ({
  deletedAt: true,
  memberApproval: { select: { state: true } },
  teamMemberRoles: { where: { teamUid }, select: { ...TEAM_ROLE_ROW_SELECT, role: true } },
});

type Applicant = {
  deletedAt: Date | null;
  memberApproval: { state: string } | null;
  teamMemberRoles: {
    teamLead: boolean;
    teamAdmin: boolean;
    endDate: Date | null;
    role: string | null;
  }[];
};

export function isApprovedMember(member: Applicant): boolean {
  return !member.deletedAt && !!member.memberApproval && M1_APPROVED_STATES.includes(member.memberApproval.state);
}

export const requestSelect = (teamUid: string) => ({
  uid: true,
  status: true,
  createdAt: true,
  decidedAt: true,
  memberUid: true,
  decidedBy: { select: { uid: true, name: true } },
  member: { select: { uid: true, name: true, image: { select: { url: true } }, ...applicantSelect(teamUid) } },
});

export type RequestRow = {
  uid: string;
  status: TeamAdminRequestStatus;
  createdAt: Date;
  decidedAt: Date | null;
  memberUid: string;
  decidedBy: { uid: string; name: string } | null;
  member: Applicant & { uid: string; name: string; image: { url: string } | null };
};

/**
 * Whether an OPEN row still waits for a decision: its member is an approved, ordinary current member. Triggers in the
 * database store CLOSED when the member leaves, their role ends, they become a lead or lose approval, so that it stays
 * closed when they come back. This check covers the rest: a deleted member and an end date that passes.
 */
export function isLiveRequest(row: Pick<RequestRow, 'status' | 'createdAt' | 'member'>, now = new Date()): boolean {
  return (
    row.status === 'OPEN' &&
    isApprovedMember(row.member) &&
    teamStanding(row.member.teamMemberRoles[0], now) === 'member'
  );
}

export function statusOf(row: RequestRow): TeamAdminRequestStatus {
  return row.status === 'OPEN' && !isLiveRequest(row) ? 'CLOSED' : row.status;
}

export function toRequestView(row: RequestRow, joinedAt: Date | null | undefined): TeamAdminRequestView {
  const role = row.member.teamMemberRoles[0];
  return {
    uid: row.uid,
    status: statusOf(row),
    createdAt: row.createdAt.toISOString(),
    decidedAt: row.decidedAt?.toISOString() ?? null,
    decidedBy: row.decidedBy,
    member: {
      uid: row.member.uid,
      name: row.member.name,
      imageUrl: row.member.image?.url ?? null,
      role: role?.role ?? null,
      joinedAt: joinedAt?.toISOString() ?? null,
    },
  };
}
