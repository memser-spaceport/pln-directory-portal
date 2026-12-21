import { ForbiddenException } from '@nestjs/common';

jest.mock('../push-notifications/push-notifications.service', () => ({
  PushNotificationsService: jest.fn().mockImplementation(() => ({ create: jest.fn() })),
}));
jest.mock('ai', () => ({ generateText: jest.fn() }));

import { CreateTeamNewsDiscussionRequestSchema } from '../../../../libs/contracts/src/schema/team-news';
import { TeamNewsService } from './team-news.service';

describe('TeamNewsService.createForumLink authorization', () => {
  const body = { forumTopicId: 42, forumTopicSlug: '42/x', forumTopicUrl: '/forum/topics/1/42' };
  const build = (existingAny: { id: number } | null = null) => {
    const prisma = {
      teamNewsItem: { findUnique: jest.fn().mockResolvedValue({ uid: 'news-1', teamUid: 'team-1' }) },
      teamNewsForumLink: {
        findUnique: jest.fn().mockResolvedValue(null),
        findFirst: jest.fn().mockResolvedValue(existingAny),
        upsert: jest.fn().mockResolvedValue({ uid: 'link-1', ...body, newsItemUid: 'news-1', createdAt: new Date() }),
      },
    };
    const service = new TeamNewsService(prisma as any, {} as any, {} as any, {} as any);
    return { prisma, service };
  };

  it('allows any forum.write member to create the initial discussion link on a news item', async () => {
    const { prisma, service } = build(null);
    await service.createForumLink('news-1', body, 'm1', {
      isDirectoryAdmin: false,
      teamMemberRoles: [{ teamUid: 'other' }],
    });
    expect(prisma.teamNewsForumLink.upsert).toHaveBeenCalled();
  });

  it('rejects a non-member attaching an additional forum link when one already exists', async () => {
    const { prisma, service } = build({ id: 99 });
    await expect(
      service.createForumLink('news-1', body, 'm1', {
        isDirectoryAdmin: false,
        teamMemberRoles: [{ teamUid: 'other' }],
      })
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.teamNewsForumLink.upsert).not.toHaveBeenCalled();
  });

  it('allows a member of the news item team to attach an additional link', async () => {
    const { prisma, service } = build({ id: 99 });
    await service.createForumLink('news-1', body, 'm1', {
      isDirectoryAdmin: false,
      teamMemberRoles: [{ teamUid: 'team-1' }],
    });
    expect(prisma.teamNewsForumLink.upsert).toHaveBeenCalled();
  });

  it('rejects non-forum URLs in CreateTeamNewsDiscussionRequestSchema', () => {
    expect(CreateTeamNewsDiscussionRequestSchema.safeParse(body).success).toBe(true);
    expect(
      CreateTeamNewsDiscussionRequestSchema.safeParse({ ...body, forumTopicUrl: 'https://evil.example/x' }).success
    ).toBe(false);
    expect(
      CreateTeamNewsDiscussionRequestSchema.safeParse({ ...body, forumTopicUrl: 'javascript:alert(1)' }).success
    ).toBe(false);
  });
});
