import { BadRequestException, RequestMethod } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { AddDealEmailRunResponseSchema } from 'libs/contracts/src/schema/add-deal-email';
import { ServiceAuthGuard } from '../guards/service-auth.guard';
import { AddDealEmailServiceController } from './add-deal-email-service.controller';

describe('POST v1/service/activation-emails/add-deal/run (LAB-3598)', () => {
  const runner = { run: jest.fn(async () => ({ mode: 'render' as const, teams: [] })) };
  const controller = new AddDealEmailServiceController(runner as never);
  beforeEach(() => runner.run.mockClear());

  it('is a POST on that path and needs service auth', () => {
    const handler = AddDealEmailServiceController.prototype.run;
    expect(Reflect.getMetadata(PATH_METADATA, AddDealEmailServiceController)).toBe('v1/service');
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe('activation-emails/add-deal/run');
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.POST);
    expect(Reflect.getMetadata(GUARDS_METADATA, AddDealEmailServiceController)).toEqual([ServiceAuthGuard]);
  });

  it.each([
    ['an empty team list', { teamUids: [] }],
    ['a blank uid', { teamUids: [' '] }],
    ['21 teams', { teamUids: Array.from({ length: 21 }, (_, i) => `t${i}`) }],
    ['a non-boolean renderOnly', { teamUids: ['acme'], renderOnly: 'yes' }],
    ['a misspelled team list', { teamUid: ['acme'] }],
    ['an unknown key next to valid ones', { teamUids: ['acme'], renderonly: true }],
    ['a non-object body', 'acme'],
    ['an empty body, as one the server did not parse', {}],
    ['no body', undefined],
    ['a null body', null],
    ['renderOnly alone', { renderOnly: true }],
    ['allTeams false', { allTeams: false }],
    ['allTeams as text', { allTeams: 'true' }],
    ['both teamUids and allTeams', { teamUids: ['acme'], allTeams: true }],
  ])('is 400 for %s', async (_label, body) => {
    await expect(controller.run(body)).rejects.toBeInstanceOf(BadRequestException);
    expect(runner.run).not.toHaveBeenCalled();
  });

  it('runs the given teams', async () => {
    const response = await controller.run({ teamUids: [' acme '], renderOnly: true });
    expect(runner.run).toHaveBeenCalledWith({ teamUids: ['acme'], renderOnly: true });
    expect(AddDealEmailRunResponseSchema.parse(response)).toEqual(response);
  });

  it('runs every team with a product only with allTeams: true', async () => {
    await controller.run({ allTeams: true });
    expect(runner.run).toHaveBeenCalledWith({ allTeams: true, renderOnly: false });
  });
});
