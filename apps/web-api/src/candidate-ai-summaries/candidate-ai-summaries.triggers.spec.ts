jest.mock('./candidate-ai-summaries.service', () => ({
  CandidateAiSummariesService: jest.fn(),
  errorName: () => 'Error',
}));

import { EventEmitter2 } from '@nestjs/event-emitter';
import { CANDIDATE_SUMMARY_SOURCE_CHANGED } from './candidate-ai-summaries.events';
import { CandidateAiSummariesTriggers } from './candidate-ai-summaries.triggers';

describe('CandidateAiSummariesTriggers', () => {
  const saved = process.env.CANDIDATE_AI_SUMMARIES_ENABLED;
  const refresh = jest.fn();
  const sweep = jest.fn();
  let triggers: CandidateAiSummariesTriggers;

  beforeEach(() => {
    jest.useFakeTimers();
    refresh.mockReset().mockResolvedValue('generated');
    sweep.mockReset().mockResolvedValue({ due: 0, outcomes: {} });
    process.env.CANDIDATE_AI_SUMMARIES_ENABLED = 'true';
    triggers = new CandidateAiSummariesTriggers({ refresh, sweep } as never);
    jest.spyOn((triggers as any).logger, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.useRealTimers();
    if (saved === undefined) delete process.env.CANDIDATE_AI_SUMMARIES_ENABLED;
    else process.env.CANDIDATE_AI_SUMMARIES_ENABLED = saved;
  });

  it.each([undefined, '', 'false', '1', 'yes'])('does nothing while the flag is %p', async (value) => {
    if (value === undefined) delete process.env.CANDIDATE_AI_SUMMARIES_ENABLED;
    else process.env.CANDIDATE_AI_SUMMARIES_ENABLED = value;
    triggers.onSourceChanged({ memberUid: 'm1', immediate: true });
    jest.advanceTimersByTime(60_000);
    await triggers.sweep();
    expect(refresh).not.toHaveBeenCalled();
    expect(sweep).not.toHaveBeenCalled();
  });

  it.each(['true', ' True ', 'TRUE'])('runs with the flag %p', async (value) => {
    process.env.CANDIDATE_AI_SUMMARIES_ENABLED = value;
    await triggers.sweep();
    expect(sweep).toHaveBeenCalledTimes(1);
  });

  it('waits 30 s after the last edit of a member and runs once', () => {
    triggers.onSourceChanged({ memberUid: 'm1' });
    jest.advanceTimersByTime(20_000);
    triggers.onSourceChanged({ memberUid: 'm1' });
    triggers.onSourceChanged({ memberUid: 'm2' });
    jest.advanceTimersByTime(29_999);
    expect(refresh).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(refresh.mock.calls).toEqual([['m1'], ['m2']]);
    jest.advanceTimersByTime(120_000);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('does not wait after a CV parse, and an edit that waited is part of that run', () => {
    triggers.onSourceChanged({ memberUid: 'm1' });
    triggers.onSourceChanged({ memberUid: 'm1', immediate: true });
    jest.advanceTimersByTime(1);
    expect(refresh.mock.calls).toEqual([['m1']]);
    jest.advanceTimersByTime(60_000);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('never throws into the save that sent the event', () => {
    const emitter = new EventEmitter2();
    emitter.on(CANDIDATE_SUMMARY_SOURCE_CHANGED, (payload) => triggers.onSourceChanged(payload));
    refresh.mockRejectedValue(new Error('db down'));
    expect(() => emitter.emit(CANDIDATE_SUMMARY_SOURCE_CHANGED, { memberUid: 'm1', immediate: true })).not.toThrow();
    expect(() => jest.advanceTimersByTime(1)).not.toThrow();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('does not start a sweep while one runs, and starts again after a failed one', async () => {
    let fail: (error: Error) => void = () => undefined;
    sweep.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
    const first = triggers.sweep();
    await triggers.sweep();
    expect(sweep).toHaveBeenCalledTimes(1);
    fail(new Error('db down'));
    await expect(first).resolves.toBeUndefined();
    await triggers.sweep();
    expect(sweep).toHaveBeenCalledTimes(2);
  });
});
