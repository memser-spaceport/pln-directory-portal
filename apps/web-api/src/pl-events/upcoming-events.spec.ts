import { BadRequestException } from '@nestjs/common';
import {
  countableUpcomingEventUids,
  goingCountsByEvent,
  parseUpcomingEventsQuery,
  toUpcomingEvent,
  upcomingEventsFindArgs,
} from './upcoming-events-query';

describe('parseUpcomingEventsQuery (LAB-3071)', () => {
  it('reads nothing from an empty query', () => {
    expect(parseUpcomingEventsQuery({})).toEqual({});
    expect(parseUpcomingEventsQuery(undefined)).toEqual({});
  });

  it('reads days, limit and sort=soonest from query strings', () => {
    expect(parseUpcomingEventsQuery({ days: '30', limit: '3', sort: 'soonest' })).toEqual({
      days: 30,
      limit: 3,
      sort: 'soonest',
    });
  });

  it('reads ongoing=true (LAB-3403); empty is off', () => {
    expect(parseUpcomingEventsQuery({ ongoing: 'true' })).toEqual({ ongoing: true });
    expect(parseUpcomingEventsQuery({ ongoing: '' })).toEqual({});
  });

  it('refuses values it cannot honour', () => {
    for (const bad of [
      { ongoing: 'yes' },
      { ongoing: 'false' },
      { days: '0' },
      { days: '1.5' },
      { days: '400' },
      { limit: 'x' },
      { limit: '51' },
      { sort: 'asc' },
    ]) {
      expect(() => parseUpcomingEventsQuery(bad)).toThrow(BadRequestException);
    }
  });
});

describe('upcomingEventsFindArgs and toUpcomingEvent (LAB-3071)', () => {
  const NOW = new Date('2026-11-04T10:00:00.000Z');

  it('without options: every event not yet started, newest first, uncapped (the member page widget)', () => {
    expect(upcomingEventsFindArgs({}, NOW)).toEqual({
      where: { startDate: { gt: NOW }, status: 'APPROVED', isDeleted: false },
      orderBy: { startDate: 'desc' },
    });
  });

  it('days=30, limit=3, sort=soonest: within 30 days, soonest first, capped', () => {
    expect(upcomingEventsFindArgs({ days: 30, limit: 3, sort: 'soonest' }, NOW)).toEqual({
      where: {
        startDate: { gt: NOW, lte: new Date('2026-12-04T10:00:00.000Z') },
        status: 'APPROVED',
        isDeleted: false,
      },
      orderBy: { startDate: 'asc' },
      take: 3,
    });
  });

  it('ongoing: every event that has not ended, started or not (LAB-3403)', () => {
    expect(upcomingEventsFindArgs({ ongoing: true }, NOW)).toEqual({
      where: { endDate: { gt: NOW }, status: 'APPROVED', isDeleted: false },
      orderBy: { startDate: 'desc' },
    });
    expect(upcomingEventsFindArgs({ ongoing: true, days: 30 }, NOW).where).toEqual({
      endDate: { gt: NOW },
      startDate: { lte: new Date('2026-12-04T10:00:00.000Z') },
      status: 'APPROVED',
      isDeleted: false,
    });
  });

  it('maps a row to the shape the endpoint has always returned, plus the gathering uid (LAB-3213)', () => {
    expect(
      toUpcomingEvent({
        uid: 'e1',
        name: 'FIL Lisbon',
        externalId: 'JdkJYigZLBTL',
        locationUid: 'loc-lisbon',
        websiteURL: null,
        startDate: new Date('2026-11-07T09:00:00Z'),
        endDate: new Date('2026-11-08T18:00:00Z'),
        timezone: null,
        logo: { url: 'https://img/x.png' },
        location: { location: 'Lisbon', flag: 'PT', timezone: 'Europe/Lisbon' },
      })
    ).toEqual({
      uid: 'e1',
      name: 'FIL Lisbon',
      externalId: 'JdkJYigZLBTL',
      websiteUrl: null,
      logo: 'https://img/x.png',
      location: 'Lisbon',
      locationUid: 'loc-lisbon',
      flag: 'PT',
      startDate: '2026-11-07T09:00:00.000Z',
      endDate: '2026-11-08T18:00:00.000Z',
      timezone: 'Europe/Lisbon',
      goingCount: null,
    });
  });

  it('answers a null externalId for an event that did not come from pln-events', () => {
    const row = toUpcomingEvent({
      uid: 'e2',
      name: 'Manual event',
      externalId: null,
      websiteURL: null,
      startDate: new Date('2026-11-07T09:00:00Z'),
      endDate: new Date('2026-11-07T18:00:00Z'),
      timezone: null,
      logo: null,
      location: null,
    });
    expect(row.externalId).toBeNull();
    expect(row.locationUid).toBeNull();
  });

  describe('timezone', () => {
    const row = (timezone: string | null, gatheringZone: string | null) =>
      toUpcomingEvent({
        uid: 'e3',
        name: 'Zoned event',
        externalId: null,
        websiteURL: null,
        startDate: new Date('2026-11-07T09:00:00Z'),
        endDate: new Date('2026-11-07T18:00:00Z'),
        timezone,
        logo: null,
        location: { location: 'Lisbon', flag: 'PT', timezone: gatheringZone },
      });

    it("answers the event's own zone over its gathering's", () => {
      expect(row('America/New_York', 'Europe/Lisbon').timezone).toBe('America/New_York');
    });

    it("falls back to the gathering's zone", () => {
      expect(row(null, 'Europe/Lisbon').timezone).toBe('Europe/Lisbon');
    });

    it('answers null when neither has one', () => {
      expect(row(null, null).timezone).toBeNull();
    });
  });
});

describe('going count on upcoming events (LAB-3271)', () => {
  it('counts every event except invite-only ones', () => {
    expect(
      countableUpcomingEventUids([
        { uid: 'open', type: 'OPEN' },
        { uid: 'invite', type: 'INVITE_ONLY' },
        { uid: 'none', type: null },
      ])
    ).toEqual(['open', 'none']);
  });

  it('counts distinct members per event', () => {
    const counts = goingCountsByEvent([{ eventUid: 'e1' }, { eventUid: 'e1' }, { eventUid: 'e2' }, { eventUid: null }]);
    expect(counts.get('e1')).toBe(2);
    expect(counts.get('e2')).toBe(1);
    expect(counts.has('e3')).toBe(false);
  });

  it('puts the count on the row', () => {
    const row = toUpcomingEvent(
      {
        uid: 'e1',
        name: 'FIL Lisbon',
        externalId: null,
        websiteURL: null,
        startDate: new Date('2026-11-07T09:00:00Z'),
        endDate: new Date('2026-11-08T18:00:00Z'),
        timezone: null,
        logo: null,
        location: null,
      },
      12
    );
    expect(row.goingCount).toBe(12);
  });
});

describe('countableUpcomingEventUids and the invite-only rule (LAB-3281)', () => {
  it('leaves out an event with type INVITE_ONLY or accessOption INVITE', () => {
    expect(
      countableUpcomingEventUids([
        { uid: 'open', type: 'IN_PERSON', accessOption: 'OPEN' },
        { uid: 'by-type', type: 'INVITE_ONLY', accessOption: null },
        { uid: 'by-access', type: null, accessOption: 'INVITE' },
        { uid: 'old', type: null },
      ])
    ).toEqual(['open', 'old']);
  });
});
