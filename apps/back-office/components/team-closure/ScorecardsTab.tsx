import React, { useEffect, useState } from 'react';
import { toast } from 'react-toastify';
import { WEB_UI_BASE_URL } from '../../utils/constants';
import {
  ScorecardFilters,
  TeamActivityScorecard,
  useRunTeamActivityScorecard,
  useTeamActivityScorecards,
} from '../../hooks/teams/useTeamActivityScorecards';
import { EvidenceList } from './EvidenceList';
import { LIST_PAGE_SIZE, ListPagination } from './ListPagination';
import s from '../../pages/teams/closure-review.module.scss';

/** Used until the list has loaded; the API sends the configured value. */
const DEFAULT_AUTO_CONFIRM_THRESHOLD = 95;

const ALIVE_LABELS: Record<string, string> = {
  news: 'Recent news',
  job: 'Job opening seen live',
  profileEdit: 'Profile edited by a member',
  eventGuest: 'Event guest',
  affinityContact: 'Recent Affinity contact',
};

const formatDateTime = (value: string | null) => (value ? new Date(value).toLocaleString() : '—');
const formatDate = (value: string | null) => (value ? new Date(value).toLocaleDateString() : '—');

const scoreClass = (score: number | null, autoConfirmThreshold: number) => {
  if (score === null) return s.scoreNone;
  if (score > autoConfirmThreshold) return s.scoreHigh;
  if (score >= 50) return s.scoreMid;
  return s.scoreLow;
};

const SignalCell: React.FC<{ row: TeamActivityScorecard }> = ({ row }) => {
  if (row.stage === 'ALIVE_SIGNAL' && row.aliveSignal) {
    return (
      <div>
        {ALIVE_LABELS[row.aliveSignal.kind] ?? row.aliveSignal.kind}
        <div className={s.muted}>{formatDate(row.aliveSignal.at)}</div>
      </div>
    );
  }
  if (!row.website) return <div className={s.muted}>No website</div>;
  return (
    <div>
      Website: {row.website.outcome}
      {row.website.httpStatus ? ` (${row.website.httpStatus})` : ''}
      {row.website.matchedPhrase && <div className={s.muted}>“{row.website.matchedPhrase}”</div>}
      {row.consecutiveWebsiteFailures > 0 && (
        <div className={s.muted}>{row.consecutiveWebsiteFailures} failed check(s) in a row</div>
      )}
    </div>
  );
};

/** Every checked active team with its "chance inactive" score (LAB-3567). */
export const ScorecardsTab: React.FC<{ authToken: string | null }> = ({ authToken }) => {
  const [search, setSearch] = useState('');
  const [filters, setFilters] = useState<ScorecardFilters>({
    q: '',
    minScore: null,
    sort: 'score',
    page: 1,
    pageSize: LIST_PAGE_SIZE,
  });
  const { data, isLoading, isError, isPreviousData } = useTeamActivityScorecards(authToken, filters);
  const runMutation = useRunTeamActivityScorecard();

  useEffect(() => {
    const timer = setTimeout(
      () => setFilters((current) => (current.q === search ? current : { ...current, q: search, page: 1 })),
      300
    );
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    if (isError) toast.error('Failed to load scorecards. Please try again.');
  }, [isError]);

  const onRecheck = async (row: TeamActivityScorecard) => {
    if (!authToken) return;
    try {
      await runMutation.mutateAsync({ authToken, teamUid: row.team.uid });
      toast.success(`${row.team.name} checked again`);
    } catch {
      toast.error('Could not check the team. Please try again.');
    }
  };

  const items = data?.items ?? [];
  const autoConfirmThreshold = data?.autoConfirmThreshold ?? DEFAULT_AUTO_CONFIRM_THRESHOLD;

  return (
    <div>
      <div className={s.filters}>
        <input
          className={s.input}
          placeholder="Search team name"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          className={s.select}
          value={filters.minScore ?? ''}
          onChange={(e) =>
            setFilters((current) => ({
              ...current,
              minScore: e.target.value === '' ? null : Number(e.target.value),
              page: 1,
            }))
          }
          aria-label="Minimum score"
        >
          <option value="">Any score</option>
          <option value="50">50% and up</option>
          <option value="80">80% and up</option>
          <option value={autoConfirmThreshold + 1}>Above {autoConfirmThreshold}%</option>
        </select>
        <select
          className={s.select}
          value={filters.sort}
          onChange={(e) =>
            setFilters((current) => ({ ...current, sort: e.target.value as ScorecardFilters['sort'], page: 1 }))
          }
          aria-label="Sort"
        >
          <option value="score">Highest score first</option>
          <option value="checkedAt">Recently checked first</option>
        </select>
        {data && <span className={s.muted}>{data.total} teams</span>}
      </div>

      {isLoading || isPreviousData ? (
        <div className={s.empty}>Loading…</div>
      ) : items.length === 0 ? (
        <div className={s.empty}>No scorecards yet.</div>
      ) : (
        <table className={s.table}>
          <thead>
            <tr>
              <th>Team</th>
              <th>Chance inactive</th>
              <th>Signal</th>
              <th>AI assessment</th>
              <th>Checked</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {items.map((row) => (
              <tr key={row.team.uid}>
                <td>
                  <div className={s.team}>
                    {row.team.logoUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={row.team.logoUrl} alt="" className={s.logo} />
                    ) : (
                      <div className={s.logoPlaceholder} />
                    )}
                    <a
                      href={`${WEB_UI_BASE_URL}/teams/${row.team.uid}`}
                      target="_blank"
                      rel="noreferrer"
                      className={s.teamName}
                    >
                      {row.team.name}
                    </a>
                  </div>
                </td>
                <td>
                  <span className={scoreClass(row.score, autoConfirmThreshold)}>
                    {row.score === null ? 'Not scored' : `${row.score}%`}
                  </span>
                </td>
                <td>
                  <SignalCell row={row} />
                </td>
                <td>
                  {row.aiSummary && <p className={s.summary}>{row.aiSummary}</p>}
                  {row.aiEvidence && row.aiEvidence.length > 0 && (
                    <EvidenceList
                      items={[...row.aiEvidence].sort(
                        (a, b) => (a.strength === 'STRONG' ? 0 : 1) - (b.strength === 'STRONG' ? 0 : 1)
                      )}
                    />
                  )}
                  {!row.aiSummary && !row.aiEvidence?.length && <span className={s.muted}>—</span>}
                </td>
                <td>
                  <div className={s.muted}>Checked {formatDateTime(row.checkedAt)}</div>
                  <div className={s.muted}>AI {formatDateTime(row.aiScoredAt)}</div>
                </td>
                <td>
                  <button className={s.secondary} disabled={runMutation.isLoading} onClick={() => onRecheck(row)}>
                    Check again
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {data && (
        <ListPagination
          key={`${filters.q}|${filters.minScore}|${filters.sort}`}
          page={filters.page}
          total={data.total}
          onPageChange={(page) => setFilters((current) => ({ ...current, page }))}
        />
      )}
    </div>
  );
};
