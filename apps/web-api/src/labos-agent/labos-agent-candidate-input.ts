import { createHash } from 'crypto';
import { MemberAiSummarySource } from '@prisma/client';
import { buildSummaryInput, hasCvText, SummaryData } from '../candidate-ai-summaries/summary-input';
import { nameMatcher, redactLabel, toPlainText } from '../candidate-ai-summaries/summary-text';
import { AgentCandidate } from '../candidate-pool/candidate-pool.service';

/** `basic`: no CV or bio to use, so only the role and the skills of the profile. */
export type CandidateSource = 'cv' | 'profile' | 'basic';

export type CandidateInput = {
  source: CandidateSource;
  /** Empty when the name has no word that can be one. */
  firstName: string;
  data: SummaryData;
  hash: string;
};

const BASIC_SKILLS_MAX = 80;

/**
 * What the model gets about a candidate (LAB-3783): the redacted input of the AI summary (LAB-3740), so a rule of what
 * may go out is changed in one place.
 */
export function candidateInput(candidate: AgentCandidate, now: Date): CandidateInput {
  const firstName = firstNameOf(candidate.name);
  const { input } = buildSummaryInput(candidate, now);
  // A CV with nothing left after the redaction is no source: the answer must not say that it read one.
  if (input && (input.source === MemberAiSummarySource.PROFILE || hasCvText(input))) {
    const source = input.source === MemberAiSummarySource.CV ? 'cv' : 'profile';
    return { source, firstName, data: input.data, hash: input.inputHash };
  }
  const name = nameMatcher(candidate.name, [
    candidate.linkedinHandler,
    candidate.githubHandler,
    candidate.twitterHandler,
    candidate.telegramHandler,
    candidate.discordHandler,
    candidate.blueskyHandler,
  ]);
  const titles = [...candidate.skills.map((skill) => skill.title), ...candidate.customSkills];
  const skills = titles.map((title) => redactLabel(title, name, 'skill').slice(0, 80)).filter(Boolean);
  const data: SummaryData = {
    role: redactLabel(candidate.role, name).slice(0, 200),
    skills: [...new Set(skills)].slice(0, BASIC_SKILLS_MAX),
    experiences: [],
  };
  return { source: 'basic', firstName, data, hash: createHash('sha256').update(JSON.stringify(data)).digest('hex') };
}

const TITLES = /^(?:dr|mr|mrs|ms|mx|miss|prof|professor|doctor|sir|dame|rev)$/i;
/** Start of a family name. "Van", "Al" or "Del" with a capital can be a first name. */
const PARTICLES =
  /^(?:[Dd][Ee]|[Dd][Aa]|[Vv][Oo][Nn]|del|della|dos|das|do|di|du|la|le|van|der|den|ter|ten|el|al|bin|ibn)$/;

/**
 * The first word of the name that is one: not a title, an initial, an email or a sentence. Empty when the name starts
 * with a particle ("de la Cruz Ana"): the family name is first there, and the next word would be a part of it. A name of
 * one word is that word.
 */
function firstNameOf(name: string): string {
  const first = toPlainText(name)
    .split(' ')
    .find((word) => /^\p{L}[\p{L}\p{M}'’-]{0,39}$/u.test(word) && !TITLES.test(word));
  return first && !PARTICLES.test(first) ? first : '';
}
