/** Every candidate, or only these members. An empty list is nobody. */
export type CandidateAgentScope = 'all' | string[];

/**
 * The candidates whose data may go to the LabOS agent's model (LAB-3783). It fails closed: nobody unless
 * `CANDIDATE_AGENT_ENABLED` is `true` (in any letter case and spacing: SSM may hold `True`) and
 * `CANDIDATE_AGENT_MEMBER_UIDS` names them. Everyone only when that whole value is `all`.
 *
 * Not the switch of the AI summaries (LAB-3740): the agent is another use and another provider.
 */
export function candidateAgentScope(): CandidateAgentScope {
  if (process.env.CANDIDATE_AGENT_ENABLED?.trim().toLowerCase() !== 'true') return [];
  const value = process.env.CANDIDATE_AGENT_MEMBER_UIDS?.trim() ?? '';
  if (value.toLowerCase() === 'all') return 'all';
  const uids = value.split(',').map((uid) => uid.trim());
  return [...new Set(uids.filter(Boolean))];
}

export function isInCandidateAgentScope(memberUid: string): boolean {
  const scope = candidateAgentScope();
  return scope === 'all' || scope.includes(memberUid);
}
