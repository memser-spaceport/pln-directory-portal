import { BadRequestException } from '@nestjs/common';
import { AiAppsConnectService } from './ai-apps-connect.service';

describe('AiAppsConnectService.approve user code', () => {
  const pending = { uid: 's-1', status: 'PENDING', userCode: 'ABCD-EFGH', expiresAt: new Date(Date.now() + 60_000) };

  function build() {
    const prisma = {
      aiAppConnectSession: { findUnique: jest.fn().mockResolvedValue(pending), update: jest.fn() },
      aiAppEvent: { create: jest.fn() },
    };
    const accessControl = { hasPermission: jest.fn().mockResolvedValue({ allowed: true }) };
    return { service: new AiAppsConnectService(prisma as any, accessControl as any), prisma };
  }

  it('refuses a wrong code and leaves the session pending', async () => {
    const { service, prisma } = build();
    await expect(service.approve('s-1', 'm-1', 'WRONG-CODE')).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.aiAppConnectSession.update).not.toHaveBeenCalled();
  });

  it('approves with the code typed in any case and without the hyphen', async () => {
    const { service, prisma } = build();
    await expect(service.approve('s-1', 'm-1', 'abcdefgh')).resolves.toEqual({ status: 'approved' });
    expect(prisma.aiAppConnectSession.update).toHaveBeenCalledTimes(1);
  });
});
