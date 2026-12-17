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
const serve = (lists: { open: string[]; confirmed?: string[]; scorecards?: string[] }) => {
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
    const all = (url.searchParams.get('state') === 'CONFIRMED' ? lists.confirmed ?? [] : lists.open).filter((name) =>
      name.includes(url.searchParams.get('q') ?? '')
    );
    const items = slice(all).map((name) => ({
      uid: name,
      state: url.searchParams.get('state'),
      source: 'ACTIVITY_SCORECARD',
      score: 92,
      autoConfirmed: false,
      detectedAt: '2026-12-16T20:00:00.000Z',
      signals: { type: 'activity', strongUrls: [], websiteOutcome: null },
      evidence: { summary: null, evidence: [], websiteOutcome: null, scoredAt: null },
      team: { uid: name, name, status: 'ACTIVE', logoUrl: null },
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
