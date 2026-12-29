import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import api from '../../utils/api';

// Mirrors the web-api project activity response (LAB-3709).
export type ProjectStatus = 'ACTIVE' | 'INACTIVE';
export type ProjectProposal = ProjectStatus | 'UNCLASSIFIED';
export type ProjectActivityView = 'needs_review' | 'active' | 'inactive' | 'unclassified' | 'all';

export type ProjectActivityRepo = {
  name: string;
  url: string;
  archived: boolean;
  lastCommitAt: string | null;
  botOnly: boolean;
};

export type ProjectActivityItem = {
  project: { uid: string; name: string; status: ProjectStatus; logoUrl: string | null };
  team: { uid: string; name: string; status: ProjectStatus } | null;
  proposal: ProjectProposal;
  /** 0-100, how likely the project is inactive; null until the first scored check. */
  score: number | null;
  reasons: { code: string; detail: string }[];
  /** Null until the first check. */
  evidence: {
    github: { outcome: string; lastActivityAt: string | null; repos: ProjectActivityRepo[] };
    website: { url: string; state: string; outcome: string | null; finalUrl: string | null } | null;
  } | null;
  checkedAt: string | null;
  lastError: string | null;
  decision: {
    status: ProjectStatus;
    onProposal: ProjectProposal;
    at: string;
    byEmail: string | null;
    note: string | null;
    automatic: boolean;
  } | null;
};

type ProjectActivityResponse = {
  items: ProjectActivityItem[];
  total: number;
  counts: Record<ProjectActivityView, number>;
  /** Projects that are inactive now because the score closed them. */
  autoClosed: number;
  autoClose: { enabled: boolean; minScore: number };
  page: number;
  pageSize: number;
};

export type ProjectActivityFilters = { view: ProjectActivityView; q: string; page: number; pageSize: number };

const QUERY_KEY = 'PROJECT_ACTIVITY';
const PATH = '/v1/admin/project-activity';
const authConfig = (authToken: string) => ({ headers: { authorization: `Bearer ${authToken}` } });

export function useProjectActivity(authToken: string | undefined | null, filters: ProjectActivityFilters) {
  return useQuery({
    queryKey: [QUERY_KEY, filters],
    queryFn: async () => {
      const params = new URLSearchParams({
        view: filters.view,
        page: String(filters.page),
        pageSize: String(filters.pageSize),
      });
      if (filters.q.trim()) params.set('q', filters.q.trim());
      const { data } = await api.get<ProjectActivityResponse>(
        `${PATH}?${params.toString()}`,
        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
        authConfig(authToken!)
      );
      return data;
    },
    enabled: !!authToken,
    keepPreviousData: true,
  });
}

type DecisionParams = { authToken: string; projectUid: string; status: ProjectStatus; note: string };

export function useDecideProjectStatus() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ authToken, projectUid, status, note }: DecisionParams) => {
      await api.post(
        `${PATH}/${projectUid}/decision`,
        { status, ...(note.trim() ? { note: note.trim() } : {}) },
        authConfig(authToken)
      );
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: [QUERY_KEY] }),
  });
}

/** Starts a check. It runs on after the answer, so the list is not refreshed here. */
export function useStartProjectActivityRun() {
  return useMutation({
    mutationFn: async ({ authToken }: { authToken: string }) => {
      await api.post(`${PATH}/run`, {}, authConfig(authToken));
    },
  });
}
