import React, { useEffect, useState } from 'react';
import { GetServerSideProps } from 'next';
import { parseCookies } from 'nookies';
import { toast } from 'react-toastify';
import { useRouter } from 'next/router';
import { useCookie } from 'react-use';

import { ApprovalLayout } from '../../layout/approval-layout';
import { useAuth } from '../../context/auth-context';
import { WEB_UI_BASE_URL } from '../../utils/constants';
import {
  AffinitySignal,
  ClosureCandidate,
  ClosureCandidateFilters,
  ClosureCandidateSource,
  ClosureCandidateState,
  useConfirmTeamClosure,
  useDismissTeamClosure,
  useReactivateTeamClosure,
  useTeamClosureCandidates,
  useTeamClosureStats,
} from '../../hooks/teams/useTeamClosureCandidates';
import { EvidenceList } from '../../components/team-closure/EvidenceList';
import { LIST_PAGE_SIZE, ListPagination } from '../../components/team-closure/ListPagination';
import { ScorecardsTab } from '../../components/team-closure/ScorecardsTab';
import s from './closure-review.module.scss';

type Tab = ClosureCandidateState | 'SCORECARDS';

const TABS: { value: Tab; label: string }[] = [
  { value: 'OPEN', label: 'Open' },
  { value: 'CONFIRMED', label: 'Confirmed' },
  { value: 'DISMISSED', label: 'Dismissed' },
  { value: 'REACTIVATED', label: 'Reactivated' },
  { value: 'SCORECARDS', label: 'Scorecards' },
];

const PRIORITY_OPTIONS: { value: string; label: string }[] = [
  { value: '', label: 'All priorities' },
  ...[1, 2, 3, 4, 5, 99].map((priority) => ({ value: String(priority), label: `Priority ${priority}` })),
];

const AUTO_RULE_LABELS: Record<string, string> = {
  dead_site: 'Auto · dead website',
  strong_evidence: 'Auto · strong evidence',
};

const SOURCE_OPTIONS: { value: ClosureCandidateSource | ''; label: string }[] = [
  { value: '', label: 'All sources' },
  { value: 'AFFINITY', label: 'Affinity' },
  { value: 'ACTIVITY_SCORECARD', label: 'Activity scorecard' },
];

// Affinity dates are stored as UTC midnight; format in UTC so they don't shift a day back in the Americas.
const formatDate = (value: string | null) =>
  value ? new Date(value).toLocaleDateString(undefined, { timeZone: 'UTC' }) : '—';

const signalLabel = (signal: AffinitySignal) =>
  `${signal.field === 'dealStatus' ? 'Deal status' : 'Tag'}: “${signal.keyword}”`;

const CandidateEvidence: React.FC<{ candidate: ClosureCandidate }> = ({ candidate }) => {
  if (candidate.source === 'ACTIVITY_SCORECARD') {
    const evidence = candidate.evidence;
    const items = [...(evidence.evidence ?? [])].sort(
      (a, b) => (a.strength === 'STRONG' ? 0 : 1) - (b.strength === 'STRONG' ? 0 : 1)
    );
    return (
      <div>
        {evidence.summary && <p className={s.summary}>{evidence.summary}</p>}
        {items.length > 0 ? <EvidenceList items={items} /> : <div className={s.muted}>No evidence items</div>}
        <div className={s.muted}>
          Website: {evidence.websiteOutcome ?? '—'} · Scored {formatDate(evidence.scoredAt)}
        </div>
      </div>
    );
  }
  const evidence = candidate.evidence;
  return (
    <dl className={s.evidence}>
      <dt>Company</dt>
      <dd>{evidence.affinityCompanyName}</dd>
      <dt>Deal status</dt>
      <dd>{evidence.dealStatus ?? '—'}</dd>
      <dt>Tags</dt>
      <dd>{evidence.tags.length ? evidence.tags.join(', ') : '—'}</dd>
      <dt>Exit date</dt>
      <dd>{formatDate(evidence.exitDate)}</dd>
      <dt>Last contact</dt>
      <dd>{formatDate(evidence.lastContactAt)}</dd>
      <dt>Pulled</dt>
      <dd>{formatDate(evidence.pulledAt)}</dd>
    </dl>
  );
};

const autoLabel = (candidate: ClosureCandidate) =>
  (candidate.source === 'ACTIVITY_SCORECARD' && candidate.signals.rule && AUTO_RULE_LABELS[candidate.signals.rule]) ||
  'Auto';

const CandidateSignals: React.FC<{ candidate: ClosureCandidate }> = ({ candidate }) => (
  <div className={s.chips}>
    <span className={s.sourceChip}>{candidate.source === 'AFFINITY' ? 'Affinity' : 'Scorecard'}</span>
    {candidate.autoConfirmed && <span className={s.autoChip}>{autoLabel(candidate)}</span>}
    {candidate.source === 'ACTIVITY_SCORECARD' ? (
      <>
        <span className={s.scoreChip}>{candidate.score ?? '—'}% inactive</span>
        {candidate.signals.rule === 'dead_site' && (
          <span className={s.chip}>
            Website failed {candidate.signals.consecutiveWebsiteFailures} checks in a row (
            {candidate.signals.websiteOutcome ?? '—'}) · Priority {candidate.signals.priority} · No alive signal in{' '}
            {candidate.signals.aliveWindowDays} days
          </span>
        )}
      </>
    ) : (
      candidate.signals.map((signal, index) => (
        <span key={index} className={s.chip}>
          {signalLabel(signal)}
        </span>
      ))
    )}
  </div>
);

const ClosureReviewPage: React.FC = () => {
  const router = useRouter();
  const { isDirectoryAdmin, isLoading, user } = useAuth();
  const [authToken] = useCookie('plnadmin');
  const [tab, setTab] = useState<Tab>('OPEN');
  const [source, setSource] = useState<ClosureCandidateSource | ''>('');
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<ClosureCandidateFilters['sort']>('detectedAt');
  const [priority, setPriority] = useState('');
  const [page, setPage] = useState(1);
  const [dismissing, setDismissing] = useState<ClosureCandidate | null>(null);
  const [note, setNote] = useState('');

  const state: ClosureCandidateState = tab === 'SCORECARDS' ? 'OPEN' : tab;
  const {
    data,
    isLoading: listLoading,
    isError,
    isPreviousData,
  } = useTeamClosureCandidates(authToken, {
    state,
    source: source || null,
    q,
    priority: priority ? Number(priority) : null,
    sort,
    page,
    pageSize: LIST_PAGE_SIZE,
  });
  const { data: stats } = useTeamClosureStats(authToken);
  const confirmMutation = useConfirmTeamClosure();
  const dismissMutation = useDismissTeamClosure();
  const reactivateMutation = useReactivateTeamClosure();

  useEffect(() => {
    if (!isLoading && user && !isDirectoryAdmin) router.replace('/access-denied');
  }, [isLoading, user, isDirectoryAdmin, router]);

  useEffect(() => {
    if (isError) toast.error('Failed to load closure candidates. Please try again.');
  }, [isError]);

  useEffect(() => {
    if (search === q) return;
    const timer = setTimeout(() => {
      setQ(search);
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [search, q]);

  // Reviewing the last candidate of the last page leaves that page empty: go to the new last page.
  const lastPage = data ? Math.max(1, Math.ceil(data.total / LIST_PAGE_SIZE)) : null;
  useEffect(() => {
    if (lastPage !== null && !isPreviousData && page > lastPage) setPage(lastPage);
  }, [lastPage, isPreviousData, page]);

  if (!isLoading && user && !isDirectoryAdmin) return null;

  const onConfirm = async (candidate: ClosureCandidate) => {
    if (!authToken) return;
    const ok = window.confirm(
      `Mark "${candidate.team.name}" as closed?\n\nThe team becomes Inactive and is hidden from search, lists and its page for everyone except admins. You can set it back to Active on the Teams page.`
    );
    if (!ok) return;
    try {
      await confirmMutation.mutateAsync({ authToken, candidateUid: candidate.uid });
      toast.success(`${candidate.team.name} marked as closed`);
    } catch {
      toast.error('Could not confirm the closure. Please try again.');
    }
  };

  const onReactivate = async (candidate: ClosureCandidate) => {
    if (!authToken) return;
    const ok = window.confirm(
      `Reactivate "${candidate.team.name}"?\n\nThe team becomes Active again and shows in search, lists and its page. It is not closed again on the same evidence.`
    );
    if (!ok) return;
    try {
      await reactivateMutation.mutateAsync({ authToken, candidateUid: candidate.uid });
      toast.success(`${candidate.team.name} is active again`);
    } catch {
      toast.error('Could not reactivate the team. Please try again.');
    }
  };

  const onDismiss = async () => {
    if (!authToken || !dismissing) return;
    try {
      await dismissMutation.mutateAsync({ authToken, candidateUid: dismissing.uid, note });
      toast.success(`${dismissing.team.name} kept active`);
      setDismissing(null);
      setNote('');
    } catch {
      toast.error('Could not dismiss the candidate. Please try again.');
    }
  };

  const items = data?.items ?? [];
  const busy = confirmMutation.isLoading || dismissMutation.isLoading || reactivateMutation.isLoading;
  const totals = stats ? (['AFFINITY', 'ACTIVITY_SCORECARD'] as const).map((key) => ({ key, counts: stats[key] })) : [];

  return (
    <ApprovalLayout>
      <div className={s.root}>
        <div className={s.header}>
          <div>
            <span className={s.title}>Teams — Closure Review</span>
            <p className={s.subtitle}>
              Teams that may have closed, from Affinity and the activity scorecard. Open items change nothing until you
              confirm. Auto items were closed by a rule and can be reactivated.
            </p>
            {totals.length > 0 && (
              <p className={s.stats}>
                {totals.map(({ key, counts }) => (
                  <span key={key}>
                    {key === 'AFFINITY' ? 'Affinity' : 'Scorecard'}: {counts.open} open · {counts.autoConfirmed} auto ·{' '}
                    {counts.adminConfirmed} confirmed · {counts.adminDismissed + counts.systemDismissed} dismissed ·{' '}
                    {counts.reactivated} reactivated
                  </span>
                ))}
              </p>
            )}
          </div>
          <div className={s.controls}>
            {tab !== 'SCORECARDS' && (
              <select
                className={s.select}
                value={source}
                onChange={(e) => {
                  setSource(e.target.value as ClosureCandidateSource | '');
                  setPage(1);
                }}
                aria-label="Source"
              >
                {SOURCE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            )}
            <div className={s.tabs}>
              {TABS.map((option) => (
                <button
                  key={option.value}
                  className={option.value === tab ? s.tabActive : s.tab}
                  onClick={() => {
                    setTab(option.value);
                    setPage(1);
                  }}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {tab !== 'SCORECARDS' && (
          <div className={s.filters}>
            <input
              className={s.input}
              placeholder="Search team name"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <select
              className={s.select}
              value={sort}
              onChange={(e) => {
                setSort(e.target.value as ClosureCandidateFilters['sort']);
                setPage(1);
              }}
              aria-label="Sort"
            >
              <option value="detectedAt">Newest first</option>
              <option value="score">Highest score first</option>
              <option value="priority">Priority</option>
            </select>
            <select
              className={s.select}
              value={priority}
              onChange={(e) => {
                setPriority(e.target.value);
                setPage(1);
              }}
              aria-label="Priority"
            >
              {PRIORITY_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            {data && !isPreviousData && (
              <span className={s.muted}>{data.total === 1 ? '1 team' : `${data.total} teams`}</span>
            )}
          </div>
        )}

        {tab === 'SCORECARDS' ? (
          <ScorecardsTab authToken={authToken} />
        ) : listLoading || isPreviousData ? (
          <div className={s.empty}>Loading…</div>
        ) : items.length === 0 ? (
          <div className={s.empty}>
            {q.trim()
              ? `No ${state.toLowerCase()} candidates match “${q.trim()}”.`
              : `No ${state.toLowerCase()} candidates.`}
          </div>
        ) : (
          <table className={s.table}>
            <thead>
              <tr>
                <th>Team</th>
                <th>Signals</th>
                <th>Evidence</th>
                <th>Detected</th>
                <th>{state === 'OPEN' ? 'Actions' : 'Review'}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((candidate) => (
                <tr key={candidate.uid}>
                  <td>
                    <div className={s.team}>
                      {candidate.team.logoUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={candidate.team.logoUrl} alt="" className={s.logo} />
                      ) : (
                        <div className={s.logoPlaceholder} />
                      )}
                      <div>
                        <a
                          href={`${WEB_UI_BASE_URL}/teams/${candidate.team.uid}`}
                          target="_blank"
                          rel="noreferrer"
                          className={s.teamName}
                        >
                          {candidate.team.name}
                        </a>
                        <div className={s.muted}>
                          P{candidate.team.priority} · {candidate.team.status === 'ACTIVE' ? 'Active' : 'Inactive'}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td>
                    <CandidateSignals candidate={candidate} />
                  </td>
                  <td>
                    <CandidateEvidence candidate={candidate} />
                  </td>
                  <td>{formatDate(candidate.detectedAt)}</td>
                  <td>
                    {state === 'OPEN' ? (
                      <div className={s.actions}>
                        <button className={s.danger} disabled={busy} onClick={() => onConfirm(candidate)}>
                          Confirm closure
                        </button>
                        <button className={s.secondary} disabled={busy} onClick={() => setDismissing(candidate)}>
                          Dismiss
                        </button>
                      </div>
                    ) : (
                      <div className={s.review}>
                        <div className={s.muted}>
                          {formatDate(candidate.reviewedAt)} ·{' '}
                          {candidate.reviewedByEmail === 'system' ? 'Automatic' : candidate.reviewedByEmail ?? '—'}
                        </div>
                        {candidate.reactivatedAt && (
                          <div className={s.muted}>
                            Reactivated {formatDate(candidate.reactivatedAt)} · {candidate.reactivatedByEmail ?? '—'}
                          </div>
                        )}
                        {candidate.reviewNote && <div className={s.note}>“{candidate.reviewNote}”</div>}
                        {state === 'CONFIRMED' && (
                          <div className={s.actions}>
                            <button className={s.secondary} disabled={busy} onClick={() => onReactivate(candidate)}>
                              Reactivate
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {tab !== 'SCORECARDS' && data && (
          <ListPagination
            key={`${tab}|${source}|${q}|${priority}|${sort}`}
            page={page}
            total={data.total}
            onPageChange={setPage}
          />
        )}
      </div>

      {dismissing && (
        <div className={s.backdrop} onClick={() => !busy && setDismissing(null)}>
          <div className={s.modal} onClick={(e) => e.stopPropagation()}>
            <h3 className={s.modalTitle}>Keep {dismissing.team.name} active?</h3>
            <p className={s.muted}>
              {dismissing.source === 'AFFINITY'
                ? 'The team is not flagged again unless its Affinity evidence changes.'
                : 'The team is not flagged again for 90 days unless new strong evidence appears.'}
            </p>
            <textarea
              className={s.textarea}
              placeholder="Note (optional), e.g. Rebranded, still operating"
              maxLength={500}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
            <div className={s.actions}>
              <button className={s.secondary} disabled={busy} onClick={() => setDismissing(null)}>
                Cancel
              </button>
              <button className={s.primary} disabled={busy} onClick={onDismiss}>
                Dismiss
              </button>
            </div>
          </div>
        </div>
      )}
    </ApprovalLayout>
  );
};

export default ClosureReviewPage;

export const getServerSideProps: GetServerSideProps = async (ctx) => {
  const cookies = parseCookies(ctx);
  if (!cookies['plnadmin']) {
    return { redirect: { destination: '/login', permanent: false } };
  }
  return { props: {} };
};
