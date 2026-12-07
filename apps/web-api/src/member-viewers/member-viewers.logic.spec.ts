import { MEMBER_VIEWERS_WINDOW_DAYS, M1_MIN_VIEWERS } from './member-viewers.constants';
import { isBlankProfileText, meetsM1Minimum, memberMissingFields, memberWindowStartDay } from './member-viewers.logic';

describe('M1 logic (LAB-3547)', () => {
  it('reads 30 UTC days, today included, and mails from 3 viewers', () => {
    expect(MEMBER_VIEWERS_WINDOW_DAYS).toBe(30);
    expect(M1_MIN_VIEWERS).toBe(3);
    expect(memberWindowStartDay(new Date('2026-12-30T23:59:00Z'))).toBe('2026-12-01');
    expect(memberWindowStartDay(new Date('2026-12-30T00:00:00Z'))).toBe('2026-12-01');
  });

  it('treats null, blank and tag-only HTML as empty text', () => {
    expect(isBlankProfileText(null)).toBe(true);
    expect(isBlankProfileText('   ')).toBe(true);
    expect(isBlankProfileText('<p><br></p>')).toBe(true);
    expect(isBlankProfileText('<p>&nbsp;</p>')).toBe(true);
    expect(isBlankProfileText('<p>Builds things</p>')).toBe(false);
    expect(isBlankProfileText('https://calendly.com/alex')).toBe(false);
  });

  it('lists only the empty fields, in the order Bio, Skills, Office hours', () => {
    expect(memberMissingFields({ bio: null, officeHours: ' ', skillCount: 0 })).toEqual([
      'bio',
      'skills',
      'officeHours',
    ]);
    expect(memberMissingFields({ bio: '<p>Hi</p>', officeHours: null, skillCount: 0 })).toEqual([
      'skills',
      'officeHours',
    ]);
    expect(memberMissingFields({ bio: '', officeHours: 'https://cal.com/a', skillCount: 2 })).toEqual(['bio']);
    expect(memberMissingFields({ bio: 'Hi', officeHours: 'https://cal.com/a', skillCount: 1 })).toEqual([]);
  });
});

describe('M1 minimum with visitors outside the network (LAB-3555)', () => {
  it('needs 1 signed-in viewer, and counts visitors only up to 2 toward the 3', () => {
    expect(meetsM1Minimum(3, 0)).toBe(true);
    expect(meetsM1Minimum(2, 1)).toBe(true);
    expect(meetsM1Minimum(1, 2)).toBe(true);
    expect(meetsM1Minimum(1, 500)).toBe(true);
    expect(meetsM1Minimum(1, 1)).toBe(false);
    expect(meetsM1Minimum(2, 0)).toBe(false);
    expect(meetsM1Minimum(0, 3)).toBe(false);
    expect(meetsM1Minimum(0, 10000)).toBe(false);
  });
});
