import {
  canViewMemberContactField,
  contactViewerFromPermissions,
  hideMemberContactsForViewer,
  resolveContactViewer,
  visibleContactSearchConditions,
} from './member-contact-visibility';

const CONTACTS = 'member.contacts.read';
const ADMIN = 'directory.admin.full';

const contacts = {
  email: 'hidden@example.com',
  githubHandler: 'gh-hidden',
  discordHandler: 'dc-hidden',
  telegramHandler: 'tg-hidden',
  telegramUid: '12345',
  twitterHandler: 'tw-hidden',
  linkedinHandler: 'li-hidden',
  blueskyHandler: 'bs-hidden',
  linkedinProfile: { linkedinHandler: 'li-hidden', profileData: { headline: 'x' } },
};

const allHidden = {
  showEmail: false,
  showGithubHandle: false,
  showDiscord: false,
  showTelegram: false,
  showLinkedin: false,
  showTwitter: false,
  showBluesky: false,
};

const member = (preferences: unknown) => ({ uid: 'target', name: 'Target', ...contacts, preferences });

const peer = contactViewerFromPermissions('viewer', [CONTACTS]);
const admin = contactViewerFromPermissions('admin', [CONTACTS, ADMIN]);
const noContacts = contactViewerFromPermissions('l1-viewer', ['member.search.read']);
const self = contactViewerFromPermissions('target', []);

describe('member contact visibility (LAB-3477)', () => {
  it('hides every field the member switched off from a viewer with contact access', () => {
    const out: any = hideMemberContactsForViewer(member(allHidden), peer);
    for (const field of [
      'email',
      'githubHandler',
      'discordHandler',
      'telegramHandler',
      'telegramUid',
      'twitterHandler',
      'linkedinHandler',
      'blueskyHandler',
      'linkedinProfile',
    ]) {
      expect(out[field]).toBeNull();
    }
    expect(out.name).toBe('Target');
  });

  it('keeps only the fields the member turned on, and treats no settings at all as shown', () => {
    const out: any = hideMemberContactsForViewer(
      member({ showTelegram: false, showGithubHandle: true, showLinkedin: true }),
      peer
    );
    expect(out.telegramHandler).toBeNull();
    expect(out.telegramUid).toBeNull();
    expect(out.githubHandler).toBe('gh-hidden');
    expect(out.linkedinProfile).toEqual(contacts.linkedinProfile);
    // A missing key hides the field, as on the member page (hidePreferences).
    expect(out.twitterHandler).toBeNull();
    expect(out.email).toBeNull();

    const noSettings: any = hideMemberContactsForViewer(member(null), peer);
    expect(noSettings.email).toBe('hidden@example.com');
    expect(noSettings.blueskyHandler).toBe('bs-hidden');
  });

  /* LAB-3477 retest: the forum banner (and other features) saved `preferences` with only their own key. The member
     page then hides every contact, so the agent must too. */
  it('hides every contact when the saved settings have no show* keys', () => {
    const out: any = hideMemberContactsForViewer(member({ showForumBanner: false }), peer);
    for (const field of [
      'email',
      'githubHandler',
      'discordHandler',
      'twitterHandler',
      'linkedinHandler',
      'blueskyHandler',
    ]) {
      expect(out[field]).toBeNull();
    }
    expect(out.telegramUid).toBeNull();
    expect(out.linkedinProfile).toBeNull();
    expect(canViewMemberContactField(member({}), 'discordHandler', peer)).toBe(false);
    expect(canViewMemberContactField(member({ showDiscord: null }), 'discordHandler', peer)).toBe(false);
  });

  it('shows no contacts to a viewer without member.contacts.read, even when the member shows them all', () => {
    const out: any = hideMemberContactsForViewer(member(null), noContacts);
    expect(out.email).toBeNull();
    expect(out.githubHandler).toBeNull();
    expect(out.telegramUid).toBeNull();
    expect(out.linkedinProfile).toBeNull();
  });

  it('shows everything to the member themselves and to a directory admin', () => {
    expect(hideMemberContactsForViewer(member(allHidden), self)).toEqual(member(allHidden));
    expect(hideMemberContactsForViewer(member(allHidden), admin)).toEqual(member(allHidden));
  });

  it('fails closed when the settings were not loaded with the row', () => {
    const row: Record<string, unknown> = member(null);
    delete row.preferences;
    expect(canViewMemberContactField(row, 'githubHandler', peer)).toBe(false);
  });

  it('does not let a guest see anything', async () => {
    const viewer = await resolveContactViewer({ getMemberAccess: jest.fn() } as any, undefined);
    expect(canViewMemberContactField(member(null), 'email', viewer)).toBe(false);
  });

  it('resolves the viewer from effective permissions and fails closed on a lookup error', async () => {
    const ok = await resolveContactViewer(
      { getMemberAccess: jest.fn().mockResolvedValue({ effectivePermissions: [CONTACTS] }) } as any,
      'viewer'
    );
    expect(ok).toEqual({ memberUid: 'viewer', canReadContacts: true, isDirectoryAdmin: false });

    const failed = await resolveContactViewer(
      { getMemberAccess: jest.fn().mockRejectedValue(new Error('db down')) } as any,
      'viewer'
    );
    expect(failed).toEqual({ memberUid: 'viewer', canReadContacts: false, isDirectoryAdmin: false });
  });

  describe('visibleContactSearchConditions', () => {
    it('adds no contact match for a guest', () => {
      expect(visibleContactSearchConditions('x', { canReadContacts: false, isDirectoryAdmin: false })).toEqual([]);
    });

    it('lets a viewer without contact access match only their own handles', () => {
      const conditions = visibleContactSearchConditions('x', noContacts);
      expect(conditions).toHaveLength(7);
      for (const condition of conditions) {
        expect((condition.AND as unknown[])[0]).toEqual({ uid: 'l1-viewer' });
      }
    });

    it('requires an explicit show setting for a peer, and none for an admin', () => {
      const peerConditions = visibleContactSearchConditions('x', peer);
      expect(peerConditions).toContainEqual({
        AND: [
          { email: { contains: 'x', mode: 'insensitive' } },
          { preferences: { path: ['showEmail'], equals: true } },
        ],
      });
      expect(peerConditions).not.toContainEqual({ email: { contains: 'x', mode: 'insensitive' } });

      expect(visibleContactSearchConditions('x', admin)).toContainEqual({
        email: { contains: 'x', mode: 'insensitive' },
      });
    });
  });
});
