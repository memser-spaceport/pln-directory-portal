import { createHash } from 'crypto';
import { MemberAiSummarySource } from '@prisma/client';
import { buildSummaryInput, hasCvText, profileLabels, SummaryData } from '../candidate-ai-summaries/summary-input';
import { toPlainText } from '../candidate-ai-summaries/summary-text';
import { AgentCandidate } from '../candidate-pool/candidate-pool.service';

/** `basic`: no CV or bio to use, so only the role and the skills of the profile. */
export type CandidateSource = 'cv' | 'profile' | 'basic';

/** The role and the skills are those of the source: of the CV, or of the profile. `bio` only when it is the source. */
type CandidateData = Extract<SummaryData, { role: string }> & { bio?: string };

export type CandidateInput = {
  source: CandidateSource;
  /** Empty when the name has no word that can be one. */
  firstName: string;
  data: CandidateData;
  hash: string;
};

/**
 * What the model gets about a candidate (LAB-3783): the redacted input of the AI summary (LAB-3740), so a rule of what
 * may go out is changed in one place. The summary does not use the role and the skills of the profile, so with a bio they
 * are added here.
 */
export function candidateInput(candidate: AgentCandidate, now: Date): CandidateInput {
  const firstName = firstNameOf(candidate.name);
  const labels = () =>
    profileLabels(candidate, candidate.role, [
      // The database gives them in any order, and the hash must not depend on it.
      ...candidate.skills.map((skill) => skill.title).sort(),
      ...candidate.customSkills,
    ]);
  const { input } = buildSummaryInput(candidate, now);
  // A CV with nothing left after the redaction is no source: the answer must not say that it read one.
  if (input && (input.source === MemberAiSummarySource.PROFILE || hasCvText(input))) {
    if ('skills' in input.data) return { source: 'cv', firstName, data: input.data, hash: input.inputHash };
    const data = { ...labels(), ...input.data };
    return { source: 'profile', firstName, data, hash: hashOf(data) };
  }
  const data = { ...labels(), experiences: [] };
  return { source: 'basic', firstName, data, hash: hashOf(data) };
}

const hashOf = (data: CandidateData) => createHash('sha256').update(JSON.stringify(data)).digest('hex');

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
