import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { withoutApplicationAddresses } from './application-addresses';

/**
 * Global interceptor (LAB-3818): leaves the application addresses of a team out of a response unless a guard found out
 * who asks: `userEmail` for a member, `user` for the back office, `isInternalService` for the internal token. A team
 * comes nested in many responses (projects, asks, members), so this is one step for all routes. A route with no guard
 * counts as signed out.
 */
@Injectable()
export class ApplicationAddressInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const request = context.switchToHttp().getRequest();
    if (request.userEmail || request.user || request.isInternalService) return next.handle();
    return next.handle().pipe(map(withoutApplicationAddresses));
  }
}
