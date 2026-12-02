import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import api from '../../utils/api';
import { TeamsQueryKeys } from './constants/queryKeys';

// Mirrors the web-api team closure review response (LAB-3393).
export type ClosureCandidateState = 'OPEN' | 'CONFIRMED' | 'DISMISSED';

export type ClosureSignal =
  | { type: 'keyword'; field: 'dealStatus' | 'tags'; value: string; keyword: string }
  | { type: 'exit'; exitDate: string };

export type ClosureEvidence = {
  affinityOrgId: string;
  affinityCompanyName: string;
  dealStatus: string | null;
  tags: string[];
  exitDate: string | null;
  lastContactAt: string | null;
  kpiListStatus: string | null;
  pulledAt: string;
};

export type ClosureCandidate = {
  uid: string;
  state: ClosureCandidateState;
  signals: ClosureSignal[];
  evidence: ClosureEvidence;
  detectedAt: string;
  reviewedAt: string | null;
  reviewedByEmail: string | null;
  reviewNote: string | null;
  team: { uid: string; name: string; status: 'ACTIVE' | 'INACTIVE'; logoUrl: string | null };
};

type ClosureCandidatesResponse = { items: ClosureCandidate[]; total: number; page: number; pageSize: number };

const authConfig = (authToken: string) => ({ headers: { authorization: `Bearer ${authToken}` } });

async function fetchClosureCandidates(authToken: string, state: ClosureCandidateState) {
  const { data } = await api.get<ClosureCandidatesResponse>(
    `/v1/admin/team-closure-candidates?state=${state}&pageSize=100`,
    authConfig(authToken)
  );
  return data;
}

export function useTeamClosureCandidates(authToken: string | undefined | null, state: ClosureCandidateState) {
  return useQuery({
    queryKey: [TeamsQueryKeys.CLOSURE_CANDIDATES, state],
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    queryFn: () => fetchClosureCandidates(authToken!, state),
    enabled: !!authToken,
  });
}

type ReviewParams = { authToken: string; candidateUid: string; note?: string };

export function useConfirmTeamClosure() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ authToken, candidateUid }: ReviewParams) => {
      await api.post(`/v1/admin/team-closure-candidates/${candidateUid}/confirm`, {}, authConfig(authToken));
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: [TeamsQueryKeys.CLOSURE_CANDIDATES] }),
  });
}

export function useDismissTeamClosure() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ authToken, candidateUid, note }: ReviewParams) => {
      await api.post(
        `/v1/admin/team-closure-candidates/${candidateUid}/dismiss`,
        note?.trim() ? { note: note.trim() } : {},
        authConfig(authToken)
      );
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: [TeamsQueryKeys.CLOSURE_CANDIDATES] }),
  });
}
