import { initContract } from '@ts-rest/core';
import { z } from 'zod';
import {
  PLEventCalendarCreateBodySchema,
  PLEventCalendarFollowBodySchema,
  PLEventCalendarPatchBodySchema,
  ResponseDeletePLEventCalendarSchema,
  ResponseMyPLEventCalendarsSchema,
  ResponsePLEventCalendarFollowSchema,
  ResponsePLEventCalendarNotificationsSchema,
  ResponsePLEventCalendarSchema,
  ResponsePLEventFacetsSchema,
} from '../schema/pl-event-calendar';
import { getAPIVersionAsPath } from '../utils/versioned-path';

const contract = initContract();

/**
 * Event calendars and calendar follows (LAB-3664). Writes need a signed-in member (401 without one). `GET
 * /irl/calendars/:uid` takes an optional session: PRIVATE is its owner's only, MEMBERS needs a signed-in member,
 * LINK opens for anyone. A calendar the caller may not see answers 404, or 401 for MEMBERS signed out, without its
 * name. POST and PATCH need `Content-Type: application/json`. Problems in a body or query answer 400 with every
 * problem in `message`, as one line of text. `GET /irl/events/facets` (LAB-3712) needs a user token and takes no query.
 * `GET /irl/calendar-notifications` (LAB-3751) is public: the pages read it signed out too.
 */
export const apiEventCalendars = contract.router({
  getPLEventFacets: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/irl/events/facets`,
    responses: {
      200: ResponsePLEventFacetsSchema,
    },
    summary: 'Every city and host name on visible events, past ones included, with the number of events (signed in)',
  },
  getPLEventCalendarNotifications: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/irl/calendar-notifications`,
    responses: {
      200: ResponsePLEventCalendarNotificationsSchema,
    },
    summary: 'Which calendar notifications are on: in-app, and email (never without in-app). Public',
  },
  getMyPLEventCalendars: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/irl/calendars/mine`,
    responses: {
      200: ResponseMyPLEventCalendarsSchema,
    },
    summary: "The signed-in member's calendars and the focus areas, cities and shared calendars they follow",
  },
  createPLEventCalendar: {
    method: 'POST',
    path: `${getAPIVersionAsPath('1')}/irl/calendars`,
    body: PLEventCalendarCreateBodySchema,
    responses: {
      201: ResponsePLEventCalendarSchema,
    },
    summary: 'Create a calendar (at most 50 per member)',
  },
  getPLEventCalendar: {
    method: 'GET',
    path: `${getAPIVersionAsPath('1')}/irl/calendars/:uid`,
    pathParams: z.object({ uid: z.string() }),
    responses: {
      200: ResponsePLEventCalendarSchema,
    },
    summary: 'One calendar, by its visibility: owner only, signed-in members, or anyone with the link',
  },
  updatePLEventCalendar: {
    method: 'PATCH',
    path: `${getAPIVersionAsPath('1')}/irl/calendars/:uid`,
    pathParams: z.object({ uid: z.string() }),
    body: PLEventCalendarPatchBodySchema,
    responses: {
      200: ResponsePLEventCalendarSchema,
    },
    summary: 'Edit your calendar: name, description, filters, visibility (404 for anyone but its owner)',
  },
  deletePLEventCalendar: {
    method: 'DELETE',
    path: `${getAPIVersionAsPath('1')}/irl/calendars/:uid`,
    pathParams: z.object({ uid: z.string() }),
    body: contract.body<unknown>(),
    responses: {
      200: ResponseDeletePLEventCalendarSchema,
    },
    summary: 'Delete your calendar and every follow of it (404 for anyone but its owner)',
  },
  followPLEventCalendarTarget: {
    method: 'POST',
    path: `${getAPIVersionAsPath('1')}/irl/calendar-follows`,
    body: PLEventCalendarFollowBodySchema,
    responses: {
      201: ResponsePLEventCalendarFollowSchema,
    },
    summary:
      "Follow a focus area, a city (at most 100), another member's shared calendar, or your own. Twice changes nothing",
  },
  unfollowPLEventCalendarTarget: {
    method: 'DELETE',
    path: `${getAPIVersionAsPath('1')}/irl/calendar-follows`,
    query: PLEventCalendarFollowBodySchema,
    body: contract.body<unknown>(),
    responses: {
      200: ResponsePLEventCalendarFollowSchema,
    },
    summary:
      'Unfollow (`?type=CITY&value=Lisbon`), your own calendar too. Unfollowing what you do not follow changes nothing',
  },
});
