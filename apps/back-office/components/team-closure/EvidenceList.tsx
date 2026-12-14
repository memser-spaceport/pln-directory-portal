import React from 'react';
import { ActivityEvidenceItem } from '../../hooks/teams/useTeamClosureCandidates';
import s from '../../pages/teams/closure-review.module.scss';

export const EVIDENCE_KIND_LABELS: Record<string, string> = {
  OFFICIAL_ANNOUNCEMENT: 'Official announcement',
  ACQUISITION_PRODUCT_DISCONTINUED: 'Acquired, product stopped',
  ACQUISITION_OPERATING: 'Acquired, still operating',
  NEWS_REPORT: 'News report',
  WEBSITE_DOWN: 'Website down',
  PARKED_DOMAIN: 'Parked domain',
  SOCIAL_DORMANT: 'Dormant social',
  LINKEDIN_INACTIVE: 'LinkedIn inactive',
  OTHER: 'Other',
};

/** AI evidence items, strong first, with their source links. */
export const EvidenceList: React.FC<{ items: ActivityEvidenceItem[] }> = ({ items }) => (
  <ul className={s.evidenceList}>
    {items.map((item, index) => (
      <li key={index}>
        <span className={item.strength === 'STRONG' ? s.strong : s.weak}>
          {item.strength === 'STRONG' ? 'Strong' : 'Weak'}
        </span>{' '}
        {EVIDENCE_KIND_LABELS[item.kind] ?? item.kind}
        {item.date && <span className={s.muted}> · {item.date}</span>}
        {item.url && (
          <>
            {' · '}
            <a href={item.url} target="_blank" rel="noreferrer noopener" className={s.link}>
              source
            </a>
          </>
        )}
        {item.quote && <div className={s.quote}>“{item.quote}”</div>}
      </li>
    ))}
  </ul>
);
