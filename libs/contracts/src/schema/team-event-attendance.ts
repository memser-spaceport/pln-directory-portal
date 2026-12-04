import { z } from 'zod';

/**
 * `GET` and `PUT /v1/teams/:uid/events/:eventUid/attendance` (LAB-3488): which of a team's current members are going
 * to one event. A leaf module (only `zod`), so specs can import it without the contracts barrel. `@Api` does not
 * validate bodies in this app, so the controller `safeParse`s the body itself.
 */

export const TEAM_EVENT_ATTENDANCE_MAX_MEMBERS = 200;

/** The full set of the team's members who should be going. Empty removes every team member from the event. */
export const TeamEventAttendanceBodySchema = z.object({
  memberUids: z
    .array(z.string().min(1))
    .max(TEAM_EVENT_ATTENDANCE_MAX_MEMBERS)
    .refine((uids) => new Set(uids).size === uids.length, { message: 'memberUids must be unique' }),
});

/**
 * `members`: the team's current members, by name. `lockedUids` (a subset of `memberUids`): members whose row for the
 * event carries a host, speaker or sponsor role or comes from an event association; a save must keep them.
 */
export const ResponseTeamEventAttendanceSchema = z.object({
  members: z.array(z.object({ uid: z.string(), name: z.string(), imageUrl: z.string().nullable() })),
  memberUids: z.array(z.string()),
  lockedUids: z.array(z.string()),
});

export type ResponseTeamEventAttendance = z.infer<typeof ResponseTeamEventAttendanceSchema>;

export const ResponseTeamEventAttendanceSaveSchema = z.object({
  memberUids: z.array(z.string()),
  added: z.array(z.string()),
  removed: z.array(z.string()),
});

export type ResponseTeamEventAttendanceSave = z.infer<typeof ResponseTeamEventAttendanceSaveSchema>;
