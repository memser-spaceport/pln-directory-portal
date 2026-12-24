import * as winston from 'winston';
import 'winston-daily-rotate-file';
import { createLogger } from 'winston';
import { utilities as nestWinstonModuleUtilities } from 'nest-winston';
import WinstonCloudWatch from 'winston-cloudwatch';
import * as ip from 'ip';
import { types } from 'util';

type LogInfo = winston.Logform.TransformableInfo;

/** Where winston keeps the values logged after the message (triple-beam's SPLAT). */
const SPLAT = Symbol.for('splat');

function attempt<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

/** The value if it is a string or a number. Never an object: it can hold headers or a body. */
function plain(read: () => unknown): string | number | undefined {
  const value = attempt(read);
  return typeof value === 'string' || typeof value === 'number' ? value : undefined;
}

function isError(value: unknown): value is Error {
  return types.isNativeError(value) || !!attempt(() => value instanceof Error);
}

function findError(info: LogInfo): Error | undefined {
  const splat = attempt(() => (info as unknown as Record<symbol, unknown>)[SPLAT]);
  return [
    info,
    attempt(() => info.message),
    ...(Array.isArray(splat) ? splat : []),
    attempt(() => info.error),
    attempt(() => info.err),
  ].find(isError);
}

/**
 * What is logged of an entry JSON.stringify refuses (circular, BigInt, a throwing getter or toJSON).
 * Named fields only, never a circular-safe dump: an axios error carries the Authorization header and
 * the request and response bodies.
 */
function shortEntry(info: LogInfo) {
  const error = findError(info) as
    | (Error & { code?: unknown; status?: unknown; response?: { status?: unknown } })
    | undefined;
  return {
    level: plain(() => info.level),
    message: plain(() => info.message) ?? plain(() => error?.message) ?? '[log entry could not be serialised]',
    timestamp: plain(() => info.timestamp),
    ms: plain(() => info.ms),
    error: error && {
      name: plain(() => error.name),
      message: plain(() => error.message),
      code: plain(() => error.code),
      status: plain(() => error.response?.status) ?? plain(() => error.status),
    },
  };
}

/** The JSON text of a log entry. Never throws: a throw inside a transport stops the whole logger. */
function logText(info: LogInfo): string {
  try {
    return JSON.stringify(info);
  } catch {
    return JSON.stringify(shortEntry(info));
  }
}

/**
 * Replaces winston's default json format. Each transport makes its own text, so that one's output was
 * not used, and it throws into the caller on a throwing toJSON.
 */
const passThrough = winston.format((info) => {
  // The console gets a copy of the entry, and a copy of an Error has no message.
  if (isError(info)) Object.assign(info, { [SPLAT]: [info] });
  return info;
});

export class SetupService {
  setupLog(): winston.Logger {
    const instance = createLogger({
      format: passThrough(),
      transports: [
        new winston.transports.Console({
          format: winston.format.combine(
            winston.format.timestamp(),
            winston.format.ms(),
            winston.format.printf(logText)
            //nestWinstonModuleUtilities.format.nestLike()
          ),
        }),
      ],
    });
    if (process.env.NODE_ENV === 'production') {
      this.addProductionTransport(instance);
    }
    return instance;
  }

  private addProductionTransport(instance: winston.Logger) {
    const missing = ['CLOUDWATCH_GROUP_NAME', 'DEPLOYMENT_ENVIRONMENT', 'CLOUDWATCH_REGION'].filter(
      (name) => !process.env[name]
    );
    if (missing.length) {
      console.warn(`CloudWatch logging disabled: missing ${missing.join(', ')}`);
      return;
    }
    const logGroupName = `${process.env.CLOUDWATCH_GROUP_NAME}-${process.env.DEPLOYMENT_ENVIRONMENT}`;
    const cloudwatchConfig = {
      logGroupName,
      logStreamName: `${ip.address()}`,
      awsRegion: process.env.CLOUDWATCH_REGION,
      awsOptions: {
        region: process.env.CLOUDWATCH_REGION,
      },
      messageFormatter: (item: LogInfo) => `[${plain(() => item.level)}] : ${logText(item)}`,
      // Written with console, not winston, so a failing transport cannot log into itself.
      errorHandler: (error: Error) =>
        console.error(`CloudWatch log delivery failed: group=${logGroupName} ${error?.name}: ${error?.message}`),
    };
    const transport = new WinstonCloudWatch(cloudwatchConfig);
    // A log() that throws before its callback never finishes the write: the buffer fills up and winston
    // pauses every transport. The formatter is safe, but the library also turns `message` into a string.
    const log = transport.log?.bind(transport);
    transport.log = (info, callback) => {
      let finished = false;
      const finish = () => {
        finished = true;
        callback();
      };
      try {
        log?.(info, finish);
      } catch (error) {
        cloudwatchConfig.errorHandler(error);
        if (!finished) finish();
      }
    };
    instance.add(transport);
  }
}
