import * as fs from 'fs';
import * as path from 'path';

/**
 * LAB-3506: `profileUpdatedAt` means "a member edited a profile through the app" and `lastSeenAt` means "a signed-in
 * member used the site". Background jobs (member enrichment rewriting a bio, team enrichment), MCP tools, internal
 * routes and the back office must not set them, or the send rules would pause or drop the wrong members. This pins
 * the only places in the API that may write them.
 */
const SRC = path.resolve(__dirname, '..');

const STAMP_CALLERS = [
  'activation-emails/last-seen.interceptor.ts',
  'deals/deals.controller.ts',
  'member-cv-imports/member-cv-imports.controller.ts',
  'member-experiences/member-experiences.controller.ts',
  'members/members.controller.ts',
  'pl-events/pl-events.controller.ts',
  'pl-events/team-event-attendance.service.ts',
  'teams/teams.controller.ts',
];

/**
 * Files that name the activity tables or columns: the stamp service itself, the send and the team auto-close scorecard
 * (which only read them) and the one-off backfill script for `lastSeenAt` (LAB-3546), run by hand, never by the app.
 */
const COLUMN_NAMERS = [
  'activation-emails/activation-email.service.ts',
  'activation-emails/profile-activity.service.ts',
  'scripts/backfill-member-last-seen.ts',
  'scripts/backfill-member-last-seen.util.ts',
  // Reads TeamActivity.profileUpdatedAt as an alive signal for auto-close (LAB-3567); writes nothing.
  'team-activity-scorecard/alive-signals.ts',
];

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts') ? [full] : [];
  });
}

/** The code without comments, so a doc comment that names a column does not count. */
const stripComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

const files = sourceFiles(SRC).map((file) => ({
  rel: path.relative(SRC, file).split(path.sep).join('/'),
  text: stripComments(fs.readFileSync(file, 'utf-8')),
}));

describe('who may write lastSeenAt and profileUpdatedAt (LAB-3506)', () => {
  it('only the app edit route handlers and the interceptor call the stamps', () => {
    const callers = files
      .filter(
        (file) => /\.(memberEdited|teamEdited|seen)\(/.test(file.text) && /profileActivity|activity\./.test(file.text)
      )
      .map((file) => file.rel)
      .sort();
    expect(callers).toEqual(STAMP_CALLERS);
  });

  // `AiAppView` has a `lastSeenAt` of its own; MemberActivity's is written only by raw SQL, quoted.
  it('no other code names the activity tables or columns, so no job, MCP tool or admin route writes them', () => {
    const namers = files
      .filter((file) =>
        /\bprofileUpdatedAt\b|"lastSeenAt"|\b(MemberActivity|TeamActivity|memberActivity|teamActivity)\b/.test(
          file.text
        )
      )
      .map((file) => file.rel)
      .sort();
    expect(namers).toEqual(COLUMN_NAMERS);
  });

  it('MembersService.updateMemberByUid (also used by jobs and MCP tools) does not stamp', () => {
    const service = files.find((file) => file.rel === 'members/members.service.ts');
    expect(service?.text).toBeDefined();
    expect(service?.text).not.toMatch(/profileActivity|profileUpdatedAt|memberEdited/);
  });
});
