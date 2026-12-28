import { SummaryData, SummaryExperience } from './summary-input';
import { companySpellings } from './summary-spellings';
import { anyCaseRanges, exactRanges, foldAccents } from './summary-text';

export type TenseViolation = { code: 'ENDED_JOB_IN_PRESENT' | 'CURRENT_JOB_IN_PAST'; match: string };

/** Present and past of the verbs that describe a job. In the past they say that the job, or the work, is over. */
const JOB_VERBS = (
  'works worked builds built writes wrote develops developed designs designed runs ran leads led manages managed ' +
  'maintains maintained operates operated keeps kept makes made handles handled answers answered tests tested ' +
  'supports supported helps helped teaches taught trains trained plans planned organises organised organizes ' +
  'organized coordinates coordinated prepares prepared analyses analysed analyzes analyzed researches researched ' +
  'reviews reviewed monitors monitored administers administered automates automated deploys deployed implements ' +
  'implemented improves improved integrates integrated advises advised assists assisted delivers delivered produces ' +
  'produced documents documented edits edited translates translated mentors mentored supervises supervised directs ' +
  'directed oversees oversaw owns owned processes processed reports reported optimises optimised optimizes optimized ' +
  'models modelled programs programmed configures configured serves served sells sold drafts drafted draws drew ' +
  'conducts conducted performs performed provides provided' +
  ' contributes contributed collaborates collaborated is was'
).split(' ');
/** The past forms are common openings that do not say that the job is over: "Focused on pipelines at X". */
const PRESENT_ONLY = ['focuses', 'specialises', 'specializes'];
/** Done once: "Founded the design team at X" is right in the past about a present job too. */
const ONE_TIME_VERBS = (
  'creates created launches launched starts started founds founded joins joined moves moved migrates migrated ' +
  'replaces replaced introduces introduced ships shipped adds added'
).split(' ');

const every2nd = (verbs: string[], from: 0 | 1) => verbs.filter((_, index) => index % 2 === from);
const PRESENT = new Set([...every2nd([...JOB_VERBS, ...ONE_TIME_VERBS], 0), ...PRESENT_ONLY]);
const PAST_OF_JOB = new Set(every2nd(JOB_VERBS, 1));
const PAST = new Set([...PAST_OF_JOB, ...every2nd(ONE_TIME_VERBS, 1)]);

/** Stands for the employer, so that the words of its name are not read as part of the sentence. */
const EMPLOYER = '\uE000';
const AT_EMPLOYER = new RegExp(`\\b(?:at|for|within|inside) (?:the )?${EMPLOYER}|${EMPLOYER}['’]s\\b`, 'i');

const ADVERBS = '(?:(?:currently|now|also|still|previously|formerly) )*';
/** The verb of the person: at the start ("Writes...", "At X, writes...") or after "who". Elsewhere "reports" is a noun. */
const PERSON_VERBS = [
  new RegExp(`^(?:(?:as|at|for|in|within|inside) [^,]+, )?${ADVERBS}([a-z]+)`, 'i'),
  new RegExp(`\\bwho ${ADVERBS}([a-z]+)`, 'i'),
];
const joined = (verbs: Set<string>) =>
  new RegExp(`(?:\\band|\\bthen|,) (?:also |then |now )?(?:${[...verbs].join('|')})\\b`, 'i');
const AND_PAST = joined(PAST);
const AND_PRESENT = joined(PRESENT);

/**
 * "Has written map tiles at X" reads as a job that goes on (LAB-3806). Only the person's own "has": at the start, after
 * "who", or joined with "and" when no "that" or "which" comes before it.
 */
const HAS_DONE = new RegExp(
  `(?:^(?:(?:as|at|for|in|within|inside) [^,]+, )?|\\bwho |^(?:(?!\\b(?:that|which)\\b).)*?\\band )` +
    `((?:has|have) (?:(?:also|now|[a-z]+ly) )*(?!(?:need|advanced|detailed|related|limited|varied)\\b)` +
    `(?:[a-z]+ed|been|run|kept|built|written|made|taught|drawn|sold|overseen|held|taken|done|given|set|spent|driven|grown|brought|shown|begun))\\b`,
  'i'
);
const NOT_ANY_MORE = /\b(?:previously|formerly)\b/i;

// No "i" flag: "Now" inside a sentence is a name.
const NOW = /\b(?:currently|now)\b|^(?:Currently|Now)\b/;
const STILL = /\b(?:currently|now|still|today|ongoing|continues?)\b/i;
const OTHER_TIME = /\b(?:before|after|earlier|prior|until)\b/i;
const FORMERLY = /\b(?:former|formerly|previous|previously|past)\b/i;

const names = (text: string, companies: string[]) => exactRanges(text, companies.flatMap(companySpellings));

/**
 * A point that writes about an ended job as if it goes on, or about a current job as if it ended (LAB-3740). It reads
 * only sentences that name one of the two kinds of employer and tie the verb to it, so it misses some. An employer
 * with an ended and a current job is skipped.
 */
export function wrongTense(point: string, experiences: SummaryExperience[]): TenseViolation | null {
  const ended = experiences.filter((job) => job.company && !job.isCurrent).map((job) => job.company);
  const current = experiences.filter((job) => job.company && job.isCurrent).map((job) => job.company);
  const inEnded = names(point, ended);
  const inCurrent = names(point, current);
  if (inEnded.length > 0 === inCurrent.length > 0) return null;

  const isCurrent = inCurrent.length > 0;
  const named = isCurrent ? inCurrent : inEnded;
  const spelled = named.map(([start, end]) => foldAccents(point).slice(start, end));
  // "Google" may be short for "Google DeepMind", where the job is of the other kind.
  if (spelled.some((name) => names((isCurrent ? ended : current).join('\n'), [name]).length > 0)) return null;

  let text = '';
  let from = 0;
  for (const [start, end] of named) {
    text += point.slice(from, start) + EMPLOYER;
    from = end;
  }
  text += point.slice(from);

  // Finished work in a present job is right in the past when the candidate writes about it so. "Worked at" is not.
  const isPastInSource = experiences.some(
    (job) =>
      job.isCurrent &&
      names(point, [job.company]).length > 0 &&
      job.description.split(/[^\p{L}]+/u).some((word) => PAST.has(word.toLowerCase()))
  );

  for (const sentence of text.split(/(?<=[.!?;])\s+/)) {
    if (!AT_EMPLOYER.test(sentence)) continue;
    const hasDone = !isCurrent && !NOT_ANY_MORE.test(sentence) && HAS_DONE.exec(sentence)?.[1];
    if (hasDone) return { code: 'ENDED_JOB_IN_PRESENT', match: hasDone.toLowerCase() };
    if (OTHER_TIME.test(sentence)) continue;
    const verbs = PERSON_VERBS.map((pattern) => pattern.exec(sentence)?.[1].toLowerCase() ?? '');
    const present = verbs.find((verb) => PRESENT.has(verb));
    if (isCurrent) {
      const past = verbs.find((verb) => PAST_OF_JOB.has(verb) && (verb === 'worked' || !isPastInSource));
      if (past && !present && !STILL.test(sentence) && !AND_PRESENT.test(sentence)) {
        return { code: 'CURRENT_JOB_IN_PAST', match: past };
      }
    } else if (!FORMERLY.test(sentence) && !verbs.some((verb) => PAST.has(verb)) && !AND_PAST.test(sentence)) {
      const match = present ?? NOW.exec(sentence)?.[0];
      if (match) return { code: 'ENDED_JOB_IN_PRESENT', match };
    }
  }
  return null;
}

/** "Using support skills": it names a skill and says nothing. "Using Go" and "skilled in Go" are facts. */
const SKILL_FILLER =
  /\b(?:using|utili[sz]ing|applying|leveraging|demonstrating|showcasing) (?:(?!and\b|or\b)[\p{L}\p{N}+#./-]+ ){1,3}(?:skills|expertise|abilities|know-how)(?=[.,;]|$| (?:and|at|for|to|in|on|while|as|from|when|with)\b)/giu;

/** The first filler of `text`. A name that ends with such a word ("Claude Skills") is a fact when the data has it. */
export function skillFiller(text: string, knownNames: string[]): string | null {
  const inNames = exactRanges(text, knownNames);
  for (const match of text.matchAll(SKILL_FILLER)) {
    const end = (match.index ?? 0) + match[0].length;
    if (!inNames.some(([from, to]) => from < end && end <= to)) return match[0];
  }
  return null;
}

/** Only a title that names a person: "Design" as a title is also a skill. */
const ROLE_NOUN = /(?:er|or|ist|yst|ant|ian|ect|ead|ern|(?<!m)ent|(?<=\bm)an)$/i;
/** The same for "CTO", "Head of Product" and "VP of Engineering". */
const ROLE_OF = /^C[A-Z]{1,2}O$|^(?:head|director|[SE]?VP|vice president|chief)(?: of .+)?$/i;
const LEVEL = /^(?:senior|junior|lead|staff|principal|sr\.?|jr\.?) /i;
/** "Software Engineer II", "Software Engineer 2". */
const GRADE = / (?:[IVX]+|L?\d+)$/;
/** "Former analyst", "who worked as an analyst": up to the next comma. */
const SAID_ENDED =
  /\b(?:former|formerly|previous|previously|past|earlier|once|ex|was|were|worked|been|started as|began as|background as|before that)\b[^,;]*$/i;
/** "Software engineer before that", but not "software engineer and previously an analyst". */
const THEN_ENDED = /^[^,;]*\b(?:before that|previously|formerly|earlier|in the past)(?= at |[,;.]|$)/i;

/**
 * The title of an ended job in the brief as if the person still had it: "Engineering manager and software engineer"
 * (LAB-3786). The role of the CV, a present title and the words of a bio are never taken for one.
 */
export function endedRole(brief: string, data: SummaryData): string | null {
  const present = [
    'bio' in data ? data.bio : data.role,
    ...data.experiences.filter((job) => job.isCurrent).map((job) => job.title),
  ].join('\n');
  const titles = data.experiences
    .filter((job) => !job.isCurrent)
    .map((job) =>
      job.title
        .split(/,| - | – |\(|\/|\bat\b/)[0]
        .trim()
        .replace(GRADE, '')
    )
    // Also "software engineer" for "Backend Software Engineer".
    .flatMap((title) => [title, title.replace(LEVEL, ''), title.split(/\s+/).slice(-2).join(' ')])
    .filter(
      (title) =>
        (ROLE_NOUN.test(foldAccents(title)) || ROLE_OF.test(title)) && anyCaseRanges(present, [title]).length === 0
    );
  const inEmployer = names(
    brief,
    data.experiences.map((job) => job.company)
  );
  const found = anyCaseRanges(brief, titles).find(
    ([start, end]) =>
      !SAID_ENDED.test(brief.slice(0, start)) &&
      !THEN_ENDED.test(brief.slice(end)) &&
      !inEmployer.some(([from, to]) => from <= start && end <= to)
  );
  return found ? brief.slice(...found) : null;
}
