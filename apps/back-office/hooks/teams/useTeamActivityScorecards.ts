import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import api from '../../utils/api';
import { TeamsQueryKeys } from './constants/queryKeys';
import { ActivityEvidenceItem } from './useTeamClosureCandidates';

// Mirrors the web-api team activity scorecard response (LAB-3567).
export type ScorecardWebsite = {
  outcome: string;
  httpStatus: number | null;
  finalUrl: string | null;
  matchedPhrase: string | null;
};

export type TeamActivityScorecard = {
  team: { uid: string; name: string; status: 'ACTIVE' | 'INACTIVE'; logoUrl: string | null };
  score: number | null;
  stage: 'ALIVE_SIGNAL' | 'WEBSITE' | 'AI' | null;
  aliveSignal: { kind: string; at: string } | null;
  website: ScorecardWebsite | null;
  consecutiveWebsiteFailures: number;
  aiSummary: string | null;
  aiEvidence: ActivityEvidenceItem[] | null;
  aiModel: string | null;
  checkedAt: string | null;
  aiScoredAt: string | null;
};

export type ScorecardFilters = {
  q: string;
  minScore: number | null;
  sort: 'score' | 'checkedAt';
  page: number;
  pageSize: number;
};

type ScorecardsResponse = {
  items: TeamActivityScorecard[];
  total: number;
  page: number;
  pageSize: number;
  /** A team that scores above this, with strong evidence, is closed automatically. */
  autoConfirmThreshold: number;
};

const authConfig = (authToken: string) => ({ headers: { authorization: `Bearer ${authToken}` } });

export function useTeamActivityScorecards(
  authToken: string | undefined | null,
  filters: ScorecardFilters,
  enabled = true
) {
  return useQuery({
    queryKey: [TeamsQueryKeys.ACTIVITY_SCORECARDS, filters],
    queryFn: async () => {
      const params = new URLSearchParams({
        sort: filters.sort,
        page: String(filters.page),
        pageSize: String(filters.pageSize),
      });
      if (filters.q.trim()) params.set('q', filters.q.trim());
      if (filters.minScore !== null) params.set('minScore', String(filters.minScore));
      const { data } = await api.get<ScorecardsResponse>(
        `/v1/admin/team-activity-scorecards?${params.toString()}`,
        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
        authConfig(authToken!)
      );
      return data;
    },
    enabled: !!authToken && enabled,
    keepPreviousData: true,
  });
}

export function useRunTeamActivityScorecard() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ authToken, teamUid }: { authToken: string; teamUid?: string }) => {
      const { data } = await api.post(
        '/v1/admin/team-activity-scorecards/run',
        teamUid ? { teamUid } : {},
        authConfig(authToken)
      );
      return data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [TeamsQueryKeys.ACTIVITY_SCORECARDS] });
      queryClient.invalidateQueries({ queryKey: [TeamsQueryKeys.CLOSURE_CANDIDATES] });
      queryClient.invalidateQueries({ queryKey: [TeamsQueryKeys.CLOSURE_STATS] });
    },
  });
}
