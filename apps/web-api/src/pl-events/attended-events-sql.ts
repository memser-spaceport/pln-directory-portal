import { Prisma } from '@prisma/client';
import { visiblePLEventSql } from './pl-event-visibility';

interface Input {
  guestColumn: 'memberUid' | 'teamUid';
  uids: string[];
}

// A guest row names one event, or only a location (the whole gathering). A location-only row counts once per
// location, dated by that location's events, unless the same guest also has an event row there (as in
// `fetchAttendees`). Rows: `owner_uid` (the `guestColumn` value), `unit` (what to count distinct), `start_date`.
export function attendedEventsSql(input: Input) {
  const { guestColumn, uids } = input;
  const owner = Prisma.raw(`"${guestColumn}"`);
  return Prisma.sql`
    SELECT g.${owner} AS owner_uid, g."eventUid" AS unit, e."startDate" AS start_date
    FROM "PLEventGuest" g
    JOIN "PLEvent" e ON e.uid = g."eventUid"
    WHERE g.${owner} = ANY(${uids}::text[]) AND ${Prisma.raw(visiblePLEventSql('e'))}
    UNION ALL
    SELECT g.${owner}, 'location:' || g."locationUid", e."startDate"
    FROM "PLEventGuest" g
    JOIN "PLEvent" e ON e."locationUid" = g."locationUid"
    WHERE g.${owner} = ANY(${uids}::text[])
      AND g."eventUid" IS NULL
      AND ${Prisma.raw(visiblePLEventSql('e'))}
      AND NOT EXISTS (
        SELECT 1 FROM "PLEventGuest" g2
        WHERE g2.${owner} = g.${owner} AND g2."locationUid" = g."locationUid" AND g2."eventUid" IS NOT NULL
      )
  `;
}
