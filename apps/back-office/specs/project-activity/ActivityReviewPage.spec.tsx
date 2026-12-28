import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { toast } from 'react-toastify';
import ActivityReviewPage from '../../pages/projects/activity-review';
import { Menu } from '../../components/menu/menu';
import api from '../../utils/api';

let mockIsDirectoryAdmin = true;
const mockReplace = jest.fn();

jest.mock('next/router', () => ({ useRouter: () => ({ replace: mockReplace, query: {} }) }));
jest.mock('react-use', () => ({ useCookie: () => ['token-1'] }));
jest.mock('react-toastify', () => ({ toast: { success: jest.fn(), error: jest.fn(), info: jest.fn() } }));
jest.mock('../../utils/api', () => ({ __esModule: true, default: { get: jest.fn(), post: jest.fn() } }));
jest.mock('../../context/auth-context', () => ({
  useAuth: () => ({
    isDirectoryAdmin: mockIsDirectoryAdmin,
    isLoading: false,
    user: { uid: 'admin' },
    canViewDemoDays: false,
    hasPermission: () => false,
  }),
}));
// Its counts need the members API.
jest.mock('../../components/menu/components/MembersV2Menu/MembersV2Menu', () => ({ MembersV2Menu: () => null }));
jest.mock('../../layout/approval-layout', () => ({
  ApprovalLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

let mockAutoClose = { enabled: false, minScore: 80 };
const mockGet = api.get as jest.Mock;
const mockPost = api.post as jest.Mock;

type Row = { name: string; status?: string; proposal?: string; rest?: object };

/** Serves the rows the way the API does: by view, with the count of every view. */
const serve = (rows: Row[]) => {
  const views: Record<string, (row: Row) => boolean> = {
    needs_review: ({ status = 'ACTIVE', proposal = 'INACTIVE' }) => proposal !== 'UNCLASSIFIED' && proposal !== status,
    active: ({ status = 'ACTIVE' }) => status === 'ACTIVE',
    inactive: ({ status }) => status === 'INACTIVE',
    unclassified: ({ proposal }) => proposal === 'UNCLASSIFIED',
    all: () => true,
  };
  mockGet.mockImplementation(async (path: string) => {
    const params = new URL(path, 'https://api.example').searchParams;
    const page = Number(params.get('page'));
    const pageSize = Number(params.get('pageSize'));
    const found = rows.filter(({ name }) => name.includes(params.get('q') ?? ''));
    const inView = found.filter(views[params.get('view') as string]);
    return {
      data: {
        items: inView
          .slice((page - 1) * pageSize, page * pageSize)
          .map(({ name, status = 'ACTIVE', proposal = 'INACTIVE', rest }) => ({
            project: { uid: name, name, status, logoUrl: null },
            team: { uid: 't', name: 'Acme', status: 'ACTIVE' },
            proposal,
            score: 80,
            reasons: [{ code: 'LONG_SILENCE', detail: 'Last commit by a person: 2023-01-02' }],
            evidence: {
              github: {
                outcome: 'FOUND',
                lastActivityAt: '2023-01-02T00:00:00.000Z',
                repos: [
                  {
                    name: 'acme/atlas',
                    url: 'https://github.com/acme/atlas',
                    archived: false,
                    lastCommitAt: '2023-01-02T00:00:00.000Z',
                    botOnly: false,
                  },
                ],
              },
              website: { url: 'https://atlas.example/', state: 'OK', outcome: 'OK', finalUrl: null },
            },
            checkedAt: '2026-12-21T07:00:00.000Z',
            lastError: null,
            decision: null,
            ...rest,
          })),
        total: inView.length,
        counts: Object.fromEntries(Object.entries(views).map(([view, test]) => [view, found.filter(test).length])),
        autoClosed: found.filter(({ rest }) => (rest as { decision?: { automatic?: boolean } })?.decision?.automatic)
          .length,
        autoClose: mockAutoClose,
        page,
        pageSize,
      },
    };
  });
};

const renderPage = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ActivityReviewPage />
    </QueryClientProvider>
  );
const menuLinks = () => screen.queryAllByText('Closure Review').map((el) => el.closest('a')?.getAttribute('href'));
const button = (name: string | RegExp) => screen.getByRole('button', { name });

describe('ActivityReviewPage', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIsDirectoryAdmin = true;
    mockAutoClose = { enabled: false, minScore: 80 };
  });

  it('opens on the projects that need review, with a count on every tab', async () => {
    serve([{ name: 'Atlas' }, { name: 'Beacon', proposal: 'ACTIVE' }, { name: 'Comet', proposal: 'UNCLASSIFIED' }]);
    renderPage();
    expect(await screen.findByText('Atlas')).toBeTruthy();
    expect(screen.queryByText('Beacon')).toBeNull();
    expect(button('Needs review (1)')).toBeTruthy();
    expect(button('Active (3)')).toBeTruthy();
    expect(button('Inactive (0)')).toBeTruthy();
    expect(button('Unclassified (1)')).toBeTruthy();

    fireEvent.click(button('Unclassified (1)'));
    expect(await screen.findByText('Comet')).toBeTruthy();
    expect(screen.queryByText('Atlas')).toBeNull();
  });

  it('shows the evidence with its links, the team and a failed check', async () => {
    serve([{ name: 'Atlas', rest: { lastError: 'GitHub answered 403' } }]);
    renderPage();
    expect(await screen.findByText('Last commit by a person: 2023-01-02')).toBeTruthy();
    expect(screen.getByText('acme/atlas').getAttribute('href')).toBe('https://github.com/acme/atlas');
    expect(screen.getByText('Website').getAttribute('href')).toBe('https://atlas.example/');
    expect(screen.getByText('Acme · Active team')).toBeTruthy();
    expect(screen.getByText(/GitHub answered 403/)).toBeTruthy();
  });

  it('shows the percent with its signals, and that nothing closes by itself while automatic closing is off', async () => {
    serve([{ name: 'Atlas' }]);
    renderPage();
    expect(await screen.findByText('80% inactive')).toBeTruthy();
    expect(screen.getByText('No commits for over a year')).toBeTruthy();
    expect(screen.getByText(/Nothing changes until you decide/)).toBeTruthy();
    expect(screen.queryByText('Auto · high score')).toBeNull();
  });

  it('marks a project the score closed, and offers to set it back', async () => {
    mockAutoClose = { enabled: true, minScore: 80 };
    const decision = { status: 'INACTIVE', onProposal: 'INACTIVE', at: '2026-12-28T07:00:00.000Z', byEmail: 'system' };
    serve([{ name: 'Dune', status: 'INACTIVE', rest: { decision: { ...decision, note: null, automatic: true } } }]);
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Inactive (1)' }));
    expect(await screen.findByText('Auto · high score')).toBeTruthy();
    expect(screen.getByText(/Projects at 80% or more are closed automatically/)).toBeTruthy();
    expect(screen.getByText(/1 of them closed/)).toBeTruthy();
    expect(screen.getByText(/· Automatic/)).toBeTruthy();
    expect(button('Mark active')).toBeTruthy();
  });

  it('says when a project was never checked', async () => {
    serve([{ name: 'Atlas', rest: { evidence: null, reasons: [], score: null, checkedAt: null } }]);
    renderPage();
    expect(await screen.findByText('Not checked yet')).toBeTruthy();
    expect(screen.getByText('Not scored yet')).toBeTruthy();
  });

  it('marks a project inactive with a note; the row leaves and the counts change', async () => {
    const rows: Row[] = [{ name: 'Atlas' }, { name: 'Beacon' }];
    serve(rows);
    mockPost.mockImplementation(async () => {
      rows[0].status = 'INACTIVE';
      return { data: {} };
    });
    renderPage();
    await screen.findByText('Atlas');
    fireEvent.click(screen.getAllByRole('button', { name: 'Mark inactive' })[0]);
    expect(mockPost).not.toHaveBeenCalled();

    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText(/Mark Atlas inactive\?/)).toBeTruthy();
    fireEvent.change(dialog.getByPlaceholderText(/Note/), { target: { value: ' Repo moved ' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Confirm' }));

    await waitFor(() => expect(button('Needs review (1)')).toBeTruthy());
    expect(button('Inactive (1)')).toBeTruthy();
    expect(screen.queryByText('Atlas')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mockPost).toHaveBeenCalledWith(
      '/v1/admin/project-activity/Atlas/decision',
      { status: 'INACTIVE', note: 'Repo moved' },
      { headers: { authorization: 'Bearer token-1' } }
    );
  });

  it('keeps a project active, and undoes an inactive one', async () => {
    serve([{ name: 'Atlas' }, { name: 'Dune', status: 'INACTIVE', proposal: 'INACTIVE' }]);
    mockPost.mockResolvedValue({ data: {} });
    renderPage();
    await screen.findByText('Atlas');
    fireEvent.click(button('Keep active'));
    fireEvent.click(button('Confirm'));
    await waitFor(() => expect(mockPost.mock.calls[0][1]).toEqual({ status: 'ACTIVE' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(button('Inactive (1)'));
    await screen.findByText('Dune');
    fireEvent.click(button('Mark active'));
    fireEvent.click(button('Confirm'));
    await waitFor(() => expect(mockPost.mock.calls[1][0]).toContain('/Dune/decision'));
    expect(mockPost.mock.calls[1][1]).toEqual({ status: 'ACTIVE' });
  });

  it('keeps the prompt and its note open when saving fails', async () => {
    serve([{ name: 'Atlas' }]);
    mockPost.mockRejectedValue(new Error('500'));
    renderPage();
    await screen.findByText('Atlas');
    fireEvent.click(button('Mark inactive'));
    fireEvent.change(screen.getByPlaceholderText(/Note/), { target: { value: 'Repo moved' } });
    fireEvent.click(button('Confirm'));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect((screen.getByPlaceholderText(/Note/) as HTMLTextAreaElement).value).toBe('Repo moved');
  });

  it('starts a check, and says when one is already running', async () => {
    serve([]);
    renderPage();
    mockPost.mockResolvedValueOnce({ status: 202, data: { started: true } });
    fireEvent.click(button('Run check now'));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(expect.stringContaining('Check started')));
    expect(mockPost.mock.calls[0][0]).toBe('/v1/admin/project-activity/run');

    mockPost.mockRejectedValueOnce({ response: { status: 409 } });
    fireEvent.click(button('Run check now'));
    await waitFor(() => expect(toast.info).toHaveBeenCalledWith('A check is already in progress.'));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('searches from the first page', async () => {
    serve([...Array.from({ length: 25 }, (_, i) => ({ name: `Project ${i + 1}` })), { name: 'Atlas' }]);
    renderPage();
    await screen.findByText('Project 1');
    fireEvent.click(button(/Next/));
    expect(await screen.findByText('Atlas')).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('Search project name'), { target: { value: 'Project 2' } });
    expect(await screen.findByText('Project 2')).toBeTruthy();
    expect(mockGet.mock.calls.some(([path]) => path.includes('q=Project+2') && path.includes('page=1'))).toBe(true);
  });

  it('is for directory admins only, in the menu too', async () => {
    serve([{ name: 'Atlas' }]);
    const { unmount } = render(<Menu />);
    expect(menuLinks()).toContain('/projects/activity-review');
    unmount();

    mockIsDirectoryAdmin = false;
    render(<Menu />);
    expect(menuLinks()).not.toContain('/projects/activity-review');
    renderPage();
    expect(mockReplace).toHaveBeenCalledWith('/access-denied');
    expect(screen.queryByText('Projects — Closure Review')).toBeNull();
  });
});
