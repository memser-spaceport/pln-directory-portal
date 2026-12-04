import { PushNotificationCategory } from '@prisma/client';
import type { CreatePushNotificationDto } from '../push-notifications/push-notifications.service';

import type { TeamEventAttendanceTeam } from './team-event-attendance.types';

interface Input {
  recipientUid: string;
  requesterName: string;
  team: TeamEventAttendanceTeam;
  event: { uid: string; name: string };
}

/** The in-app notice to a member whom a team lead or an admin marked as going (LAB-3488). */
export function teamEventAttendanceNotification(input: Input): CreatePushNotificationDto {
  const { recipientUid, requesterName, team, event } = input;
  return {
    category: PushNotificationCategory.EVENT,
    recipientUid,
    isPublic: false,
    title: `${requesterName} added you to ${event.name}`,
    description: `Going with ${team.name}.`,
    // The events page opens the event drawer from `?event=<uid>`.
    link: `/events?event=${event.uid}`,
    linkText: 'View event',
    metadata: { eventUid: event.uid, teamUid: team.uid },
  };
}
