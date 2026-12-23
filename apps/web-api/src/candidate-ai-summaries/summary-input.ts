import { createHash } from 'crypto';
import { MemberAiSummarySource, MemberCvImportStatus, Prisma } from '@prisma/client';
import { CV_PROCESSING_STALE_MS, NAME_PLACEHOLDER, SUMMARY_INPUT_MAX_CHARS } from './candidate-ai-summaries.constants';
import {
  firstChars,
  isAiWrittenBio,
  NameMatcher,
  nameMatcher,
  redactLabel,
  redactProse,
  toPlainText,
} from './summary-text';
import { jobTime, skillsOfOneJob } from './summary-time';

/**
 * Everything `buildSummaryInput` reads. Every caller (list, triggers, sweep, backfill) must load the member with this
 * select: another set of fields can give another hash for the same person.
 */
export const summaryMemberSelect = Prisma.validator<Prisma.MemberSelect>()({
  uid: true,
  name: true,
  bio: true,
  linkedinHandler: true,
  githubHandler: true,
  twitterHandler: true,
  telegramHandler: true,
  discordHandler: true,
  blueskyHandler: true,
  experiences: {
    select: {
      title: true,
      company: true,
      description: true,
      startDate: true,
      endDate: true,
      isCurrent: true,
      isModifiedByUser: true,
    },
  },
  cvImport: { select: { status: true, payload: true, uploadedAt: true, updatedAt: true } },
});

export type SummaryMember = {
  uid: string;
  name: string;
  bio: string | null;
  linkedinHandler: string | null;
  githubHandler: string | null;
  twitterHandler: string | null;
  telegramHandler: string | null;
  discordHandler: string | null;
  blueskyHandler: string | null;
  experiences: Array<{
    title: string;
    company: string;
    description: string | null;
    startDate: Date;
    endDate: Date | null;
    isModifiedByUser: boolean;
    isCurrent: boolean;
  }>;
  cvImport: {
    status: MemberCvImportStatus;
    payload: Prisma.JsonValue;
    uploadedAt: Date | null;
    updatedAt: Date;
  } | null;
};

export type SummaryExperience = {
  title: string;
  company: string;
  /** "3 years" or "since 2021" (`jobTime`). Left out when a date is missing. */
  time?: string;
  /** The skills that only this job names, so that `time` is theirs too. Left out without a `time`. */
  skills?: string[];
  description: string;
  isCurrent: boolean;
};

/** Exactly what is sent to the model about the person. */
export type SummaryData =
  | { role: string; skills: string[]; experiences: SummaryExperience[] }
  | { bio: string; experiences: SummaryExperience[] };

export type SummaryInput = {
  source: MemberAiSummarySource;
  data: SummaryData;
  inputHash: string;
  /** For the output checks. Holds the member's name: never sent, never logged. */
  name: NameMatcher;
};

/** Why there is nothing to summarise now. `CV_PROCESSING` ends by itself; the others need a change of the source. */
export type NoSummaryReason = 'CV_PROCESSING' | 'AI_WRITTEN_BIO' | 'NO_SOURCE';

export type SummaryInputResult = { input: SummaryInput; reason?: undefined } | { input: null; reason: NoSummaryReason };

const LABEL_MAX = 200;
const SKILL_MAX = 80;
const SKILLS_MAX = 80;
const EXPERIENCES_MAX = 40;

/**
 * Limits for the text as stored, before anything reads it. The API has none, and one candidate with 40 long jobs blocked
 * the process for 10 seconds on each read of the Candidates page (LAB-3783). A real CV is far below them.
 */
const RAW_ENTRIES_MAX = 200;
const RAW_LABEL_MAX = 500;
const RAW_SKILL_MAX = 200;
const RAW_PROSE_MAX = 10_000;
/** The bio and all descriptions of one person together, the newest job first. */
const RAW_PROSE_TOTAL = 30_000;

type RawExperience = {
  title: string;
  company: string;
  description: string;
  isCurrent: boolean;
  start: string;
  end: string;
  isMonthUnsure?: boolean;
};

/**
 * The source of a candidate's summary and the data to send (LAB-3740). Pure: the same member gives the same hash.
 *
 * A parsed CV wins. Without a usable one the bio is the source, but not a bio our own AI wrote. Experience alone is
 * no source.
 */
export function buildSummaryInput(member: SummaryMember, now: Date): SummaryInputResult {
  const cv = member.cvImport;
  const parsed = parsedCv(cv);
  if (parsed) return ready(member, MemberAiSummarySource.CV, parsed);

  if (cv?.status === MemberCvImportStatus.PROCESSING) {
    const since = cv.uploadedAt ?? cv.updatedAt;
    if (now.getTime() - since.getTime() < CV_PROCESSING_STALE_MS) return { input: null, reason: 'CV_PROCESSING' };
  }

  if (!toPlainText(member.bio)) return { input: null, reason: 'NO_SOURCE' };
  if (isAiWrittenBio(member.bio)) return { input: null, reason: 'AI_WRITTEN_BIO' };
  return ready(member, MemberAiSummarySource.PROFILE, {
    bio: member.bio ?? '',
    experiences: member.experiences.map((entry) => ({
      title: entry.title,
      company: entry.company,
      description: entry.description ?? '',
      isCurrent: entry.isCurrent,
      start: entry.startDate.toISOString(),
      end: entry.endDate?.toISOString() ?? '',
      isMonthUnsure: !entry.isModifiedByUser && [entry.startDate, entry.endDate].some(isFirstOfJanuary),
    })),
  });
}

/**
 * Whether the input has text of the CV: a job or a skill is left after the redaction (LAB-3783). A parse of only links or
 * empty HTML leaves nothing.
 */
export function hasCvText(input: SummaryInput): boolean {
  const { source, data } = input;
  if (source !== MemberAiSummarySource.CV || !('skills' in data)) return false;
  return [...data.skills, ...data.experiences.flatMap((entry) => [entry.title, entry.company, entry.description])].some(
    hasText
  );
}

/**
 * `hasCvText` of the member's input, for a list of members. The first skill that is left after the redaction is always in
 * the input, so with text in it the answer is yes, and the jobs are not redacted: that takes most of the time.
 */
export function readsCvText(member: SummaryMember, now: Date): boolean {
  const parsed = parsedCv(member.cvImport);
  if (!parsed) return false;
  if (parsed.skills?.length) {
    const name = matcherOf(member);
    for (const raw of parsed.skills.slice(0, RAW_ENTRIES_MAX)) {
      const skill = skillLabel(raw, name);
      if (!skill) continue;
      if (hasText(skill)) return true;
      break;
    }
  }
  const { input } = buildSummaryInput(member, now);
  return input !== null && hasCvText(input);
}

const hasText = (text: string) => /[\p{L}\p{N}]/u.test(text.split(NAME_PLACEHOLDER).join(' '));

const parsedCv = (cv: SummaryMember['cvImport']) =>
  cv?.status === MemberCvImportStatus.SUCCEEDED ? readCvPayload(cv.payload) : null;

const skillLabel = (skill: string, name: NameMatcher) =>
  cut(redactLabel(firstChars(skill, RAW_SKILL_MAX), name, 'skill'), SKILL_MAX);

const skillLabels = (skills: string[], name: NameMatcher) =>
  skills
    .slice(0, RAW_ENTRIES_MAX)
    .map((skill) => skillLabel(skill, name))
    .filter(Boolean);

const fieldLabel = (value: string | null | undefined, name: NameMatcher) =>
  cut(redactLabel(firstChars(value ?? '', RAW_LABEL_MAX), name), LABEL_MAX);

/** The role and the skills of the profile, with the redaction and the limits of the input. */
export function profileLabels(member: SummaryMember, role: string | null, skills: string[]) {
  const name = matcherOf(member);
  return { role: fieldLabel(role, name), skills: [...new Set(skillLabels(skills, name))].slice(0, SKILLS_MAX) };
}

function matcherOf(member: SummaryMember): NameMatcher {
  return nameMatcher(member.name, [
    member.linkedinHandler,
    member.githubHandler,
    member.twitterHandler,
    member.telegramHandler,
    member.discordHandler,
    member.blueskyHandler,
  ]);
}

type RawSource = { role?: string; skills?: string[]; bio?: string; experiences: RawExperience[] };

function ready(member: SummaryMember, source: MemberAiSummarySource, raw: RawSource): SummaryInputResult {
  const name = matcherOf(member);
  const label = (value: string | undefined) => fieldLabel(value, name);

  const labelled = newestFirst(raw.experiences.slice(0, RAW_ENTRIES_MAX))
    .slice(0, EXPERIENCES_MAX)
    .map((entry) => ({ ...entry, title: label(entry.title), company: label(entry.company) }));
  const role = label(raw.role);
  const skills = skillLabels(raw.skills ?? [], name).slice(0, SKILLS_MAX);
  const keep = [role, ...skills, ...labelled.flatMap((entry) => [entry.title, entry.company])].filter(Boolean);

  let left = RAW_PROSE_TOTAL;
  const prose = (value: string | undefined) => {
    const text = firstChars(value ?? '', Math.min(RAW_PROSE_MAX, left));
    left -= text.length;
    return redactProse(text, name, keep);
  };
  const bio = prose(raw.bio);
  const jobs = labelled.map((entry) => ({ ...entry, description: prose(entry.description) }));
  const ownSkills = skillsOfOneJob(skills, jobs);
  const experiences = jobs.map(
    ({ title, company, description, isCurrent, start, end, isMonthUnsure }, index): SummaryExperience => {
      // Without an employer there is nothing that an answer could tie the time to.
      const time = company && !isMonthUnsure ? jobTime(start, end, isCurrent) : '';
      const own = time ? ownSkills[index] : [];
      return { title, company, ...(time && { time }), ...(own.length && { skills: own }), description, isCurrent };
    }
  );
  // A bio of nothing but a link or the name is no source.
  if (source === MemberAiSummarySource.PROFILE && !/\p{L}{2}/u.test(bio.split(NAME_PLACEHOLDER).join(' '))) {
    return { input: null, reason: 'NO_SOURCE' };
  }
  const data = fitToCap(
    source === MemberAiSummarySource.CV ? { role, skills, experiences } : { bio, experiences },
    SUMMARY_INPUT_MAX_CHARS
  );
  const inputHash = createHash('sha256').update(JSON.stringify(data)).digest('hex');
  return { input: { source, data, inputHash, name } };
}

/** The employers, titles and skills as sent. A name inside one of them ("Morgan" in "JP Morgan") is not a leak. */
export function knownPhrases(data: SummaryData): string[] {
  const own = 'bio' in data ? [] : [data.role, ...data.skills];
  return [...own, ...data.experiences.flatMap((entry) => [entry.title, entry.company])].filter(Boolean);
}

/** All values the model saw, one per line. */
export function sentText(data: SummaryData): string {
  const own = 'bio' in data ? [data.bio] : [data.role, ...data.skills];
  return [...own, ...data.experiences.flatMap((entry) => [entry.title, entry.company, entry.description])].join('\n');
}

/** Current jobs first, then by start date. The other fields settle a tie, as the database returns rows in any order. */
function newestFirst(entries: RawExperience[]): RawExperience[] {
  const key = (entry: RawExperience) =>
    `${entry.title}\u0000${entry.company}\u0000${entry.description}\u0000${entry.end}\u0000${!!entry.isMonthUnsure}`;
  const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return [...entries].sort(
    (a, b) => Number(b.isCurrent) - Number(a.isCurrent) || compare(b.start, a.start) || compare(key(a), key(b))
  );
}

function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  const space = head.lastIndexOf(' ');
  return (space > max / 2 ? head.slice(0, space) : head).replace(/[\ud800-\udbff]$/, '');
}

/** Shortens the longest text until the JSON fits. When texts are short already, the oldest job goes. */
function fitToCap<T extends SummaryData>(data: T, max: number): T {
  const fitted: SummaryData = { ...data, experiences: data.experiences.map((entry) => ({ ...entry })) };
  for (let over = JSON.stringify(fitted).length - max; over > 0; over = JSON.stringify(fitted).length - max) {
    const longest = fitted.experiences.reduce<SummaryExperience | null>(
      (best, entry) => (entry.description.length > (best?.description.length ?? 0) ? entry : best),
      null
    );
    const bioLength = 'bio' in fitted ? fitted.bio.length : 0;
    if ('bio' in fitted && bioLength > 1000 && bioLength >= (longest?.description.length ?? 0)) {
      fitted.bio = cut(fitted.bio, Math.max(1000, Math.floor(bioLength * 0.8)));
    } else if (longest && longest.description.length > 300) {
      longest.description = cut(longest.description, Math.max(300, Math.floor(longest.description.length * 0.8)));
    } else if (fitted.experiences.length > 1) {
      fitted.experiences.pop();
    } else if ('skills' in fitted && fitted.skills.length > 1) {
      fitted.skills = fitted.skills.slice(0, -1);
    } else {
      break;
    }
  }
  return fitted as T;
}

/** The LinkedIn import stores a date with only a year ("2019") as 1 January, on a row that the member has not edited. */
const isFirstOfJanuary = (date: Date | null) => !!date && date.getUTCMonth() === 0 && date.getUTCDate() === 1;

/** The stored parse of the CV. It is JSON, so nothing about its shape is taken for granted. */
function readCvPayload(payload: Prisma.JsonValue): RawSource | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const record = payload as Record<string, unknown>;
  const text = (value: unknown) => (typeof value === 'string' ? value : '');
  const experiences = (Array.isArray(record.experiences) ? record.experiences : [])
    .filter((entry): entry is Record<string, unknown> => !!entry && typeof entry === 'object')
    .map((entry) => ({
      title: text(entry.title),
      company: text(entry.company),
      description: text(entry.description),
      isCurrent: entry.isCurrent === true,
      start: text(entry.startDate),
      end: text(entry.endDate),
    }))
    .filter((entry) => entry.title || entry.company || entry.description);
  const skills = (Array.isArray(record.skills) ? record.skills : []).map(text).filter(Boolean);
  if (experiences.length === 0 && skills.length === 0) return null;
  return { role: text(record.role), skills, experiences };
}
