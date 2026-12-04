export type TeamEventAttendanceRequester = { uid: string; name: string; email: string; isAdmin: boolean };

export type TeamEventAttendanceTarget = { teamUid: string; eventUid: string; requester: TeamEventAttendanceRequester };

export type TeamEventAttendanceEvent = {
  uid: string;
  name: string;
  endDate: Date;
  locationUid: string | null;
  status: string;
  isDeleted: boolean;
};

export type TeamEventAttendanceTeam = { uid: string; name: string };

export type TeamEventAttendanceMember = { uid: string; name: string; image: { url: string } | null };

/** Team members with a row for the event, and those of them whose row may not be removed here. */
export type TeamEventAttendanceState = { going: string[]; locked: string[] };
