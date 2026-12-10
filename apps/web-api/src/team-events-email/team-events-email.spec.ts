import { f3Email, f3Links, type F3EmailArgs } from './team-events-email';
import type { F3Match } from './team-events-email.logic';

const UTM = 'utm_source=activation_email&utm_medium=email&utm_campaign=f3';

const match = (uid: string, name: string, place: string | null, start: string, end: string): F3Match => ({
  event: {
    uid,
    name,
    startDate: new Date(start),
    endDate: new Date(end),
    timezone: 'UTC',
    format: 'IN_PERSON',
    tags: [],
    venueAddress: null,
    location: null,
    pLEventLocationAssociation: null,
  },
  matchedBy: 'city',
  place,
});

const FIL = match('fil', 'FIL Dev Summit', 'Lisbon', '2026-12-09T09:00:00Z', '2026-12-11T18:00:00Z');
const FTC = match('ftc', 'Funding the Commons', 'Berlin', '2026-12-22T09:00:00Z', '2026-12-23T18:00:00Z');
const ETH = match('eth', 'ETHDenver', 'Denver', '2026-12-27T09:00:00Z', '2027-01-02T18:00:00Z');
const FOURTH = match('fourth', 'Fourth event', 'Lisbon', '2026-12-30T09:00:00Z', '2026-12-30T18:00:00Z');

const args = (over: Partial<F3EmailArgs> = {}): F3EmailArgs => ({
  team: { uid: 'acme', name: 'Acme' },
  leadName: 'Maria Lopez',
  matches: [FIL, FTC, ETH, FOURTH],
  ...over,
});

describe('f3Email (LAB-3599)', () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.WEB_UI_BASE_URL = 'https://ui.example.com';
    process.env.EVENTS_LOCAL_SUBMIT_ENABLED = 'True';
  });
  afterEach(() => {
    process.env = { ...env };
  });

  it('has the Figma copy, in order, in the text version', () => {
    const email = f3Email(args());
    expect(email.subject).toBe('Is Acme going to FIL Dev Summit?');
    expect(email.preheader).toBe('FIL Dev Summit is in Lisbon on Dec 9–11. Is Acme going?');
    expect(email.text.split('\n')).toEqual([
      'Hi Maria,',
      '',
      'FIL Dev Summit is in Lisbon on Dec 9–11. If Acme is going, add it to your team profile so members at the event know to look for you. More events coming up in your network:',
      '',
      'FIL Dev Summit',
      'Lisbon · Dec 9–11',
      `Mark as going: https://ui.example.com/events/all?event=fil&${UTM}`,
      '',
      'Funding the Commons',
      'Berlin · Dec 22–23',
      `Mark as going: https://ui.example.com/events/all?event=ftc&${UTM}`,
      '',
      'ETHDenver',
      'Denver · Dec 27–Jan 2',
      `Mark as going: https://ui.example.com/events/all?event=eth&${UTM}`,
      '',
      `See all upcoming events: https://ui.example.com/events/all?${UTM}`,
      `Add an event that isn’t listed: https://ui.example.com/events/submit?team=acme&${UTM}`,
    ]);
  });

  it('has the same content in the HTML: three cards, each with its date tile and "Mark as going"', () => {
    const { html } = f3Email(args());
    expect(html).toContain('FIL Dev Summit</strong> is in Lisbon on Dec 9–11.');
    expect(html.match(/Mark as going/g)).toHaveLength(3);
    expect(html).not.toContain('Fourth event');
    expect(html).toMatch(/>DEC<\/p>\s*<p[^>]*>9<\/p>/);
    expect(html).toContain('Berlin · Dec 22–23');
    const escapedUtm = UTM.replace(/&/g, '&amp;');
    expect(html).toContain(`href="https://ui.example.com/events/all?event=ftc&amp;${escapedUtm}"`);
    expect(html).toContain(`href="https://ui.example.com/events/all?${escapedUtm}"`);
    expect(html).toContain(`href="https://ui.example.com/events/submit?team=acme&amp;${escapedUtm}"`);
  });

  it('shows no member count', () => {
    const { html, text } = f3Email(args());
    expect(`${html.replace(/<[^>]*>/g, ' ')} ${text}`).not.toMatch(/\d+\s+(members?|people|attend|going)/i);
  });

  it('does not announce more events when there is one', () => {
    const email = f3Email(args({ matches: [FIL] }));
    expect(email.text).toContain('know to look for you.\n');
    expect(email.text + email.html).not.toContain('More events');
    expect(email.html.match(/Mark as going/g)).toHaveLength(1);
  });

  it('leaves the place out when there is none', () => {
    const email = f3Email(args({ matches: [{ ...FIL, place: null }] }));
    expect(email.preheader).toBe('FIL Dev Summit is on Dec 9–11. Is Acme going?');
    expect(email.text).toContain('FIL Dev Summit\nDec 9–11\n');
  });

  it('escapes names and greets a lead with no name', () => {
    const named = { ...FIL, event: { ...FIL.event, name: 'A <b>& B</b>' } };
    const email = f3Email(args({ matches: [named], leadName: ' ', team: { uid: 'x', name: 'Q&A <Labs>' } }));
    expect(email.html).not.toContain('<b>');
    expect(email.html).toContain('Q&amp;A &lt;Labs&gt;');
    expect(email.text).toContain('Hi there,');
    expect(email.subject).toBe('Is Q&A <Labs> going to A <b>& B</b>?');
  });

  it('sends "Add an event" to All Events while the submit page is off', () => {
    process.env.EVENTS_LOCAL_SUBMIT_ENABLED = 'false';
    expect(f3Links('acme').submit).toBe(`https://ui.example.com/events/all?${UTM}`);
  });
});
