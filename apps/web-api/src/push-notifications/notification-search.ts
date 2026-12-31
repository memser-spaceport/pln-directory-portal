import { PushNotificationCategory } from '@prisma/client';
import { stripHtmlToPlainText } from '../team-news/team-news-body-html.util';

/** The label that the web app shows on an update (`getCategoryLabel` there). Every other category is "System". */
const CATEGORY_LABELS: Partial<Record<PushNotificationCategory, string>> = {
  DEMO_DAY_LIKE: 'Demo Day',
  DEMO_DAY_CONNECT: 'Demo Day',
  DEMO_DAY_ANNOUNCEMENT: 'Demo Day',
  DEMO_DAY_INVEST: 'Demo Day',
  DEMO_DAY_REFERRAL: 'Demo Day',
  DEMO_DAY_FEEDBACK: 'Demo Day',
  EVENT: 'Events',
  IRL_GATHERING: 'Events',
  FORUM_POST: 'Forum',
  FORUM_REPLY: 'Forum',
  GUIDE_POST: 'Founder Guides',
  GUIDE_REPLY: 'Founder Guides',
  NEW_FEATURE: 'New Feature',
  GANTRY: 'Gantry',
  TEAM_NEWS: 'Network News',
  AI_APP: 'AI Apps',
  OFFICE_HOURS_REQUEST: 'Office hours',
};

type SearchedNotification = { title: string; description: string | null; category: PushNotificationCategory };

/** Whether the text is a part of what the member reads on the update: title, description and category label. */
export function notificationMatcher(search: string): (notification: SearchedNotification) => boolean {
  const text = search.replace(/\s+/g, ' ').trim().toLowerCase();
  return ({ title, description, category }) =>
    [stripHtmlToPlainText(title), stripHtmlToPlainText(description), CATEGORY_LABELS[category] ?? 'System']
      .join(' ')
      .toLowerCase()
      .includes(text);
}
