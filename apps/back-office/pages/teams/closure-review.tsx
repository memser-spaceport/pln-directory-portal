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
  ClosureCandidate,
  ClosureCandidateState,
  ClosureSignal,
  useConfirmTeamClosure,
  useDismissTeamClosure,
  useTeamClosureCandidates,
} from '../../hooks/teams/useTeamClosureCandidates';
import s from './closure-review.module.scss';

const STATE_TABS: { value: ClosureCandidateState; label: string }[] = [
  { value: 'OPEN', label: 'Open' },
  { value: 'CONFIRMED', label: 'Confirmed' },
  { value: 'DISMISSED', label: 'Dismissed' },
];

// Affinity dates are stored as UTC midnight; format in UTC so they don't shift a day back in the Americas.
const formatDate = (value: string | null) =>
  value ? new Date(value).toLocaleDateString(undefined, { timeZone: 'UTC' }) : '—';

const signalLabel = (signal: ClosureSignal) =>
  signal.type === 'exit'
    ? `Exit ${formatDate(signal.exitDate)}`
    : `${signal.field === 'dealStatus' ? 'Deal status' : 'Tag'}: “${signal.keyword}”`;

const ClosureReviewPage: React.FC = () => {
  const router = useRouter();
  const { isDirectoryAdmin, isLoading, user } = useAuth();
  const [authToken] = useCookie('plnadmin');
  const [state, setState] = useState<ClosureCandidateState>('OPEN');
  const [dismissing, setDismissing] = useState<ClosureCandidate | null>(null);
  const [note, setNote] = useState('');

  const { data, isLoading: listLoading, isError } = useTeamClosureCandidates(authToken, state);
  const confirmMutation = useConfirmTeamClosure();
  const dismissMutation = useDismissTeamClosure();

  useEffect(() => {
    if (!isLoading && user && !isDirectoryAdmin) router.replace('/access-denied');
  }, [isLoading, user, isDirectoryAdmin, router]);

  useEffect(() => {
    if (isError) toast.error('Failed to load closure candidates. Please try again.');
  }, [isError]);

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
  const busy = confirmMutation.isLoading || dismissMutation.isLoading;

  return (
    <ApprovalLayout>
      <div className={s.root}>
        <div className={s.header}>
          <div>
            <span className={s.title}>Teams — Closure Review</span>
            <p className={s.subtitle}>
              Teams whose Affinity record suggests they may have closed. Nothing changes until you confirm.
            </p>
          </div>
          <div className={s.tabs}>
            {STATE_TABS.map((tab) => (
              <button
                key={tab.value}
                className={tab.value === state ? s.tabActive : s.tab}
                onClick={() => setState(tab.value)}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {listLoading ? (
          <div className={s.empty}>Loading…</div>
        ) : items.length === 0 ? (
          <div className={s.empty}>No {state.toLowerCase()} candidates.</div>
        ) : (
          <table className={s.table}>
            <thead>
              <tr>
                <th>Team</th>
                <th>Signals</th>
                <th>Affinity evidence</th>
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
                        <div className={s.muted}>{candidate.team.status === 'ACTIVE' ? 'Active' : 'Inactive'}</div>
                      </div>
                    </div>
                  </td>
                  <td>
                    <div className={s.chips}>
                      {candidate.signals.map((signal, index) => (
                        <span key={index} className={s.chip}>
                          {signalLabel(signal)}
                        </span>
                      ))}
                    </div>
                  </td>
                  <td>
                    <dl className={s.evidence}>
                      <dt>Company</dt>
                      <dd>{candidate.evidence.affinityCompanyName}</dd>
                      <dt>Deal status</dt>
                      <dd>{candidate.evidence.dealStatus ?? '—'}</dd>
                      <dt>Tags</dt>
                      <dd>{candidate.evidence.tags.length ? candidate.evidence.tags.join(', ') : '—'}</dd>
                      <dt>Exit date</dt>
                      <dd>{formatDate(candidate.evidence.exitDate)}</dd>
                      <dt>Last contact</dt>
                      <dd>{formatDate(candidate.evidence.lastContactAt)}</dd>
                      <dt>Pulled</dt>
                      <dd>{formatDate(candidate.evidence.pulledAt)}</dd>
                    </dl>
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
                      <div className={s.muted}>
                        {formatDate(candidate.reviewedAt)} · {candidate.reviewedByEmail ?? '—'}
                        {candidate.reviewNote && <div className={s.note}>“{candidate.reviewNote}”</div>}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {dismissing && (
        <div className={s.backdrop} onClick={() => !busy && setDismissing(null)}>
          <div className={s.modal} onClick={(e) => e.stopPropagation()}>
            <h3 className={s.modalTitle}>Keep {dismissing.team.name} active?</h3>
            <p className={s.muted}>The team is not flagged again unless its Affinity evidence changes.</p>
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
