import type { SummaryData, SummaryExperience } from './summary-input';
import { employerNames, SAME_THING } from './summary-spellings';
import { anyCaseRanges, exactRanges, foldAccents, Range } from './summary-text';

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

/** Any word for a length of time. In an answer it may only be part of a time of the data, copied as it is. */
const TIME_WORD =
  /(?<![a-z])(?:multi-?)?(?:years?|yrs?|months?|decades?|century|centuries)(?:long)?(?![a-z])|(?<=\d\s?)(?:y|mos?)(?![a-z])|\bsince (?:[^\s.;]+ ){0,3}(?:19|20)\d{2}\b/gi;
/** Whole phrases with such a word that name no length. "One academic year" and "a full fiscal year" do name one. */
const NO_LENGTH =
  /(?<![\w-])(?:(?:year|month)[- ]end|end[- ]of[- ](?:the )?year|once a year|(?:per|each) (?:year|month)|every month|(?<!\b(?:an?|one|two|three|four|five|six|half|full|whole|entire|past|last|\d+) )(?:fiscal|financial|academic) year)(?![\w-])/gi;
/** What may stand before a length. A list of the forbidden words ("over", "upwards of") would never be complete. */
const BEFORE_LENGTH =
  /(?:^|[,;:(–—]\s?|\s-\s|\b(?:for|spent|spending|with|and|worked|has|having|each|after|formerly|previously|tenure of)\s(?:the\s)?)$/i;
const NOT_BEFORE =
  /\b(?:years?|months?),? (?:and )?$|\b(?:almost|nearly|about|around|roughly|approximately|not|over|well|least|most) (?:\w+ )?$/i;
const NOT_AFTER =
  /^(?:[/–—-]|\s?[+~]|,? (?:ago|later|earlier|old|or|plus|total|overall|combined|altogether|so far|in (?:total|all)|and (?:a half|counting|more|up|over)|give or take)\b)/i;
const NO_BREAK_SPACES = /[\u00a0\u2007\u2009\u202f]/g;

type TimeInText = { start: number; end: number; value: string };

/** "2 years 10 months" is also "2 years and 10 months" and "2 years, 10 months" (LAB-3806). */
const JOINED_MONTHS = /(?<=years?)(?:,| and) (?=\d)/i;

/** The times of the data that stand in `text`, spelled as they are there and with nothing that changes them. */
function timesIn(text: string, jobs: SummaryExperience[]): TimeInText[] {
  const phrases = [...new Set(jobs.flatMap((job) => job.time ?? []))].sort((a, b) => b.length - a.length);
  if (phrases.length === 0) return [];
  const pattern = new RegExp(
    `(?<![\\w.,/+-])(?:${phrases
      .map((phrase) => phrase.replace(/(years?) (?=\d)/, '$1(?:,| and)? '))
      .join('|')})(?!\\w)`,
    'gi'
  );
  return [...text.matchAll(pattern)].flatMap((match) => {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    const before = text.slice(0, start);
    const value = match[0].toLowerCase().replace(JOINED_MONTHS, ' ');
    const isPlain = value.startsWith('since') || BEFORE_LENGTH.test(before);
    return isPlain && !NOT_BEFORE.test(before) && !NOT_AFTER.test(text.slice(end)) ? [{ start, end, value }] : [];
  });
}

/** An employer or a skill in the text, with the times that the data has for it. */
type Subject = { start: number; end: number; values: Set<string>; jobs: SummaryExperience[] };

const toSubject = (start: number, end: number, jobs: SummaryExperience[]): Subject => ({
  start,
  end,
  jobs,
  values: new Set(jobs.flatMap((job) => job.time ?? [])),
});

/** The employers in `text`, in any case and also by their short names (`employerNames`). */
export function employersIn(text: string, jobs: SummaryExperience[]): Subject[] {
  const folded = foldAccents(text);
  const byName = groupBy(
    jobs.flatMap((job) =>
      employerNames(job.company).map((name): [string, SummaryExperience[]] => [foldAccents(name).toLowerCase(), [job]])
    )
  );
  return anyCaseRanges(text, [...byName.keys()]).flatMap(([start, end]) => {
    const named = folded.slice(start, end);
    const at = byName.get(named.toLowerCase()) ?? [];
    // "A" is a word too, so one letter is an employer only after "at".
    if (named.length === 1 && !/\b(?:at|for|with|from|joined) $/i.test(text.slice(0, start))) return [];
    // "a notion" is not the employer "NOTION", and "go" is not "GO".
    const isCopied = at.some((job) => foldAccents(job.company).includes(named));
    const isName = isCopied || (named.length > 2 && /[A-Z0-9]|[^\u0000-\u007f]/.test(named));
    return isName ? [toSubject(start, end, at)] : [];
  });
}

/** The skills in `text`, spelled as in the data ("Go", not "go"), or another name of the same thing ("Postgres"). */
function skillsIn(text: string, skills: string[], jobs: SummaryExperience[]): Subject[] {
  const folded = foldAccents(text);
  const spelled = (skill: string) => [
    skill,
    ...namesOf(foldAccents(skill).toLowerCase()).flatMap((name) => {
      const capital = name.slice(0, 1).toUpperCase() + name.slice(1);
      return name.length <= 3 ? [name.toUpperCase(), capital] : [name, capital];
    }),
  ];
  const byName = groupBy(
    skills.flatMap((skill) => {
      const of = jobs.filter((job) => job.skills?.includes(skill));
      const names = new Set(spelled(skill).map(foldAccents));
      return [...names].map((name): [string, SummaryExperience[]] => [name, of]);
    })
  );
  return exactRanges(text, [...byName.keys()])
    .filter(([, end]) => !/[+#]/.test(text[end] ?? ''))
    .map(([start, end]) => toSubject(start, end, byName.get(folded.slice(start, end)) ?? []));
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
/** "Joined A after 5 years at B": such a time is of what comes next, never of the employer before it. */
const OF_NEXT = /\b(?:after|formerly|previously) (?:(?:an?|the) tenure of )?(?:the )?$/i;
/** "Former engineer (5 years) at A": the time stands behind the title. */
const AFTER_TITLE = /^\) at (?:the )?$/i;
const OTHER_CLAUSE = /[,;:.()]|\b(?:and|then|before|after|while)\b/i;

/**
 * What a time is about: "5 years at A", "at A for 5 years", "A and B since 2021" (both). Empty when that is not clear.
 * All of `subjects` and `times` stand in one sentence.
 */
function subjectsOf(
  time: TimeInText,
  text: string,
  subjects: Subject[],
  times: TimeInText[],
  ofSkills: Subject[] = []
): Subject[] {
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
  // The "and" in "5 years of Go and Terraform at X" starts no other clause.
  const afterSkills = Math.max(time.end, ...ofSkills.map((skill) => skill.end));
  if (toNext !== null && RIGHT_BEFORE.test(toNext) && !OTHER_CLAUSE.test(text.slice(afterSkills, next.start))) {
    return forwards();
  }
  if (toNext !== null && AFTER_TITLE.test(toNext)) return forwards();
  if (OF_NEXT.test(text.slice(0, time.start))) return [];
  // "At X, wrote Go for 5 years." and "Engineer at X, 5 years.", but not "At X, with 5 years in the industry".
  const endsClause = /^\s?(?:[.,;)]|$)/.test(text.slice(time.end));
  if (toPrevious !== null && (!OTHER_CLAUSE.test(toPrevious) || endsClause)) return backwards();
  // "Since 2021, runs payroll and budgets at A."
  const isOpening = /(?:^|[.!?;]\s+)(?:for |in )?$/i.test(text.slice(0, time.start));
  return toNext !== null && isOpening ? forwards() : [];
}

/**
 * Why a time was refused, for the log only (LAB-3806): fixed words, so nothing of the answer gets there.
 * - `no-employer`: a time of the data, in a sentence with no employer of the data as the checks know its name;
 * - `unclear`: the employer is there, but the sentence does not tie the time to it;
 * - `other-value`: the time is that of another job, or the job does not name the skill beside it;
 * - `not-a-known-time`: no job has this time, or a word such as "over" changes it.
 */
export type TimeCause = 'no-employer' | 'unclear' | 'other-value' | 'not-a-known-time';
/** `employerStart`: the sentence has the first two words of an employer, so "no-employer" may be a shortened name. */
export type TimeMiss = { cause: TimeCause; employerStart: boolean };

export type TimeCheck = {
  /** The times that the data has, with the "of" after them. Other checks must not read them as a metric. */
  allowed: Range[];
  /** The first time that the data does not have for that employer or skill. */
  wrong: string | null;
  /** Set when `wrong` is. It explains the decision and is no part of it. */
  miss?: TimeMiss;
};

/** "The Copper Ladle Restaurant" -> "Copper Ladle", "Harrow & Pell Ltd" -> "Harrow & Pell". */
const FIRST_TWO_WORDS = /^(?:the\s+)?([\p{L}\p{N}]\S*(?:\s+[^\p{L}\p{N}\s]+)*\s+[\p{L}\p{N}]\S*)/iu;

function hasEmployerStart(sentence: string, jobs: SummaryExperience[]): boolean {
  const starts = jobs.flatMap((job) => FIRST_TWO_WORDS.exec(job.company)?.[1].replace(/[^\p{L}\p{N}]+$/u, '') ?? []);
  return employersIn(sentence, jobs).length > 0 || anyCaseRanges(sentence, starts).length > 0;
}

/**
 * Every time in `text` must be one that the code put in the data for the employer in that sentence or, in a sentence
 * without an employer, for the skill (LAB-3786). `names` are ranges of `text` that are names themselves.
 */
export function checkTimes(raw: string, data: SummaryData, names: Range[]): TimeCheck {
  const text = raw.replace(NO_BREAK_SPACES, ' ');
  const jobs = data.experiences;
  const employers = employersIn(text, jobs);
  const isInName = (start: number, end: number) =>
    [...names, ...employers.map((at): Range => [at.start, at.end])].some(([from, to]) => from <= start && end <= to);
  const noLength = [...text.matchAll(NO_LENGTH)].map(
    (match): Range => [match.index ?? 0, (match.index ?? 0) + match[0].length]
  );
  const times = timesIn(text, jobs).filter(({ start, end }) => !isInName(start, end));

  // A full stop inside an employer ("Cal.com, Inc. ") ends no sentence.
  const ends = [...text.matchAll(/[.!?;](?=\s)/g)]
    .map((match) => match.index ?? 0)
    .filter((at) => !employers.some(({ start, end }) => start <= at && at < end));
  const sentenceOf = (start: number, end: number): Range => [
    Math.max(0, ...ends.filter((at) => at < start).map((at) => at + 1)),
    ends.find((at) => at >= end) ?? text.length,
  ];
  const missOf = (cause: TimeCause, start: number, end: number): TimeMiss => ({
    cause,
    employerStart: hasEmployerStart(text.slice(...sentenceOf(start, end)), jobs),
  });

  for (const match of text.matchAll(TIME_WORD)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    const isKnown = times.some((time) => time.start <= start && end <= time.end);
    const isPhrase = noLength.some(([from, to]) => from <= start && end <= to);
    if (!isKnown && !isPhrase && !isInName(start, end)) {
      return { allowed: [], wrong: match[0], miss: missOf('not-a-known-time', start, end) };
    }
  }
  const skills = 'bio' in data ? [] : skillsIn(text, data.skills, jobs);

  const allowed: Range[] = [];
  for (const time of times) {
    const [from, to] = sentenceOf(time.start, time.end);
    const inSentence = <T extends { start: number; end: number }>(all: T[]) =>
      all.filter(({ start, end }) => from <= start && end <= to);
    const own = inSentence(employers);
    // "5 years of Go and Kafka at A", "Go for 5 years at A": the job at A must have these skills too.
    const used = own.length > 0 ? skillsAt(time, text, skills) : [];
    const about = subjectsOf(time, text, own.length > 0 ? own : inSentence(skills), inSentence(times), used);

    const isRight =
      about.length > 0 &&
      about.every(
        ({ values, jobs: at }) =>
          values.has(time.value) && used.every((skill) => at.some((job) => skill.jobs.includes(job)))
      );
    if (!isRight) {
      const cause = own.length === 0 ? 'no-employer' : about.length === 0 ? 'unclear' : 'other-value';
      return { allowed, wrong: text.slice(time.start, time.end), miss: missOf(cause, time.start, time.end) };
    }
    const of = /^ of\b/.exec(text.slice(time.end))?.[0].length ?? 0;
    allowed.push([time.start, time.end + of]);
  }
  return { allowed, wrong: null };
}

const USING = /^ (?:of|using|with|in)(?: (?:work|experience)(?: (?:in|with|of))?| (?!\w*ing\b)[a-z-]+)? $/;

/** The skills that a time is said of, in a sentence that names an employer too. */
function skillsAt(time: TimeInText, text: string, skills: Subject[]): Subject[] {
  const before = skills.filter((skill) => text.slice(skill.end, time.start) === ' for ');
  if (/^\) at /i.test(text.slice(time.end))) {
    // "Go and Kafka (5 years) at A" is about the skills, not about a title.
    let from = time.start;
    for (const skill of skills.filter((at) => at.end <= time.start).reverse()) {
      const gap = text.slice(skill.end, from);
      if (from === time.start ? gap !== ' (' : !JOINED.test(gap)) break;
      before.push(skill);
      from = skill.start;
    }
  }
  const after = skills.filter((skill) => skill.start >= time.end);
  if (after.length === 0 || !USING.test(text.slice(time.end, after[0].start))) return before;
  const group = [after[0]];
  for (const skill of after.slice(1)) {
    if (!JOINED.test(text.slice(group[group.length - 1].end, skill.start))) break;
    group.push(skill);
  }
  return [...before, ...group];
}
