import React, { useEffect } from 'react';
import { GetServerSideProps } from 'next';
import { parseCookies } from 'nookies';
import { toast } from 'react-toastify';
import { useRouter } from 'next/router';
import { useCookie } from 'react-use';

import { ApprovalLayout } from '../../layout/approval-layout';
import { useAuth } from '../../context/auth-context';
import { WEB_UI_BASE_URL } from '../../utils/constants';
import { useUnreadableJobBoards } from '../../hooks/teams/useUnreadableJobBoards';
import s from './unreadable-boards.module.scss';

const formatDate = (value: string | null) => (value ? new Date(value).toLocaleDateString() : '—');

const UnreadableBoardsPage: React.FC = () => {
  const router = useRouter();
  const { isDirectoryAdmin, isLoading, user } = useAuth();
  const [authToken] = useCookie('plnadmin');
  const { data, isLoading: listLoading, isError } = useUnreadableJobBoards(authToken);

  useEffect(() => {
    if (!isLoading && user && !isDirectoryAdmin) router.replace('/access-denied');
  }, [isLoading, user, isDirectoryAdmin, router]);

  useEffect(() => {
    if (isError) toast.error('Failed to load job boards. Please try again.');
  }, [isError]);

  if (!isLoading && user && !isDirectoryAdmin) return null;

  const items = data?.items ?? [];
  const days = data?.days ?? 28;

  return (
    <ApprovalLayout>
      <div className={s.root}>
        <div className={s.header}>
          <div>
            <span className={s.title}>Teams — Unreadable Job Boards</span>
            <p className={s.subtitle}>
              Portfolio teams whose job board we haven&apos;t read successfully for {days} days. We retry and search for
              a new board automatically; roles not seen for {days} days are removed from the Job Board. Fix the board
              link on the team to bring them back.
            </p>
          </div>
        </div>

        {listLoading ? (
          <div className={s.empty}>Loading…</div>
        ) : items.length === 0 ? (
          <div className={s.empty}>Every portfolio team&apos;s job board was read in the last {days} days.</div>
        ) : (
          <table className={s.table}>
            <thead>
              <tr>
                <th>Team</th>
                <th>Last board link</th>
                <th>Last successful read</th>
                <th>Last attempt</th>
                <th>Open roles</th>
                <th>Closed since</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.team.uid}>
                  <td>
                    <div className={s.team}>
                      {item.team.logoUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={item.team.logoUrl} alt="" className={s.logo} />
                      ) : (
                        <div className={s.logoPlaceholder} />
                      )}
                      <a
                        href={`${WEB_UI_BASE_URL}/teams/${item.team.uid}`}
                        target="_blank"
                        rel="noreferrer"
                        className={s.teamName}
                      >
                        {item.team.name}
                      </a>
                    </div>
                  </td>
                  <td>
                    {item.careersPageUrl ? (
                      <a href={item.careersPageUrl} target="_blank" rel="noreferrer">
                        {item.careersPageUrl}
                      </a>
                    ) : (
                      <span className={s.muted}>None found</span>
                    )}
                  </td>
                  <td>{formatDate(item.lastSuccessfulRefreshAt)}</td>
                  <td>
                    {formatDate(item.lastEnrichmentDate)}
                    {item.discrepancyDetails && <div className={s.muted}>{item.discrepancyDetails}</div>}
                  </td>
                  <td>{item.openRoles}</td>
                  <td>{item.closedSinceLastRead}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </ApprovalLayout>
  );
};

export default UnreadableBoardsPage;

export const getServerSideProps: GetServerSideProps = async (ctx) => {
  const cookies = parseCookies(ctx);
  if (!cookies['plnadmin']) {
    return { redirect: { destination: '/login', permanent: false } };
  }
  return { props: {} };
};
