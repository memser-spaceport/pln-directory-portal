import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor } from '@nestjs/common';
import { Observable } from 'rxjs';
import { LAST_SEEN_SKIPPED_PATH_PREFIXES } from './activation-emails.constants';
import { ProfileActivityService } from './profile-activity.service';

/**
 * Global interceptor (LAB-3506): sets `MemberActivity.lastSeenAt` for the signed-in member of a request. Interceptors run
 * after guards, so `request.userEmail` is set exactly when a member token guard validated the request (the
 * required and the optional variants). Registered before the cache interceptor, which can answer without
 * calling the next one.
 *
 * Fire-and-forget: the write is started and not awaited, so it never delays or fails the response. `/mcp` and
 * service-to-service routes are skipped: using LabOS through an AI client is not coming back to the site.
 */
@Injectable()
export class LastSeenInterceptor implements NestInterceptor {
  private readonly logger = new Logger(LastSeenInterceptor.name);

  constructor(private readonly activity: ProfileActivityService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    try {
      if (context.getType() === 'http') {
        const request = context.switchToHttp().getRequest();
        const email = request?.userEmail;
        if (typeof email === 'string' && email && !isSkippedPath(requestPath(request))) {
          this.activity.seen(email).catch((error: unknown) => {
            this.logger.error(`lastSeenAt failed: ${error instanceof Error ? error.message : String(error)}`);
          });
        }
      }
    } catch (error) {
      this.logger.error(`lastSeenAt skipped: ${error instanceof Error ? error.message : String(error)}`);
    }
    return next.handle();
  }
}

function requestPath(request: { path?: unknown; originalUrl?: unknown; url?: unknown }): string {
  const raw = [request.path, request.originalUrl, request.url].find((value) => typeof value === 'string') as
    | string
    | undefined;
  return (raw ?? '').split('?')[0].toLowerCase();
}

export function isSkippedPath(path: string): boolean {
  return LAST_SEEN_SKIPPED_PATH_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}
