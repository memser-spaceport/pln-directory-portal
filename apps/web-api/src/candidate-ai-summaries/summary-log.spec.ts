jest.mock('winston-cloudwatch', () => jest.fn());

import { Logger } from '@nestjs/common';
import { Writable } from 'stream';
import * as winston from 'winston';
import { SetupService } from '../setup.service';
import { logInfo } from './summary-log';

describe('logInfo', () => {
  afterEach(() => Logger.overrideLogger(new Logger()));

  it("writes the text as an `info` line through the app's own logger", () => {
    const lines: string[] = [];
    const stream = new Writable({
      write: (chunk, _encoding, done) => {
        lines.push(String(chunk));
        done();
      },
    });
    const appLogger = new SetupService().setupLog();
    // The app's own transport writes to the console; this one reads the same entries.
    appLogger.transports.forEach((transport) => (transport.silent = true));
    appLogger.add(new winston.transports.Stream({ stream, format: winston.format.json() }));
    Logger.overrideLogger(appLogger);

    logInfo(new Logger('CandidateAiSummariesService'), 'candidate summary call: {"ms":1}');
    expect(lines.map((line) => JSON.parse(line))).toMatchObject([
      { level: 'info', message: expect.stringContaining('candidate summary call: {"ms":1}') },
    ]);
  });
});
