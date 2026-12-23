import { MemberAiSummarySource } from '@prisma/client';
import {
  BRIEF_MAX_CHARS,
  BRIEF_MIN_CHARS,
  POINT_MAX_CHARS,
  POINT_MIN_CHARS,
  POINTS_MAX,
  POINTS_MIN,
} from './candidate-ai-summaries.constants';
import { knownPhrases, sentText, SummaryInput } from './summary-input';
import { CvSummaryOutputSchema, ProfileSummaryOutputSchema } from './summary-prompt';
import { SKILL_FILLER, wrongTense } from './summary-tense';
import { exactRanges, foldAccents, hasContacts, mentionsName, Range } from './summary-text';

export type SummaryOutput = { brief: string; points: string[] };

export type SummaryCheckCode =
  | 'INVALID_SHAPE'
  | 'EMPTY_SUMMARY'
  | 'BRIEF_LENGTH'
  | 'POINTS_COUNT'
  | 'POINT_LENGTH'
  | 'FORMATTING'
  | 'CONTACT_DETAILS'
  | 'MEMBER_NAME'
  | 'SCORE_OR_FIT'
  | 'METRIC_OR_AWARD'
  | 'GENDERED_PRONOUN'
  | 'SENIORITY_NOT_IN_SOURCE'
  | 'NAME_NOT_IN_SOURCE'
  | 'ENDED_JOB_IN_PRESENT'
  | 'CURRENT_JOB_IN_PAST'
  | 'SKILL_FILLER';

/** `match` is model output, so it is for tests and the eval report only: never log or store it. */
export type SummaryViolation = { code: SummaryCheckCode; match: string };

export type SummaryCheckResult =
  | { output: SummaryOutput; violations: [] }
  | { output: SummaryOutput | null; violations: SummaryViolation[] };

/** The checks after the model (LAB-3740). Any violation rejects the whole summary. */
export function checkSummary(raw: unknown, input: SummaryInput): SummaryCheckResult {
  const isCv = input.source === MemberAiSummarySource.CV;
  const parsed = parseOutput(raw, isCv);
  if (!parsed) return { output: null, violations: [{ code: 'INVALID_SHAPE', match: '' }] };

  const output: SummaryOutput = { brief: parsed.brief.trim(), points: parsed.points.map((point) => point.trim()) };
  if (!output.brief && output.points.every((point) => !point)) {
    return { output, violations: [{ code: 'EMPTY_SUMMARY', match: '' }] };
  }

  const violations: SummaryViolation[] = [];
  const add = (code: SummaryCheckCode, match: string) => violations.push({ code, match });
  if (output.brief.length < BRIEF_MIN_CHARS || output.brief.length > BRIEF_MAX_CHARS) {
    add('BRIEF_LENGTH', String(output.brief.length));
  }
  if (isCv && (output.points.length < POINTS_MIN || output.points.length > POINTS_MAX)) {
    add('POINTS_COUNT', String(output.points.length));
  }
  for (const point of output.points) {
    if (point.length < POINT_MIN_CHARS || point.length > POINT_MAX_CHARS) add('POINT_LENGTH', String(point.length));
  }

  const keep = knownPhrases(input.data);
  const sent = sentText(input.data);
  const source = sourceIndex(sent);
  const names = keep.filter((phrase) => !isClaim(phrase));
  for (const text of [output.brief, ...output.points]) {
    const formatting = FORMATTING.exec(text);
    if (formatting) add('FORMATTING', formatting[0]);
    if (hasContacts(text, keep)) add('CONTACT_DETAILS', text);
    if (mentionsName(text, input.name, keep, sent)) add('MEMBER_NAME', text);
    const inName = exactRanges(text, names);
    addMatch(SCORE_OR_FIT, text, inName, 'SCORE_OR_FIT', add);
    addMatch(METRIC_OR_AWARD, text, inName, 'METRIC_OR_AWARD', add);
    addMatch([GENDERED_PRONOUN], text, inName, 'GENDERED_PRONOUN', add);
    for (const { word, inSource } of SENIORITY) {
      const match = word.exec(foldAccents(text));
      if (match && !inSource.test(source.folded)) add('SENIORITY_NOT_IN_SOURCE', match[0]);
    }
    for (const name of namesNotInSource(text, source)) add('NAME_NOT_IN_SOURCE', name);
  }
  // Not the brief: it rarely names an employer, and a lost summary costs more than a weak phrase in it.
  for (const point of output.points) {
    const tense = wrongTense(point, input.data.experiences);
    if (tense) add(tense.code, tense.match);
    const filler = SKILL_FILLER.exec(point);
    if (filler) add('SKILL_FILLER', filler[0]);
  }
  return { output, violations };
}

/** A profile summary has no points: they are never shown (LAB-3740). */
function parseOutput(raw: unknown, isCv: boolean): SummaryOutput | null {
  if (isCv) {
    const parsed = CvSummaryOutputSchema.safeParse(raw);
    return parsed.success ? { brief: parsed.data.brief, points: parsed.data.points } : null;
  }
  const parsed = ProfileSummaryOutputSchema.safeParse(raw);
  return parsed.success ? { brief: parsed.data.brief, points: [] } : null;
}

/** Adds the first match that is not part of a name: "3M" is an employer, "3M users" is a metric. */
function addMatch(
  patterns: RegExp[],
  text: string,
  inName: Range[],
  code: SummaryCheckCode,
  add: (code: SummaryCheckCode, match: string) => void
) {
  for (const pattern of patterns) {
    for (const match of text.matchAll(new RegExp(pattern.source, `${pattern.flags}g`))) {
      const start = match.index ?? 0;
      const end = start + match[0].length;
      if (!inName.some(([a, b]) => a <= start && end <= b)) return add(code, match[0]);
    }
  }
}

const FORMATTING =
  /[\r\n\t]|<\/?[a-z!][^<>]*>|&(?:#\d+|[a-z]+);|\*\*|__|`|\]\(|^\s*(?:[-*•#>]|\d+[.)])\s|^["“'].*["”']$/i;

const SCORE_CLAIMS = [
  /\d\s*(?:%|percent\b|per cent\b)/i,
  /\b\d{1,3}(?:\.\d+)?\s*(?:\/|out of)\s*(?:5|10|100)\b/i,
  /\b(?:score|rating|grade)[sd]?\s*(?:of|is|:|=)/i,
  /\b(?:ten|five) out of (?:ten|five)\b/i,
  /\b(?:ideal(?:ly)?|perfect(?:ly)?|best)[- ](?:candidate|fit|match|hire|choice|addition|person)\b/i,
  /\b(?:strong|great|good|excellent|natural|solid|right|top|outstanding|exceptional)[- ](?:fit|match|candidate|hire|choice|addition)\b/i,
  /\bfit for\b|\bwell[- ](?:suited|qualified)\b|\bsuit(?:ed|able) (?:for|to)\b|\bqualified for\b/i,
  /\brecommended\b(?! (?:system|engine|algorithm)s?\b)/i,
  // "Models that recommend products" is work, "recommend for the role" is a verdict.
  /\brecommends?\b(?! (?:(?!hir|interview|candidate|engineer|(?:this|that|for|to|him|her|them|me)\b)[a-z-]+ ){0,2}(?:systems?|engines?|algorithms?|products?|items?|content|movies?|films?|songs?|music|videos?|articles?|news|books?|jobs?|posts?|ads|offers?|recipes?|courses?|places|hotels|restaurants)\b)/i,
  /\b(?:should|must|worth) (?:be )?(?:hir|interview)(?:e|ed|ing)?\b|\bmust[- ]hire\b|\bhire (?:me|this|the|now|immediately)\b/i,
  /\b(?:world[- ]class|rock ?star|top[- ](?:tier|notch|talent|performer|\d))\b/i,
];
/** Claims in a sentence, and also plain words of a company name ("Ideal Image"). */
const SCORE_WORDS = [/%/, /\b(?:five|5)[- ]stars?\b/i, /\bideal(?:ly)?\b|\bperfect(?:ly)?\b/i];
const SCORE_OR_FIT = [...SCORE_CLAIMS, ...SCORE_WORDS];

const NUMBER_WORD =
  '(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|several|many|multiple)';
const HOLDS = '(?:hold(?:s|ing)?|own(?:s|ed|ing)?|has|have|won|earn(?:s|ed)?|receiv(?:es?|ed)|grant(?:s|ed)?)';
const METRIC_CLAIMS = [
  new RegExp(`\\b(?:\\d+\\+?|${NUMBER_WORD}(?: or more| plus)?)[- ](?:years?|months?|yrs?)\\b`, 'i'),
  /\bdecades?\b|\byears of\b/i,
  /[$€£¥₹]\s?\d|\b\d[\d.,]*\s?(?:usd|eur|dollars?|euros?)\b/i,
  /\b\d[\d.,]*\s?(?:[xkm]|bn)?\+?\s?(?:million|billion|thousand|hundred|users?\b|customers?\b|clients?\b|people\b|engineers?\b|developers?\b|employees\b|members\b|teams?\b)/i,
  /\b(?:millions|billions|thousands|hundreds|dozens) of\b/i,
  /\baward[- ]?(?:winning|winner)|\bwon (?:a|an|the|first|second)\b/i,
  new RegExp(`\\b(?:\\d+|${NUMBER_WORD}|${HOLDS}) (?:[\\w-]+ ){0,2}patents?\\b`, 'i'),
];
/** The same for metrics and awards: "3M", "0x Labs", "Award Force", "Class of 1984". */
const METRIC_WORDS = [
  /\b(?:19|20)\d{2}\b/,
  /\b\d[\d.,]*\s?(?:[xkm]|bn)\b/i,
  /\bawards?\b|\bawarded\b|\bprize\b/i,
  // Patents as work: a patent attorney drafts them. A bare "patents" is an achievement.
  new RegExp(
    `(?<!\\b(?:draft|prosecut|review|search|examin|analy[sz]|research|litigat|licens|manag|fil(?=es?\\b|ing\\b))(?:e[sd]?|s|ing|ed)?` +
      ` (?:(?!\\d|${NUMBER_WORD}\\b|${HOLDS}\\b)[\\w-]+,? ){0,2})\\bpatents?\\b` +
      '(?![- ](?:law|lawyers?|attorneys?|agents?|examin\\w*|litigation|prosecution|applications?|search(?:es)?|drafting|filings?|portfolios?|offices?|analy\\w*|data\\w*|strategy)\\b)',
    'i'
  ),
];
const METRIC_OR_AWARD = [...METRIC_CLAIMS, ...METRIC_WORDS];

const GENDERED_PRONOUN = /\b(?:he|she|his|her|hers|him|himself|herself)\b/i;

/** An employer, title or skill that is a claim itself ("Top candidate, 10/10") is not taken for a name. */
function isClaim(phrase: string): boolean {
  if (/^(?:he|she|his|her|hers|him|himself|herself)$/.test(phrase)) return true;
  return [...SCORE_CLAIMS, ...METRIC_CLAIMS].some((pattern) => pattern.test(phrase));
}

/** Seniority words of the output, and what in the source allows each. Matched on lower-case text with no accents. */
const SENIORITY: Array<{ word: RegExp; inSource: RegExp }> = [
  { word: /\bsenior\b/i, inSource: /\bsenior\b|\bsr\b|シニア|高级/ },
  { word: /\bjunior\b/i, inSource: /\bjunior\b|\bjr\b|ジュニア/ },
  {
    word: /\b(?:lead|leads|led|leading|leader|leaders|leadership)\b/i,
    inSource:
      /\b(?:lead|leads|led|leading|leader|leaders|leadership|head|heads|headed|lider|lidero|lidere|liderar|liderando|jefe|jefa|dirigio|dirigi|dirige|dirigir)\b|リード|リーダー|率い/,
  },
  { word: /\bprincipal\b/i, inSource: /\bprincipal\b/ },
  { word: /\bstaff\b/i, inSource: /\bstaff\b/ },
  { word: /\bheads?\b|\bheaded\b/i, inSource: /\bhead(?:s|ed)?\b|\bjef[ea]\b|部長/ },
  { word: /\bchief\b|\bc-level\b/i, inSource: /\bchief\b|\bc[a-z]o\b/ },
  { word: /\bdirectors?\b/i, inSource: /\bdirector(?:s|a)?\b|\bdireccion\b/ },
  { word: /\bvp\b|\bvice president\b/i, inSource: /\bvp\b|\bvice president\b/ },
  { word: /\bexecutives?\b/i, inSource: /\bexecutives?\b|\bc[a-z]o\b/ },
  { word: /\bmanagers?\b/i, inSource: /\bmanag|\bgerente\b|\bgestor|マネージャー/ },
  { word: /\bexperts?\b/i, inSource: /\bexperts?\b/ },
  {
    word: /\b(?:seasoned|veteran|accomplished|renowned|distinguished|highly experienced|extensive|proven)\b/i,
    inSource: /\b(?:seasoned|veteran|accomplished|renowned|distinguished|highly experienced|extensive|proven)\b/,
  },
];

// --- Names, acronyms and technologies --------------------------------------------------------------------------------

const TOKEN = /\.?[\p{Script=Latin}\p{N}][\p{Script=Latin}\p{N}+#.'’]*|[^\P{L}\p{Script=Latin}]+/gu;
const NOT_LATIN = /[^\P{L}\p{Script=Latin}]/u;

/** Spellings of one thing. Any of them in the source allows the others. Lower case, no accents. */
const SAME_THING: string[][] = [
  ['postgres', 'postgresql', 'psql'],
  ['javascript', 'js'],
  ['typescript', 'ts'],
  ['kubernetes', 'k8s'],
  ['golang', 'go'],
  ['aws', 'amazon web services'],
  ['gcp', 'google cloud', 'google cloud platform'],
  ['ml', 'machine learning', 'aprendizaje automatico', '機械学習'],
  ['ai', 'artificial intelligence', 'inteligencia artificial', '人工知能'],
  ['ui', 'user interface', 'user interfaces'],
  ['ux', 'user experience'],
  ['qa', 'quality assurance'],
  ['devrel', 'developer relations'],
  ['ci', 'continuous integration'],
  ['cd', 'continuous delivery', 'continuous deployment'],
  ['p2p', 'peer to peer', 'peer-to-peer'],
  ['zk', 'zero knowledge', 'zero-knowledge', 'zkp', 'zkps'],
  ['vue', 'vue.js', 'vuejs'],
  ['node', 'node.js', 'nodejs'],
  ['next', 'next.js', 'nextjs'],
  ['english', 'ingles', '英語'],
  ['spanish', 'espanol', 'スペイン語'],
  ['japanese', 'japones', '日本語'],
];

/** Technologies that are often written in lower case or at the start of a sentence, where a capital says nothing. */
const TECHNOLOGIES = new Set(
  (
    'react angular svelte vue nextjs django flask rails laravel spring kubernetes docker terraform ansible postgres ' +
    'postgresql mysql sqlite mongodb redis kafka rabbitmq elasticsearch snowflake databricks airflow dbt spark hadoop ' +
    'python typescript javascript golang kotlin scala haskell elixir erlang solidity vyper cairo webassembly wasm ' +
    'pytorch tensorflow keras pandas numpy figma photoshop tableau looker salesforce hubspot jira ' +
    'ethereum bitcoin solana filecoin ipfs libp2p polkadot starknet arbitrum chainlink aws azure gcp ' +
    'graphql grpc jenkins github gitlab prometheus grafana datadog openai langchain huggingface foundry hardhat'
  ).split(' ')
);

/** Capitalised words that name no particular thing: roles and fields as models like to write them. */
const GENERIC = new Set(
  (
    'engineer engineers engineering developer developers development designer designers design software hardware product ' +
    'products project projects program programs operations data analyst analysts analytics scientist research researcher ' +
    'marketing sales finance community full stack frontend backend front back end web mobile and of the for in at with ' +
    'on to a an by i'
  ).split(' ')
);

const ABBREVIATIONS = new Set(['e.g', 'i.e', 'etc', 'vs']);

type SourceIndex = { folded: string; words: Set<string>; initials: string };

function spellings(token: string): string[] {
  const bare = token.replace(/[.'’]/g, '');
  const forms = [token, bare, token.replace(/\.?js$/, ''), bare.replace(/s$/, '')];
  return forms.filter((form) => form.length > 0);
}

function tokensOf(text: string): Array<{ raw: string; index: number }> {
  return [...text.matchAll(TOKEN)].map((match) => ({
    raw: match[0].replace(/['’]s$/i, '').replace(/[.'’]+$/, ''),
    index: match.index ?? 0,
  }));
}

function sourceIndex(sent: string): SourceIndex {
  const plain = foldAccents(sent);
  const tokens = tokensOf(plain).map((token) => token.raw);
  const words = new Set<string>();
  tokens.forEach((token, index) => {
    const lower = token.toLowerCase();
    spellings(lower).forEach((form) => words.add(form));
    // "Git Hub" allows "GitHub", and "OpenTelemetry" allows "Open Telemetry". "JavaScript" must not allow "Java".
    if (tokens[index + 1]) words.add(lower + tokens[index + 1].toLowerCase());
    if (lower !== 'javascript') {
      const parts: string[] = token.match(/\p{Lu}+(?!\p{Ll})|\p{Lu}?\p{Ll}+/gu) ?? [];
      if (parts.length > 1) parts.forEach((part) => part.length > 2 && words.add(part.toLowerCase()));
    }
  });
  return { folded: plain.toLowerCase(), words, initials: tokens.map((token) => token[0].toLowerCase()).join('') };
}

function hasPhrase(folded: string, phrase: string): boolean {
  if (NOT_LATIN.test(phrase)) return folded.includes(phrase);
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\p{Script=Latin}\\p{N}])${escaped}(?![\\p{Script=Latin}\\p{N}])`, 'u').test(folded);
}

/** Proper nouns, acronyms and technologies of `text` that the source does not have. */
function namesNotInSource(text: string, source: SourceIndex): string[] {
  const folded = foldAccents(text);
  return tokensOf(folded)
    .filter(({ raw, index }) => {
      const lower = raw.toLowerCase();
      if (!raw || ABBREVIATIONS.has(lower)) return false;
      if (NOT_LATIN.test(raw)) return !source.folded.includes(lower);
      const isDistinct = /.\p{Lu}|[+#]|.\.\p{L}|^\.|\p{N}/u.test(raw);
      const startsSentence = /(?:^|[.!?:]\s+)$/.test(folded.slice(0, index));
      const isCapitalised = /^\p{Lu}/u.test(raw) && !startsSentence;
      if (!isDistinct && !isCapitalised && !TECHNOLOGIES.has(lower)) return false;
      return !isInSource(raw, lower, source) && !(GENERIC.has(lower) && !isDistinct);
    })
    .map(({ raw }) => raw);
}

function isInSource(raw: string, lower: string, source: SourceIndex): boolean {
  if (spellings(lower).some((form) => source.words.has(form))) return true;
  if (
    SAME_THING.some(
      (group) =>
        group.some((name) => spellings(lower).includes(name)) && group.some((name) => hasPhrase(source.folded, name))
    )
  ) {
    return true;
  }
  // "SRE" for "Site Reliability Engineer": three letters or more, as two match by accident.
  return /^\p{Lu}{3,}s?$/u.test(raw) && source.initials.includes(raw.replace(/s$/, '').toLowerCase());
}
