import { createHash } from 'crypto';
import { MemberAiSummarySource } from '@prisma/client';
import { buildSummaryInput, SummaryData } from '../candidate-ai-summaries/summary-input';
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
  if (input) {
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

/** The first word of the name that is one: not "Dr.", an initial, an email or a sentence. */
function firstNameOf(name: string): string {
  return (
    toPlainText(name)
      .split(' ')
      .find((word) => /^\p{L}[\p{L}\p{M}'’-]{0,39}$/u.test(word)) ?? ''
  );
}
