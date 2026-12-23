import type { SummaryData, SummaryExperience } from './summary-input';
import { foldAccents, Range } from './summary-text';
import { employersIn } from './summary-time';

const isInside = (match: RegExpMatchArray, ranges: Range[]) => {
  const start = match.index ?? 0;
  return ranges.some(([from, to]) => from <= start && start + match[0].length <= to);
};

/** Words that rate the person or a skill, by family: "strong" in the source allows "strongly". Fixed terms are no rating. */
const RATINGS = [
  /\bstrong(?:er|est|ly)?\b(?![- ](?:typ|consisten|authentication))|\bstrengths?\b/gi,
  /\bexcellent(?:ly)?\b|\bexcellence\b|\bexcels?\b/gi,
  /\bextensive(?:ly)?\b/gi,
  /\bdeep(?:er|est|ly)?\b(?![- ](?:learning|reinforcement|neural|tech|sea|links?|linking|packet)\b)|\bin-depth\b/gi,
  /\bexperts?\b|\bexpertise\b|\bexpertly\b/gi,
  /\bproven\b/gi,
  /\b(?:highly|very|exceptionally|extremely)[- ](?:skilled|experienced|capable|qualified|proficient)\b/gi,
  /\bexceptional(?:ly)?\b/gi,
  /\boutstanding\b/gi,
  /\bsolid(?:ly)?\b(?![- ](?:state|modell?ing|waste|mechanics|principles)\b)/gi,
  /\bseasoned\b/gi,
  /\btalent(?:ed|s)?\b(?! (?:acquisition|management|sourcing|partners?|pools?|marketplaces?)\b)/gi,
  /\bproficien(?:t|tly|cy)\b/gi,
  /\badept\b/gi,
  /\bmastery\b/gi,
  /\baccomplished\b/gi,
  /\b(?:impressive|remarkable|superb|stellar)\b/gi,
  /\bwell[- ]versed\b/gi,
  /\b(?:broad|rich|vast|wide|great|good|comprehensive|thorough) (?:\w+ )?(?:experience|knowledge|skills?|background|understanding)\b|\bwealth of (?:experience|knowledge)\b/gi,
];

/**
 * A word that rates the candidate and that their own text does not have (LAB-3786). An employer called "Strong Compute"
 * does not allow it. `names` are ranges of `text` that are names of the data.
 */
export function unfoundedRating(text: string, data: SummaryData, names: Range[]): string | null {
  const own = [
    ...('bio' in data ? [data.bio] : [data.role, ...data.skills]),
    ...data.experiences.flatMap((job) => [job.title, job.description]),
  ].join('\n');
  for (const family of RATINGS) {
    const match = [...text.matchAll(family)].find((found) => !isInside(found, names));
    if (match && own.search(family) < 0) return match[0];
  }
  return null;
}

/** Verbs that say more than "maintained" or "used", and the words of a job that allow each of them. */
const BIG_VERBS: Array<{ verb: RegExp; inJob: RegExp }> = [
  { verb: /\b(?:builds|built|building)\b/gi, inJob: /\b(?:re)?(?:build(?:s|ing|ers?)?|built)\b/i },
  { verb: /\b(?:leads|led|leading)\b/gi, inJob: /\b(?:co-?)?(?:lead(?:s|ing|ers?|ership)?|led|heads?|headed)\b/i },
  { verb: /\b(?:designs|designed|designing)\b/gi, inJob: /\b(?:re)?design(?:s|ed|ing|ers?)?\b/i },
  { verb: /\b(?:creates|created|creating)\b/gi, inJob: /\bcreat(?:es?|ed|ing|ors?|ion)\b/i },
  { verb: /\bfounded\b/gi, inJob: /\b(?:co-?)?found(?:s|ed|ers?|ing)\b/i },
  { verb: /\bspearhead(?:s|ed|ing)\b/gi, inJob: /\bspearhead/i },
  {
    verb: /(?<!(?:state|hard|disk|flash|tape|usb)[- ])\b(?:drives|drove|driving)\b/gi,
    inJob: /\bdriv(?:es?|en|ing|ers?)\b|\bdrove\b/i,
  },
  {
    verb: /(?<![\w-])(?:owns|owned|owning)\b/gi,
    inJob: /\bown(?:s|ed|ing|ers?|ership)\b|(?<!\b(?:my|our|its|their|his|her|your) )\bown\b/i,
  },
  { verb: /\bre-?(?:builds|built|building)\b/gi, inJob: /\bre-?(?:build|built)/i },
  { verb: /\bre-?design(?:s|ed|ing)\b/gi, inJob: /\bre-?design/i },
  { verb: /\barchitect(?:s|ed|ing)\b/gi, inJob: /\barchitect(?:s|ed|ing|ures?)?\b/i },
];

/** A verb in another language cannot be compared. */
const NOT_ENGLISH =
  /[^\p{Script=Latin}\P{L}]|(?<!\p{L})(?:de|del|el|los|las|y|en|para|con|un|una|e|em|com|uma|dos|das|et|les|des|du|und|der|das|mit|het|een|van)(?!\p{L})/iu;

/**
 * "Built" about a job that the candidate says they kept or used (LAB-3786). It reads only a text that names the
 * employer, and one of the jobs there must have the verb or its noun ("builder", "designer") in its title or text.
 */
export function upgradedVerb(text: string, experiences: SummaryExperience[], names: Range[]): string | null {
  // "Search engineer..." does not name the employer "Search".
  const named = employersIn(text, experiences).filter(
    ({ start, end }) => start > 0 || /\s/.test(text.slice(start, end))
  );
  const jobs = [...new Set(named.flatMap((employer) => employer.jobs))];
  if (jobs.length === 0 || jobs.some((job) => NOT_ENGLISH.test(job.description))) return null;
  const own = foldAccents(jobs.map((job) => `${job.title}\n${job.description}`).join('\n'));
  for (const { verb, inJob } of BIG_VERBS) {
    const match = [...text.matchAll(verb)].find((found) => !isInside(found, names));
    if (match && !inJob.test(own)) return match[0];
  }
  return null;
}
