import * as winston from 'winston';
import 'winston-daily-rotate-file';
import { createLogger } from 'winston';
import { utilities as nestWinstonModuleUtilities } from 'nest-winston';
import WinstonCloudWatch from 'winston-cloudwatch';
import * as ip from 'ip';
import { types } from 'util';
import { attempt, errorFields, isRequestError, plain, requestErrorFields, safeJson } from './shared/request-error-log';

type LogInfo = winston.Logform.TransformableInfo;

/** Where winston keeps the values logged after the message (triple-beam's SPLAT). */
const SPLAT = Symbol.for('splat');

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
 * What is logged of an entry with a failed request in it, and of one JSON.stringify refuses (circular, BigInt, a
 * throwing getter or toJSON). Named fields only, never a circular-safe dump: an axios error carries the Authorization
 * header and the request and response bodies.
 */
function shortEntry(info: LogInfo, error: { message?: unknown } | undefined = findError(info)) {
  return {
    level: plain(() => info.level),
    message: plain(() => info.message) ?? plain(() => error?.message) ?? '[log entry could not be serialised]',
    timestamp: plain(() => info.timestamp),
    ms: plain(() => info.ms),
    error: error && (isRequestError(error) ? requestErrorFields(error) : errorFields(error)),
  };
}

/**
 * The failed request an entry is about: logged alone, as the message, or after it. In the last case winston has copied
 * the fields of the error into the entry.
 */
function entryRequestError(info: LogInfo) {
  const [error, message] = [findError(info), attempt(() => info.message)];
  if (isRequestError(info)) return isRequestError(error) ? error : info;
  return isRequestError(message) ? message : undefined;
}

/** The JSON text of a log entry. Never throws: a throw inside a transport stops the whole logger. */
function logText(info: LogInfo): string {
  try {
    const requestError = entryRequestError(info);
    return safeJson(requestError ? shortEntry(info, requestError) : info);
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
