import { useQuery } from '@tanstack/react-query';
import api from '../../utils/api';
import { TeamsQueryKeys } from './constants/queryKeys';

// Mirrors GET /v1/admin/job-boards/unreadable (LAB-3414).
export type UnreadableJobBoard = {
  team: { uid: string; name: string; logoUrl: string | null };
  careersPageUrl: string | null;
  lastSuccessfulRefreshAt: string | null;
  lastEnrichmentDate: string | null;
  dataDiscrepancyFlag: 'DEAD_URL' | 'EMPTY_BOARD' | 'MULTI_BOARD' | null;
  discrepancyDetails: string | null;
  openRoles: number;
  closedSinceLastRead: number;
};

type UnreadableJobBoardsResponse = {
  days: number;
  page: number;
  pageSize: number;
  total: number;
  items: UnreadableJobBoard[];
};

async function fetchUnreadableJobBoards(authToken: string) {
  const { data } = await api.get<UnreadableJobBoardsResponse>('/v1/admin/job-boards/unreadable?pageSize=100', {
    headers: { authorization: `Bearer ${authToken}` },
  });
  return data;
}

export function useUnreadableJobBoards(authToken: string | undefined | null) {
  return useQuery({
    queryKey: [TeamsQueryKeys.UNREADABLE_JOB_BOARDS],
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    queryFn: () => fetchUnreadableJobBoards(authToken!),
    enabled: !!authToken,
  });
}
