import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ClosureReviewPage from '../../pages/teams/closure-review';
import api from '../../utils/api';

jest.mock('next/router', () => ({ useRouter: () => ({ replace: jest.fn(), query: {} }) }));
jest.mock('react-use', () => ({ useCookie: () => ['token-1'] }));
jest.mock('../../utils/api', () => ({ __esModule: true, default: { get: jest.fn(), post: jest.fn() } }));
jest.mock('../../context/auth-context', () => ({
  useAuth: () => ({ isDirectoryAdmin: true, isLoading: false, user: { uid: 'admin' } }),
}));
jest.mock('../../layout/approval-layout', () => ({
  ApprovalLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const mockGet = api.get as jest.Mock;
const mockPost = api.post as jest.Mock;

/** Serves `names` the way the API does: 20-row pages and a total. */
const serve = (lists: {
  open: string[];
  confirmed?: string[];
  scorecards?: string[];
  priorities?: Record<string, number>;
  signals?: Record<string, Record<string, unknown>>;
}) => {
  const priorityOf = (name: string) => lists.priorities?.[name] ?? 99;
  mockGet.mockImplementation(async (path: string) => {
    const url = new URL(path, 'https://api.example');
    const page = Number(url.searchParams.get('page'));
    const pageSize = Number(url.searchParams.get('pageSize'));
    const slice = (names: string[]) => names.slice((page - 1) * pageSize, page * pageSize);
    if (url.pathname.endsWith('/stats')) return { data: { AFFINITY: {}, ACTIVITY_SCORECARD: {} } };
    if (url.pathname.endsWith('/team-activity-scorecards')) {
      const all = (lists.scorecards ?? []).filter((name) => name.includes(url.searchParams.get('q') ?? ''));
      const items = slice(all).map((name) => ({
        team: { uid: name, name, status: 'ACTIVE', logoUrl: null },
        score: 10,
        stage: 'AI',
        consecutiveWebsiteFailures: 0,
      }));
      return { data: { items, total: all.length, page, pageSize, autoConfirmThreshold: 90 } };
    }
    const priority = url.searchParams.get('priority');
    const all = (url.searchParams.get('state') === 'CONFIRMED' ? lists.confirmed ?? [] : lists.open).filter(
      (name) =>
        name.includes(url.searchParams.get('q') ?? '') && (priority === null || priorityOf(name) === Number(priority))
    );
    const items = slice(all).map((name) => ({
      uid: name,
      state: url.searchParams.get('state'),
      source: 'ACTIVITY_SCORECARD',
      score: 92,
      autoConfirmed: !!lists.signals?.[name],
      detectedAt: '2026-12-16T20:00:00.000Z',
      reviewedByEmail: lists.signals?.[name] ? 'system' : null,
      signals: { type: 'activity', strongUrls: [], websiteOutcome: null, ...(lists.signals?.[name] ?? {}) },
      evidence: { summary: null, evidence: [], websiteOutcome: null, scoredAt: null },
      team: { uid: name, name, status: 'ACTIVE', priority: priorityOf(name), logoUrl: null },
    }));
    return { data: { items, total: all.length, page, pageSize } };
  });
};

const names = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => `${prefix} ${i + 1}`);

const renderPage = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ClosureReviewPage />
    </QueryClientProvider>
  );

describe('ClosureReviewPage pagination', () => {
  beforeEach(() => jest.clearAllMocks());

  it('reaches candidates beyond the first 100', async () => {
    serve({ open: names('Team', 178) });
    renderPage();
    expect(await screen.findByText('Team 1')).toBeTruthy();
    expect(screen.queryByText('Team 21')).toBeNull();
    expect(screen.getByText('1–20 of 178')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '9' }));
    expect(await screen.findByText('Team 178')).toBeTruthy();
    expect(screen.getByText('161–178 of 178')).toBeTruthy();
    expect((screen.getByRole('button', { name: /Next/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('returns to the first page when the tab changes', async () => {
    serve({ open: names('Team', 45), confirmed: names('Closed', 30) });
    renderPage();
    await screen.findByText('Team 1');
    fireEvent.click(screen.getByRole('button', { name: /Next/ }));
    await screen.findByText('Team 21');
    fireEvent.click(screen.getByRole('button', { name: 'Confirmed' }));
    expect(await screen.findByText('Closed 1')).toBeTruthy();
    expect(screen.getByText('1–20 of 30')).toBeTruthy();
  });

  it('goes back a page when the last candidate on the last page is confirmed', async () => {
    const open = names('Team', 21);
    serve({ open });
    mockPost.mockImplementation(async () => {
      open.pop();
      return { data: {} };
    });
    jest.spyOn(window, 'confirm').mockReturnValue(true);
    renderPage();
    await screen.findByText('Team 1');
    fireEvent.click(screen.getByRole('button', { name: /Next/ }));
    await screen.findByText('Team 21');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm closure' }));
    expect(await screen.findByText('Team 20')).toBeTruthy();
    expect(screen.queryByText('Team 21')).toBeNull();
  });

  it('searches by team name and sorts by score from the first page', async () => {
    serve({ open: [...names('Team', 40), 'Mosaia'] });
    renderPage();
    await screen.findByText('Team 1');
    fireEvent.click(screen.getByRole('button', { name: /Next/ }));
    await screen.findByText('Team 21');
    fireEvent.change(screen.getByLabelText('Sort'), { target: { value: 'score' } });
    expect(await screen.findByText('Team 1')).toBeTruthy();
    expect(mockGet.mock.calls.some(([path]) => path.includes('sort=score') && path.includes('page=1'))).toBe(true);

    fireEvent.change(screen.getByPlaceholderText('Search team name'), { target: { value: 'Mosa' } });
    expect(await screen.findByText('Mosaia')).toBeTruthy();
    expect(screen.queryByText('Team 1')).toBeNull();
    expect(screen.getByText('1 team')).toBeTruthy();
  });

  it('shows the configured automatic closure threshold in the score filter', async () => {
    serve({ open: [], scorecards: ['Alpha'] });
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Scorecards' }));
    const option = (await screen.findByRole('option', { name: 'Above 90%' })) as HTMLOptionElement;
    expect(option.value).toBe('91');
  });

  it('hides the controls for a single page', async () => {
    serve({ open: names('Team', 20) });
    renderPage();
    await screen.findByText('Team 20');
    expect(screen.queryByRole('button', { name: /Next/ })).toBeNull();
  });

  it('pages scorecards and returns to the first page on a new search', async () => {
    serve({ open: [], scorecards: [...names('Alpha', 30), ...names('Beta', 25)] });
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Scorecards' }));
    await screen.findByText('Alpha 1');
    fireEvent.click(screen.getByRole('button', { name: '3' }));
    expect(await screen.findByText('Beta 25')).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('Search team name'), { target: { value: 'Beta' } });
    await waitFor(() => expect(screen.getByText('1–20 of 25')).toBeTruthy());
    expect(await screen.findByText('Beta 1')).toBeTruthy();
  });
});

describe('ClosureReviewPage priority and closing rule (LAB-3741)', () => {
  beforeEach(() => jest.clearAllMocks());

  const listCalls = () =>
    mockGet.mock.calls.map(([path]) => path as string).filter((path) => path.includes('/team-closure-candidates?'));

  it('sends no priority filter by default and shows each team priority', async () => {
    serve({ open: ['Alpha', 'Beta'], priorities: { Alpha: 1, Beta: 5 } });
    renderPage();
    await screen.findByText('Alpha');
    expect(listCalls().every((path) => !path.includes('priority='))).toBe(true);
    expect(screen.getByText('P1 · Active')).toBeTruthy();
    expect(screen.getByText('P5 · Active')).toBeTruthy();
  });

  it('filters to one priority from the first page', async () => {
    const open = [...names('Low', 30), ...names('Key', 3)];
    serve({ open, priorities: Object.fromEntries(names('Key', 3).map((name) => [name, 1])) });
    renderPage();
    await screen.findByText('Low 1');
    fireEvent.click(screen.getByRole('button', { name: /Next/ }));
    await screen.findByText('Low 21');

    fireEvent.change(screen.getByLabelText('Priority'), { target: { value: '1' } });

    expect(await screen.findByText('Key 1')).toBeTruthy();
    expect(screen.queryByText('Low 1')).toBeNull();
    expect(screen.getByText('3 teams')).toBeTruthy();
    expect(listCalls().some((path) => path.includes('priority=1') && path.includes('page=1'))).toBe(true);
  });

  it('sorts by priority from the first page', async () => {
    serve({ open: names('Team', 25) });
    renderPage();
    await screen.findByText('Team 1');
    fireEvent.click(screen.getByRole('button', { name: /Next/ }));
    await screen.findByText('Team 21');
    fireEvent.change(screen.getByLabelText('Sort'), { target: { value: 'priority' } });
    expect(await screen.findByText('Team 1')).toBeTruthy();
    expect(listCalls().some((path) => path.includes('sort=priority') && path.includes('page=1'))).toBe(true);
  });

  it('shows which rule closed a team, and the dead-website signals', async () => {
    serve({
      open: [],
      confirmed: ['Gone', 'Shut', 'Old'],
      priorities: { Gone: 5 },
      signals: {
        Gone: {
          rule: 'dead_site',
          websiteOutcome: 'DNS_FAILURE',
          score: 85,
          consecutiveWebsiteFailures: 3,
          priority: 5,
          aliveWindowDays: 365,
        },
        Shut: { rule: 'strong_evidence' },
        Old: {},
      },
    });
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Confirmed' }));
    expect(await screen.findByText('Auto · dead website')).toBeTruthy();
    expect(
      screen.getByText('Website failed 3 checks in a row (DNS_FAILURE) · Priority 5 · No alive signal in 365 days')
    ).toBeTruthy();
    expect(screen.getByText('Auto · strong evidence')).toBeTruthy();
    expect(screen.getByText('Auto')).toBeTruthy();
  });
});
