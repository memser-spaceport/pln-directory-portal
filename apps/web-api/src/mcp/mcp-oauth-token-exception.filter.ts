import { ArgumentsHost, Catch, HttpException, Injectable, Logger } from '@nestjs/common';
import { Response } from 'express';
import { LogException } from '../filters/log-exception.filter';

const OAUTH_TOKEN_ERRORS = new Set(['invalid_client', 'invalid_grant']);

/**
 * Token-endpoint OAuth bodies keep `error` (LAB-3521).
 * The global `LogException` rebuilds every HttpException as `{ statusCode, message }`, so it drops `error`.
 * This filter is scoped to `POST /oauth/token`. An HttpException whose body `error` is `invalid_client` or
 * `invalid_grant` goes out as-is. Every other HttpException gets the `LogException` behavior.
 */
@Catch(HttpException)
@Injectable()
export class McpOAuthTokenExceptionFilter extends LogException {
  private readonly oauthLogger = new Logger();

  async catch(exception: HttpException, host: ArgumentsHost) {
    const body = exception.getResponse();
    if (!isOAuthTokenError(body)) return super.catch(exception, host);
    console.log('global exception filter', exception);
    const res = host.switchToHttp().getResponse<Response>();
    res.status(exception.getStatus()).json(body);
    this.oauthLogger.error('error', exception);
  }
}

function isOAuthTokenError(body: unknown): body is { error: string } {
  if (typeof body !== 'object' || body === null) return false;
  const error = (body as { error?: unknown }).error;
  return typeof error === 'string' && OAUTH_TOKEN_ERRORS.has(error);
}
