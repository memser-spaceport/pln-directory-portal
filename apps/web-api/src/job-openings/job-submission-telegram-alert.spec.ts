import { Logger } from '@nestjs/common';
import {
  JOB_SUBMISSION_ALERT_FAILED,
  JobSubmissionTelegramAlert,
  inReviewLink,
  jobSubmissionAlertText,
} from './job-submission-telegram-alert';

describe('JobSubmissionTelegramAlert (LAB-3603 R10)', () => {
  const saved = { web: process.env.WEB_UI_BASE_URL, app: process.env.APPLICATION_BASE_URL };

  beforeEach(() => {
    process.env.WEB_UI_BASE_URL = 'https://directory.example/';
    delete process.env.APPLICATION_BASE_URL;
  });

  afterAll(() => {
    process.env.WEB_UI_BASE_URL = saved.web;
    process.env.APPLICATION_BASE_URL = saved.app;
  });

  it('links to the team In review view', () => {
    expect(inReviewLink('team 1')).toBe('https://directory.example/teams/team%201?jobs=in-review');
  });

  it('escapes the title and team name and holds only the title, team and link', () => {
    expect(jobSubmissionAlertText({ teamUid: 'team-1', teamName: 'A & B', title: '<Lead>' })).toBe(
      'New job in review: <b>&lt;Lead&gt;</b> · A &amp; B\nReview: https://directory.example/teams/team-1?jobs=in-review'
    );
  });

  it('sends one message through the Asks transport', async () => {
    const send = jest.fn().mockResolvedValue('42');
    await new JobSubmissionTelegramAlert({ send } as never).notifyNewSubmission({
      teamUid: 'team-1',
      teamName: 'Acme',
      title: 'Engineer',
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toContain('/teams/team-1?jobs=in-review');
  });

  it('does not throw when the send fails or the base URL is missing, and logs only a fixed message', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const send = jest.fn().mockRejectedValue(new Error('secret-detail 123:ABC'));
    const alert = new JobSubmissionTelegramAlert({ send } as never);
    await expect(alert.notifyNewSubmission({ teamUid: 't', teamName: 'T', title: 'R' })).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(JOB_SUBMISSION_ALERT_FAILED);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret-detail');

    delete process.env.WEB_UI_BASE_URL;
    const unused = jest.fn();
    await expect(
      new JobSubmissionTelegramAlert({ send: unused } as never).notifyNewSubmission({
        teamUid: 't',
        teamName: 'T',
        title: 'R',
      })
    ).resolves.toBeUndefined();
    expect(unused).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});
