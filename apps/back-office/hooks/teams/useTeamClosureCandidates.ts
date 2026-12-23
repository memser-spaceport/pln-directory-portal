import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import api from '../../utils/api';
import { TeamsQueryKeys } from './constants/queryKeys';

// Mirrors the web-api team closure review response (LAB-3393, LAB-3567, LAB-3741).
export type ClosureCandidateState = 'OPEN' | 'CONFIRMED' | 'DISMISSED' | 'REACTIVATED';
export type ClosureCandidateSource = 'AFFINITY' | 'ACTIVITY_SCORECARD';

export type AffinitySignal = { type: 'keyword'; field: 'dealStatus' | 'tags'; value: string; keyword: string };
/** The rule that closed a team without an admin; absent on candidates closed before LAB-3741. */
export type ActivityAutoRule = 'strong_evidence' | 'dead_site';
export type ActivitySignals = {
  type: 'activity';
  strongUrls: string[];
  websiteOutcome: string | null;
  rule?: ActivityAutoRule;
  // Dead-website closures only.
  score?: number;
  consecutiveWebsiteFailures?: number;
  priority?: number;
  aliveWindowDays?: number;
};

export type AffinityEvidence = {
  affinityOrgId: string;
  affinityCompanyName: string;
  dealStatus: string | null;
  tags: string[];
  exitDate: string | null;
  lastContactAt: string | null;
  kpiListStatus: string | null;
  pulledAt: string;
};

export type ActivityEvidenceItem = {
  kind: string;
  strength: 'STRONG' | 'WEAK';
  url: string | null;
  date: string | null;
  quote: string | null;
};

export type ActivityEvidence = {
  score: number | null;
  summary: string | null;
  evidence: ActivityEvidenceItem[];
  websiteOutcome: string | null;
  model: string | null;
  scoredAt: string | null;
};

type CandidateBase = {
  uid: string;
  state: ClosureCandidateState;
  autoConfirmed: boolean;
  score: number | null;
  detectedAt: string;
  reviewedAt: string | null;
  reviewedByEmail: string | null;
  reviewNote: string | null;
  reactivatedAt: string | null;
  reactivatedByEmail: string | null;
  team: { uid: string; name: string; status: 'ACTIVE' | 'INACTIVE'; priority: number; logoUrl: string | null };
};

export type ClosureCandidate =
  | (CandidateBase & { source: 'AFFINITY'; signals: AffinitySignal[]; evidence: AffinityEvidence })
  | (CandidateBase & { source: 'ACTIVITY_SCORECARD'; signals: ActivitySignals; evidence: ActivityEvidence });

export type ClosureOutcomeCounts = {
  open: number;
  adminConfirmed: number;
  autoConfirmed: number;
  adminDismissed: number;
  systemDismissed: number;
  reactivated: number;
};

type ClosureCandidatesResponse = { items: ClosureCandidate[]; total: number; page: number; pageSize: number };

const authConfig = (authToken: string) => ({ headers: { authorization: `Bearer ${authToken}` } });

export type ClosureCandidateFilters = {
  state: ClosureCandidateState;
  source: ClosureCandidateSource | null;
  q: string;
  /** One team priority: 1 is the most important, 99 the least. */
  priority: number | null;
  sort: 'detectedAt' | 'score' | 'priority';
  page: number;
  pageSize: number;
};

async function fetchClosureCandidates(authToken: string, filters: ClosureCandidateFilters) {
  const params = new URLSearchParams({
    state: filters.state,
    sort: filters.sort,
    page: String(filters.page),
    pageSize: String(filters.pageSize),
  });
  if (filters.source) params.set('source', filters.source);
  if (filters.q.trim()) params.set('q', filters.q.trim());
  if (filters.priority !== null) params.set('priority', String(filters.priority));
  const { data } = await api.get<ClosureCandidatesResponse>(
    `/v1/admin/team-closure-candidates?${params.toString()}`,
    authConfig(authToken)
  );
  return data;
}

export function useTeamClosureCandidates(authToken: string | undefined | null, filters: ClosureCandidateFilters) {
  return useQuery({
    queryKey: [TeamsQueryKeys.CLOSURE_CANDIDATES, filters],
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    queryFn: () => fetchClosureCandidates(authToken!, filters),
    enabled: !!authToken,
    keepPreviousData: true,
  });
}

export function useTeamClosureStats(authToken: string | undefined | null) {
  return useQuery({
    queryKey: [TeamsQueryKeys.CLOSURE_STATS],
    queryFn: async () => {
      const { data } = await api.get<Record<ClosureCandidateSource, ClosureOutcomeCounts>>(
        '/v1/admin/team-closure-candidates/stats',
        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
        authConfig(authToken!)
      );
      return data;
    },
    enabled: !!authToken,
  });
}

type ReviewParams = { authToken: string; candidateUid: string; note?: string };

function useInvalidateClosure() {
  const queryClient = useQueryClient();
  return () => {
    queryClient.invalidateQueries({ queryKey: [TeamsQueryKeys.CLOSURE_CANDIDATES] });
    queryClient.invalidateQueries({ queryKey: [TeamsQueryKeys.CLOSURE_STATS] });
  };
}

const noteBody = (note?: string) => (note?.trim() ? { note: note.trim() } : {});

export function useConfirmTeamClosure() {
  const invalidate = useInvalidateClosure();
  return useMutation({
    mutationFn: async ({ authToken, candidateUid }: ReviewParams) => {
      await api.post(`/v1/admin/team-closure-candidates/${candidateUid}/confirm`, {}, authConfig(authToken));
    },
    onSuccess: invalidate,
  });
}

export function useDismissTeamClosure() {
  const invalidate = useInvalidateClosure();
  return useMutation({
    mutationFn: async ({ authToken, candidateUid, note }: ReviewParams) => {
      await api.post(
        `/v1/admin/team-closure-candidates/${candidateUid}/dismiss`,
        noteBody(note),
        authConfig(authToken)
      );
    },
    onSuccess: invalidate,
  });
}

export function useReactivateTeamClosure() {
  const invalidate = useInvalidateClosure();
  return useMutation({
    mutationFn: async ({ authToken, candidateUid, note }: ReviewParams) => {
      await api.post(
        `/v1/admin/team-closure-candidates/${candidateUid}/reactivate`,
        noteBody(note),
        authConfig(authToken)
      );
    },
    onSuccess: invalidate,
  });
}
