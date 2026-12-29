import React, { useEffect, useState } from 'react';
import { GetServerSideProps } from 'next';
import { parseCookies } from 'nookies';
import { toast } from 'react-toastify';
import { useRouter } from 'next/router';
import { useCookie } from 'react-use';

import { ApprovalLayout } from '../../layout/approval-layout';
import { useAuth } from '../../context/auth-context';
import { WEB_UI_BASE_URL } from '../../utils/constants';
import { LIST_PAGE_SIZE, ListPagination } from '../../components/team-closure/ListPagination';
import {
  ProjectActivityItem,
  ProjectActivityView,
  ProjectStatus,
  useDecideProjectStatus,
  useProjectActivity,
  useStartProjectActivityRun,
} from '../../hooks/projects/useProjectActivity';
import s from '../teams/closure-review.module.scss';

const TABS: { value: ProjectActivityView; label: string }[] = [
  { value: 'needs_review', label: 'Needs review' },
  { value: 'active', label: 'Active' },
  { value: 'inactive', label: 'Inactive' },
  { value: 'unclassified', label: 'Unclassified' },
  { value: 'all', label: 'All' },
];

const LABELS = { ACTIVE: 'Active', INACTIVE: 'Inactive', UNCLASSIFIED: 'Unclassified' } as const;
const PROPOSAL_CLASSES = { ACTIVE: s.scoreLow, INACTIVE: s.scoreHigh, UNCLASSIFIED: s.scoreNone } as const;

/** The signals behind the score, as chips. A code without a label shows only in the evidence. */
const SIGNAL_LABELS: Record<string, string> = {
  RECENT_COMMIT: 'Recent commits',
  RECENTLY_CREATED: 'New project',
  LONG_SILENCE: 'No commits for over a year',
  QUIET: 'No commits for 3 months',
  ALL_ARCHIVED: 'Repositories archived',
  BOT_COMMITS_ONLY: 'Bot commits only',
  GITHUB_NOT_FOUND: 'GitHub link broken',
  NO_GITHUB_LINK: 'No GitHub link',
  TEAM_INACTIVE: 'Team inactive',
  WEBSITE_DEAD: 'Website dead',
  WEBSITE_FAILED_ONCE: 'Website failed once',
  WEBSITE_OK: 'Website works',
  NO_WEBSITE: 'No website',
};
const REVIEW_SCORE = 50;

const formatDate = (value: string | null) => (value ? new Date(value).toLocaleDateString() : '—');
// Commit dates are shown in UTC, like the dates in the reasons.
const formatCommitDate = (value: string | null) => (value ? value.slice(0, 10) : 'no commit by a person');

const Evidence: React.FC<{ item: ProjectActivityItem }> = ({ item }) => {
  const { evidence, reasons, lastError } = item;
  return (
    <div>
      {evidence ? (
        <ul className={s.evidenceList}>
          {reasons.map((reason) => (
            <li key={reason.code}>{reason.detail}</li>
          ))}
        </ul>
      ) : (
        <div className={s.muted}>Not checked yet</div>
      )}
      {evidence?.github.repos.map((repo) => (
        <div key={repo.url} className={s.muted}>
          <a href={repo.url} target="_blank" rel="noreferrer" className={s.link}>
            {repo.name}
          </a>{' '}
          · {formatCommitDate(repo.lastCommitAt)}
          {repo.archived && ' · archived'}
        </div>
      ))}
      {evidence?.website && (
        <a href={evidence.website.url} target="_blank" rel="noreferrer" className={s.link}>
          Website
        </a>
      )}
      {lastError && <div className={s.muted}>Latest check failed: {lastError}. Earlier evidence is shown.</div>}
    </div>
  );
};

const Signals: React.FC<{ item: ProjectActivityItem }> = ({
  item: { proposal, score, reasons, decision, project },
}) => (
  <div className={s.chips}>
    {project.status === 'INACTIVE' && decision?.automatic && <span className={s.autoChip}>Auto · high score</span>}
    {score === null ? (
      <span className={s.sourceChip}>Not scored yet</span>
    ) : (
      <span className={score >= REVIEW_SCORE ? s.scoreChip : s.sourceChip}>{score}% inactive</span>
    )}
    <span className={PROPOSAL_CLASSES[proposal]}>{LABELS[proposal]}</span>
    {reasons.map(
      ({ code }) =>
        SIGNAL_LABELS[code] && (
          <span key={code} className={s.chip}>
            {SIGNAL_LABELS[code]}
          </span>
        )
    )}
  </div>
);

type Pending = { item: ProjectActivityItem; status: ProjectStatus };

const ActivityReviewPage: React.FC = () => {
  const router = useRouter();
  const { isDirectoryAdmin, isLoading, user } = useAuth();
  const [authToken] = useCookie('plnadmin');
  const [view, setView] = useState<ProjectActivityView>('needs_review');
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [pending, setPending] = useState<Pending | null>(null);
  const [note, setNote] = useState('');

  const {
    data,
    isLoading: listLoading,
    isError,
    isPreviousData,
  } = useProjectActivity(authToken, { view, q, page, pageSize: LIST_PAGE_SIZE });
  const decide = useDecideProjectStatus();
  const startRun = useStartProjectActivityRun();

  useEffect(() => {
    if (!isLoading && user && !isDirectoryAdmin) router.replace('/access-denied');
  }, [isLoading, user, isDirectoryAdmin, router]);

  useEffect(() => {
    if (isError) toast.error('Failed to load projects. Please try again.');
  }, [isError]);

  useEffect(() => {
    if (search === q) return;
    const timer = setTimeout(() => {
      setQ(search);
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [search, q]);

  // Deciding on the last project of the last page leaves that page empty: go to the new last page.
  const lastPage = data ? Math.max(1, Math.ceil(data.total / LIST_PAGE_SIZE)) : null;
  useEffect(() => {
    if (lastPage !== null && !isPreviousData && page > lastPage) setPage(lastPage);
  }, [lastPage, isPreviousData, page]);

  if (!isLoading && user && !isDirectoryAdmin) return null;

  const closePrompt = () => {
    setPending(null);
    setNote('');
  };

  const onDecide = async () => {
    if (!authToken || !pending) return;
    const { item, status } = pending;
    try {
      await decide.mutateAsync({ authToken, projectUid: item.project.uid, status, note });
      toast.success(`${item.project.name} is ${LABELS[status].toLowerCase()}`);
      closePrompt();
    } catch {
      toast.error('Could not save the decision. Please try again.');
    }
  };

  const onRun = async () => {
    if (!authToken) return;
    try {
      await startRun.mutateAsync({ authToken });
      toast.success('Check started. Reload the page in about a minute.');
    } catch (error) {
      const inProgress = (error as { response?: { status?: number } })?.response?.status === 409;
      if (inProgress) toast.info('A check is already in progress.');
      else toast.error('Could not start the check. Please try again.');
    }
  };

  const items = data?.items ?? [];
  const busy = decide.isLoading;

  return (
    <ApprovalLayout>
      <div className={s.root}>
        <div className={s.header}>
          <div>
            <span className={s.title}>Projects — Closure Review</span>
            <p className={s.subtitle}>
              A weekly check scores how likely each project is inactive, from GitHub commits, the website and the
              maintainer team.{' '}
              {data?.autoClose.enabled
                ? `Projects at ${data.autoClose.minScore}% or more are closed automatically and can be set back to active. The rest wait for your decision.`
                : 'Nothing changes until you decide.'}
            </p>
            {data && (
              <p className={s.stats}>
                {data.counts.needs_review} to review · {data.counts.inactive} inactive, {data.autoClosed} of them closed
                automatically
              </p>
            )}
          </div>
          <div className={s.controls}>
            <button className={s.secondary} disabled={startRun.isLoading} onClick={onRun}>
              Run check now
            </button>
            <div className={s.tabs}>
              {TABS.map((tab) => (
                <button
                  key={tab.value}
                  className={tab.value === view ? s.tabActive : s.tab}
                  onClick={() => {
                    setView(tab.value);
                    setPage(1);
                  }}
                >
                  {tab.label}
                  {data && ` (${data.counts[tab.value]})`}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className={s.filters}>
          <input
            className={s.input}
            placeholder="Search project name"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>

        {listLoading || isPreviousData ? (
          <div className={s.empty}>Loading…</div>
        ) : items.length === 0 ? (
          <div className={s.empty}>{q.trim() ? `No projects match “${q.trim()}”.` : 'No projects here.'}</div>
        ) : (
          <table className={s.table}>
            <thead>
              <tr>
                <th>Project</th>
                <th>Signals</th>
                <th>Evidence</th>
                <th>Checked</th>
                <th>Decision</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const { project, team, decision } = item;
                return (
                  <tr key={project.uid}>
                    <td>
                      <div className={s.team}>
                        {project.logoUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={project.logoUrl} alt="" className={s.logo} />
                        ) : (
                          <div className={s.logoPlaceholder} />
                        )}
                        <div>
                          <a
                            href={`${WEB_UI_BASE_URL}/projects/${project.uid}`}
                            target="_blank"
                            rel="noreferrer"
                            className={s.teamName}
                          >
                            {project.name}
                          </a>
                          <div className={s.muted}>Status: {LABELS[project.status]}</div>
                          <div className={s.muted}>
                            {team ? `${team.name} · ${LABELS[team.status]} team` : 'No maintainer team'}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td>
                      <Signals item={item} />
                    </td>
                    <td>
                      <Evidence item={item} />
                    </td>
                    <td>{formatDate(item.checkedAt)}</td>
                    <td>
                      <div className={s.review}>
                        {decision && (
                          <div className={s.muted}>
                            {LABELS[decision.status]} · {formatDate(decision.at)} ·{' '}
                            {decision.automatic ? 'Automatic' : decision.byEmail ?? '—'}
                            {decision.note && <div className={s.note}>“{decision.note}”</div>}
                          </div>
                        )}
                        <div className={s.actions}>
                          {project.status === 'ACTIVE' ? (
                            <>
                              <button
                                className={s.danger}
                                disabled={busy}
                                onClick={() => setPending({ item, status: 'INACTIVE' })}
                              >
                                Mark inactive
                              </button>
                              {view === 'needs_review' && (
                                <button
                                  className={s.secondary}
                                  disabled={busy}
                                  onClick={() => setPending({ item, status: 'ACTIVE' })}
                                >
                                  Keep active
                                </button>
                              )}
                            </>
                          ) : (
                            <>
                              <button
                                className={s.primary}
                                disabled={busy}
                                onClick={() => setPending({ item, status: 'ACTIVE' })}
                              >
                                Mark active
                              </button>
                              {view === 'needs_review' && (
                                <button
                                  className={s.secondary}
                                  disabled={busy}
                                  onClick={() => setPending({ item, status: 'INACTIVE' })}
                                >
                                  Keep inactive
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {data && <ListPagination key={`${view}|${q}`} page={page} total={data.total} onPageChange={setPage} />}
      </div>

      {pending && (
        <div className={s.backdrop} onClick={() => !busy && closePrompt()}>
          <div className={s.modal} role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <h3 className={s.modalTitle}>
              {pending.item.project.status === pending.status ? 'Keep' : 'Mark'} {pending.item.project.name}{' '}
              {LABELS[pending.status].toLowerCase()}?
            </h3>
            <p className={s.muted}>
              {pending.status === 'INACTIVE'
                ? 'The project shows only under “Inactive projects only” on the Projects page. Its own page stays open.'
                : 'The project shows in the default list on the Projects page.'}
              {pending.item.project.status === pending.status &&
                ' It is not proposed again for 12 months unless the proposal changes.'}
            </p>
            <textarea
              className={s.textarea}
              placeholder="Note (optional), e.g. Stable, still used"
              maxLength={500}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
            <div className={s.actions}>
              <button className={s.secondary} disabled={busy} onClick={closePrompt}>
                Cancel
              </button>
              <button className={s.primary} disabled={busy} onClick={onDecide}>
                Confirm
              </button>
            </div>
          </div>
        </div>
      )}
    </ApprovalLayout>
  );
};

export default ActivityReviewPage;

export const getServerSideProps: GetServerSideProps = async (ctx) => {
  const cookies = parseCookies(ctx);
  if (!cookies['plnadmin']) {
    return { redirect: { destination: '/login', permanent: false } };
  }
  return { props: {} };
};
