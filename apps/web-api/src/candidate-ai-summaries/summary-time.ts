import type { SummaryData, SummaryExperience } from './summary-input';
import { companySpellings, SAME_THING } from './summary-spellings';
import { exactRanges, foldAccents, Range } from './summary-text';

// --- The time in the data ---------------------------------------------------------------------------------------------

const DATE = /^((?:19|20)\d{2})-(0[1-9]|1[0-2])(?![0-9])/;

const counted = (count: number, unit: string) => (count > 0 ? `${count} ${unit}${count > 1 ? 's' : ''}` : '');

/**
 * How long a job took ("3 years", "1 year 4 months"), or since when it goes on ("since 2021"). The dates are "2019-01" or
 * an ISO date. Empty when a date is missing. It counts the first and the last month, as the profile page does. A current
 * job has no length: it would change every month, and the hash with it (LAB-3786).
 */
export function jobTime(start: string, end: string, isCurrent: boolean): string {
  const from = DATE.exec(start);
  if (!from) return '';
  if (isCurrent) return `since ${from[1]}`;
  const to = DATE.exec(end);
  if (!to) return '';
  const months = (Number(to[1]) - Number(from[1])) * 12 + Number(to[2]) - Number(from[2]);
  // Within one month nobody knows the length.
  if (months < 1) return '';
  const total = months + 1;
  return [counted(Math.floor(total / 12), 'year'), counted(total % 12, 'month')].filter(Boolean).join(' ');
}

const LATIN = /[\p{Script=Latin}\p{N}_]/u;
/** Also "C" in "C++" and "JS" in "Node.js". */
const LATIN_OR_SIGN = /[\p{Script=Latin}\p{N}_+#.]/u;

function mentions(text: string, word: string, isStrict: boolean): boolean {
  const before = isStrict ? LATIN_OR_SIGN : LATIN;
  for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) {
    const next = text[at + word.length] ?? '';
    const isWhole =
      !(LATIN.test(word[0]) && before.test(text[at - 1] ?? '')) &&
      !(LATIN.test(word[word.length - 1]) && LATIN.test(next)) &&
      !(isStrict && /[+#]/.test(next));
    if (isWhole) return true;
  }
  return false;
}

/** The other names of a skill too: "Postgres" in another job means that "PostgreSQL" is not of one job only. */
const namesOf = (skill: string) => [skill, ...SAME_THING.filter((group) => group.includes(skill)).flat()];

/**
 * Per job, the skills that this job names and no other one does: only they have the time of the job. Anything unclear
 * leaves the skill without a time.
 */
export function skillsOfOneJob(skills: string[], jobs: Array<{ title: string; description: string }>): string[][] {
  const texts = jobs.map((job) => foldAccents(`${job.title}\n${job.description}`));
  const lower = texts.map((text) => text.toLowerCase());
  const found: string[][] = jobs.map(() => []);
  for (const skill of new Set(skills)) {
    const word = foldAccents(skill);
    if (!word) continue;
    const names = namesOf(word.toLowerCase());
    const of = lower.flatMap((text, index) => (names.some((name) => mentions(text, name, false)) ? [index] : []));
    if (of.length !== 1) continue;
    // "Go" is a skill and "go" is a verb.
    const isNamed =
      word.length <= 3 ? mentions(texts[of[0]], word, true) : mentions(lower[of[0]], word.toLowerCase(), true);
    if (isNamed) found[of[0]].push(skill);
  }
  return found;
}

// --- The time in an answer --------------------------------------------------------------------------------------------

const WORDS = (
  'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen ' +
  'eighteen nineteen twenty'
).split(' ');
const TENS = ['twenty', 'thirty', 'forty', 'fifty'];
const NUMBER = `(?:\\d+(?:[.,]\\d+)?|(?:${TENS.join('|')})[- ](?:${WORDS.slice(0, 9).join('|')})|${[
  ...WORDS,
  ...TENS,
].join('|')})`;
const UNIT = '(?:years?|yrs?|months?|mos?)\\b';
const VAGUE = '(?:several|many|multiple|few|some|couple of|dozen|half an?)';
const LENGTH = `${NUMBER} ${UNIT}(?:(?:,? and|,)? ${NUMBER} ${UNIT})?`;
/** Everything that says how long or since when, also what no answer may say. */
const ANY_TIME = new RegExp(
  `\\b(?:${LENGTH}(?! and a half)|(?:${NUMBER}|${VAGUE})\\+?(?: or more| plus| and a half)?[- ]?${UNIT}|(?:for|spent) an? (?:full |whole )?(?:year|month)\\b` +
    '|half an? decade\\b|decades?\\b|since (?:[a-z]+,? ){0,2}(?:19|20)\\d{2}\\b)',
  'gi'
);
const EXACT_LENGTH = new RegExp(`^(${NUMBER}) (${UNIT})(?:(?:,? and|,)? (${NUMBER}) (${UNIT}))?$`, 'i');
/** Words that make another claim of an exact time. */
const NOT_EXACT_BEFORE =
  /\b(?:over|(?:more|less|fewer) than|nearly|almost|about|around|at (?:least|most)|up to|approximately|approx\.?|roughly|under|close to|some|past|last|first|next|another|additional|further|total of|combined|every|each|per|within|only|just)\s*(?:the |an? )?$|[~≈<>]\s?$/i;
const NOT_EXACT_AFTER = /^(?:[+/-]|,? (?:ago|later|earlier|old|or (?:more|less|so)|plus|and a half)\b)/i;

type TimeInText = { start: number; end: number; value: string };

function numberOf(text: string): number {
  if (/^\d/.test(text)) return Number(text.replace(',', '.'));
  const [first, second] = text.toLowerCase().split(/[- ]/);
  const tens = TENS.indexOf(first);
  return (tens >= 0 ? (tens + 2) * 10 : WORDS.indexOf(first) + 1) + (second ? WORDS.indexOf(second) + 1 : 0);
}

/** "3 years", "three years" and "36 months" are one value. Empty for a time that is not exact. */
function valueOf(time: string): string {
  const since = /^since (\d{4})$/i.exec(time);
  if (since) return `since ${since[1]}`;
  const match = EXACT_LENGTH.exec(time);
  if (!match) return '';
  const [, count, unit, moreCount, moreUnit] = match;
  const isYear = (word: string) => /^y/i.test(word);
  // "2 months 3 years" is no length.
  if (moreUnit && (!isYear(unit) || isYear(moreUnit))) return '';
  const months = numberOf(count) * (isYear(unit) ? 12 : 1) + (moreCount ? numberOf(moreCount) : 0);
  return Number.isInteger(numberOf(count)) && Number.isInteger(months) ? `${months} months` : '';
}

function timesIn(text: string): TimeInText[] {
  return [...text.matchAll(ANY_TIME)].map((match) => {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    const isExact = !NOT_EXACT_BEFORE.test(text.slice(0, start)) && !NOT_EXACT_AFTER.test(text.slice(end));
    return { start, end, value: isExact ? valueOf(match[0]) : '' };
  });
}

/** An employer or a skill in the text, with the times that the data has for it. */
type Subject = { start: number; end: number; values: Set<string>; jobs: SummaryExperience[] };

const valuesOf = (jobs: SummaryExperience[]) => new Set(jobs.flatMap((job) => (job.time ? [valueOf(job.time)] : [])));

function subjectsIn(text: string, jobsOf: Map<string, SummaryExperience[]>): Subject[] {
  const folded = foldAccents(text);
  return exactRanges(text, [...jobsOf.keys()])
    .filter(([, end]) => !/[+#]/.test(text[end] ?? ''))
    .map(([start, end]) => {
      const jobs = jobsOf.get(folded.slice(start, end)) ?? [];
      return { start, end, jobs, values: valuesOf(jobs) };
    });
}

function groupBy(entries: Array<[string, SummaryExperience[]]>): Map<string, SummaryExperience[]> {
  const groups = new Map<string, SummaryExperience[]>();
  for (const [name, jobs] of entries) {
    const key = foldAccents(name);
    if (key) groups.set(key, [...(groups.get(key) ?? []), ...jobs]);
  }
  return groups;
}

const JOINED = /^,? ?(?:and |& ?)?(?:(?:at|for|in|with) )?(?:the )?$/i;
const RIGHT_BEFORE = /\b(?:at|with|for|within|inside|in|from|of|on|using) (?:the )?$/i;
const RIGHT_AFTER = /^(?: \(| for (?:the )?| )$/i;
const OTHER_CLAUSE = /[,;:.()]|\b(?:and|then|before|after|while)\b/i;

/**
 * What a time is about: "5 years at A", "at A for 5 years", "A and B since 2021" (both). Empty when that is not clear.
 * All of `subjects` and `times` stand in one sentence.
 */
function subjectsOf(time: TimeInText, text: string, subjects: Subject[], times: TimeInText[]): Subject[] {
  const hasTime = (from: number, to: number) => times.some((other) => from <= other.start && other.end <= to);
  const before = subjects.filter((subject) => subject.end <= time.start);
  const after = subjects.filter((subject) => subject.start >= time.end);
  const previous = before[before.length - 1];
  const next = after[0];
  const toPrevious = previous && !hasTime(previous.end, time.start) ? text.slice(previous.end, time.start) : null;
  const toNext = next && !hasTime(time.end, next.start) ? text.slice(time.end, next.start) : null;

  const forwards = () => {
    const group = [next];
    for (const subject of after.slice(1)) {
      const last = group[group.length - 1];
      if (!JOINED.test(text.slice(last.end, subject.start))) break;
      // "5 years at A and B since 2021": the second one has a time of its own.
      const following = times.find((other) => other.start >= subject.end);
      if (following && RIGHT_AFTER.test(text.slice(subject.end, following.start))) break;
      group.push(subject);
    }
    return group;
  };
  const backwards = () => {
    const group = [previous];
    for (const subject of before.slice(0, -1).reverse()) {
      if (!JOINED.test(text.slice(subject.end, group[0].start))) break;
      const own = [...times].reverse().find((other) => other.end <= subject.start);
      if (
        own &&
        RIGHT_BEFORE.test(text.slice(own.end, subject.start)) &&
        !OTHER_CLAUSE.test(text.slice(own.end, subject.start))
      )
        break;
      group.unshift(subject);
    }
    return group;
  };

  if (toPrevious !== null && RIGHT_AFTER.test(toPrevious)) return backwards();
  if (toNext !== null && RIGHT_BEFORE.test(toNext) && !OTHER_CLAUSE.test(toNext)) return forwards();
  if (toPrevious !== null) return backwards();
  // "Since 2021, runs payroll and budgets at A."
  const isOpening = /(?:^|[.!?;]\s+)(?:for |in )?$/i.test(text.slice(0, time.start));
  return toNext !== null && isOpening ? forwards() : [];
}

export type TimeCheck = {
  /** The times that the data has, with the "of" after them. Other checks must not read them as a metric. */
  allowed: Range[];
  /** The first time that the data does not have for that employer or skill. */
  wrong: string | null;
};

/**
 * Every time in `text` must be one that the code put in the data for the employer in that sentence or, in a sentence
 * without an employer, for the skill (LAB-3786). `names` are ranges of `text` that are names themselves.
 */
export function checkTimes(text: string, data: SummaryData, names: Range[]): TimeCheck {
  const times = timesIn(text).filter(({ start, end }) => !names.some(([from, to]) => from <= start && end <= to));
  if (times.length === 0) return { allowed: [], wrong: null };

  const jobs = data.experiences;
  const employers = subjectsIn(
    text,
    groupBy(
      jobs.flatMap((job) => companySpellings(job.company).map((name): [string, SummaryExperience[]] => [name, [job]]))
    )
  );
  const allSkills = 'bio' in data ? [] : data.skills;
  const skills = subjectsIn(
    text,
    groupBy(
      allSkills.map((skill): [string, SummaryExperience[]] => [
        skill,
        jobs.filter((job) => job.skills?.includes(skill)),
      ])
    )
  );

  // A full stop inside an employer ("Cal.com, Inc. ") ends no sentence.
  const ends = [...text.matchAll(/[.!?;](?=\s)/g)]
    .map((match) => match.index ?? 0)
    .filter((at) => !employers.some(({ start, end }) => start <= at && at < end));

  const allowed: Range[] = [];
  for (const time of times) {
    const from = Math.max(0, ...ends.filter((at) => at < time.start).map((at) => at + 1));
    const to = ends.find((at) => at >= time.end) ?? text.length;
    const inSentence = <T extends { start: number; end: number }>(all: T[]) =>
      all.filter(({ start, end }) => from <= start && end <= to);
    const own = inSentence(employers);
    const about = subjectsOf(time, text, own.length > 0 ? own : inSentence(skills), inSentence(times));

    // "5 years of Go at A": the job at A must have that skill too.
    const skill = own.length > 0 ? skills.find((entry) => isLengthOf(text.slice(time.end, entry.start))) : undefined;
    const isRight =
      time.value !== '' &&
      about.length > 0 &&
      about.every(
        ({ values, jobs: at }) => values.has(time.value) && (!skill || at.some((job) => skill.jobs.includes(job)))
      );
    if (!isRight) return { allowed, wrong: text.slice(time.start, time.end) };
    const of = /^ of\b/.exec(text.slice(time.end))?.[0].length ?? 0;
    allowed.push([time.start, time.end + of]);
  }
  return { allowed, wrong: null };
}

const isLengthOf = (between: string) =>
  /^ (?:of|using|with)(?: (?:work|experience)(?: (?:in|with|of))?)? $/i.test(between);
