import {
  meetsF1Minimum,
  parseInactiveDays,
  parseTeamUidList,
  primaryRole,
  roleMixLabel,
  roleMixOf,
  titleCategory,
  viewerRole,
  windowStartDay,
} from './team-viewers.logic';
import {
  F1_MIN_VIEWERS,
  TEAM_VIEWERS_WINDOW_DAYS,
  TEAM_VIEWERS_WINDOW_PHRASE,
  windowPhrase,
} from './team-viewers.constants';

const role = (over: Partial<{ id: number; role: string | null; roleTags: string[]; mainTeam: boolean }> = {}) => ({
  id: 1,
  role: null,
  roleTags: [],
  mainTeam: false,
  ...over,
});

describe('team viewers logic (LAB-3504)', () => {
  describe('windowStartDay', () => {
    it('is 59 UTC days before today, so the window holds 60 UTC days', () => {
      expect(windowStartDay(new Date('2026-12-02T12:00:00Z'))).toBe('2026-10-04');
      expect(windowStartDay(new Date('2026-12-02T00:00:00Z'))).toBe('2026-10-04');
      expect(windowStartDay(new Date('2026-12-02T23:59:59Z'))).toBe('2026-10-04');
    });
  });

  describe('the F1 window and threshold', () => {
    it('reads the last 60 days and needs 4 viewers', () => {
      expect(TEAM_VIEWERS_WINDOW_DAYS).toBe(60);
      expect(F1_MIN_VIEWERS).toBe(4);
      expect(TEAM_VIEWERS_WINDOW_PHRASE).toBe('the last 2 weeks');
    });

    it.each([
      [14, 'the last 2 weeks'],
      [7, 'the last week'],
      [28, 'the last 4 weeks'],
      [30, 'the last 30 days'],
      [10, 'the last 10 days'],
      [1, 'the last day'],
    ])('words %i days as "%s"', (days, phrase) => {
      expect(windowPhrase(days)).toBe(phrase);
    });
  });

  describe('primaryRole', () => {
    it('is the main team role, else the oldest role', () => {
      expect(primaryRole([role({ id: 1 }), role({ id: 2, mainTeam: true })])?.id).toBe(2);
      expect(primaryRole([role({ id: 5 }), role({ id: 3 })])?.id).toBe(3);
      expect(primaryRole([])).toBeNull();
    });
  });

  describe('titleCategory (design D3)', () => {
    it.each([
      ['Product Designer', 'designer'],
      ['UX Researcher', 'designer'],
      ['Design Engineer', 'designer'],
      ['Protocol Engineer', 'engineer'],
      ['Engineering Manager', 'engineer'],
      ['CTO', 'engineer'],
      ['Research Scientist', 'engineer'],
      ['Software Developer', 'engineer'],
      ['Head of Product', 'product'],
      ['PM', 'product'],
      ['COO', 'operations'],
      ['Chief of Staff', 'operations'],
      ['Program Manager', 'operations'],
      ['Head of People', 'operations'],
      ['CEO', 'other'],
      ['Partner', 'other'],
      ['Marketing Lead', 'other'],
      ['', 'other'],
      [null, 'other'],
    ])('%s → %s', (title, expected) => {
      expect(titleCategory(title)).toBe(expected);
    });
  });

  describe('viewerRole', () => {
    it('makes an investor an investor, even when they are a founder', () => {
      expect(viewerRole({ isInvestor: true, roles: [role({ role: 'Founder' })] })).toBe('investor');
    });

    it('makes a founder by any role title or role tag, case-insensitive', () => {
      expect(viewerRole({ isInvestor: false, roles: [role({ role: 'Co-Founder & CEO' })] })).toBe('founder');
      expect(
        viewerRole({
          isInvestor: false,
          roles: [role({ id: 1, mainTeam: true, role: 'Engineer' }), role({ id: 2, role: 'cofounder' })],
        })
      ).toBe('founder');
      expect(viewerRole({ isInvestor: false, roles: [role({ role: 'CEO', roleTags: ['Founder'] })] })).toBe('founder');
    });

    it('otherwise reads the primary role title', () => {
      expect(
        viewerRole({
          isInvestor: false,
          roles: [role({ id: 1, role: 'Designer' }), role({ id: 2, role: 'Protocol Engineer', mainTeam: true })],
        })
      ).toBe('engineer');
      expect(viewerRole({ isInvestor: false, roles: [] })).toBe('other');
    });
  });

  describe('roleMixOf and roleMixLabel', () => {
    it('orders by count, then investor, founder, engineer, designer, product, operations, other', () => {
      const mix = roleMixOf(['other', 'engineer', 'founder', 'investor', 'engineer', 'product', 'operations']);
      expect(mix).toEqual([
        { role: 'engineer', count: 2 },
        { role: 'investor', count: 1 },
        { role: 'founder', count: 1 },
        { role: 'product', count: 1 },
        { role: 'operations', count: 1 },
        { role: 'other', count: 1 },
      ]);
      expect(roleMixLabel(mix)).toBe('2 engineers · 1 investor · 1 founder · 1 in product · 1 in operations · 1 other');
    });

    it('reads like the Figma example', () => {
      expect(roleMixLabel(roleMixOf(['engineer', 'founder', 'investor']))).toBe('1 investor · 1 founder · 1 engineer');
    });

    it('uses plurals and the product / operations / other forms', () => {
      expect(
        roleMixLabel([
          { role: 'investor', count: 2 },
          { role: 'designer', count: 3 },
          { role: 'product', count: 2 },
          { role: 'operations', count: 2 },
          { role: 'other', count: 4 },
        ])
      ).toBe('2 investors · 3 designers · 2 in product · 2 in operations · 4 other');
    });

    it('says "member(s)" for other only when asked (M1), and keeps "other" by default (F1)', () => {
      const one = [{ role: 'other' as const, count: 1 }];
      const many = [
        { role: 'founder' as const, count: 2 },
        { role: 'other' as const, count: 3 },
      ];
      expect(roleMixLabel(one)).toBe('1 other');
      expect(roleMixLabel(one, { otherAsMember: true })).toBe('1 member');
      expect(roleMixLabel(many, { otherAsMember: true })).toBe('2 founders · 3 members');
      expect(roleMixLabel(many, { otherAsMember: false })).toBe('2 founders · 3 other');
    });

    it("is '' with no viewers", () => {
      expect(roleMixLabel(roleMixOf([]))).toBe('');
    });
  });

  describe('env parsing', () => {
    it('reads the team allowlist', () => {
      expect(parseTeamUidList(' t1, ,t2 ,')).toEqual(['t1', 't2']);
      expect(parseTeamUidList('')).toBeNull();
      expect(parseTeamUidList(undefined)).toBeNull();
    });

    it('reads ACTIVATION_F1_INACTIVE_DAYS as a positive integer only', () => {
      expect(parseInactiveDays('30')).toBe(30);
      expect(parseInactiveDays(undefined)).toBeNull();
      expect(parseInactiveDays('')).toBeNull();
      expect(parseInactiveDays('0')).toBeNull();
      expect(parseInactiveDays('-5')).toBeNull();
      expect(parseInactiveDays('7.5')).toBeNull();
      expect(parseInactiveDays('abc')).toBeNull();
    });
  });
});

describe('F1 minimum with visitors outside the network (LAB-3556)', () => {
  it('needs 1 signed-in viewer, and counts visitors only up to 2 toward the 4', () => {
    expect(meetsF1Minimum(4, 0)).toBe(true);
    expect(meetsF1Minimum(3, 1)).toBe(true);
    expect(meetsF1Minimum(2, 2)).toBe(true);
    expect(meetsF1Minimum(2, 500)).toBe(true);
    expect(meetsF1Minimum(3, 0)).toBe(false);
    expect(meetsF1Minimum(2, 1)).toBe(false);
    expect(meetsF1Minimum(1, 2)).toBe(false);
    expect(meetsF1Minimum(1, 10000)).toBe(false);
    expect(meetsF1Minimum(0, 4)).toBe(false);
    expect(meetsF1Minimum(0, 10000)).toBe(false);
  });
});
