import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  UnauthorizedException,
} from '@nestjs/common';
import { AuthService } from '../auth/auth.service';
import { LogService } from '../shared/log.service';
import { MembersService } from '../members/members.service';
import { isDirectoryAdmin } from '../utils/constants';

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private authService: AuthService,
    private readonly logger: LogService,
    private membersService: MembersService
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    try {
      let request = context.switchToHttp().getRequest();
      const token = this.authService.checkIfTokenAttached(request);
      request = await this.authService.validateToken(request, token);

      if (await this.validateUserEmail(request.params.uid, request.userEmail, request.method)) {
        return true;
      } else {
        throw new ForbiddenException();
      }
    } catch (error) {
      if (
        error instanceof UnauthorizedException ||
        error?.response?.status === 400 ||
        error?.response?.status === 401 ||
        error?.name === 'NotFoundError'
      ) {
        throw new UnauthorizedException('Invalid Session. Please login and try again');
      } else if (error instanceof ForbiddenException) {
        throw new ForbiddenException('Forbidden. Email doesn`t match');
      }
      throw new InternalServerErrorException();
    }
  }

  validateUserEmail = async (uid, email, method) => {
    const memberResponse = await this.membersService.findOne(uid);
    const tokenMemberResponse = await this.membersService.findMemberFromEmail(email);
    return memberResponse && (memberResponse.email === email || this.checkIfAdminUser(tokenMemberResponse));
  };

  checkIfAdminUser = (member) => {
    return isDirectoryAdmin(member);
  };
}

@Injectable()
export class InternalAuthGuard implements CanActivate {
  constructor(private authService: AuthService) {}

  canActivate(context: ExecutionContext): boolean {
    try {
      const request = context.switchToHttp().getRequest();
      const token = this.authService.checkIfTokenAttached(request);

      if (token && token === process.env.INTERNAL_AUTH_TOKEN) {
        // For the steps after the guard, such as `ApplicationAddressInterceptor`. Set it nowhere else.
        request.isInternalService = true;
        return true;
      } else {
        throw new UnauthorizedException(`Invalid Token ${token}`);
      }
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw error;
      }
      throw new InternalServerErrorException('Something went wrong.', error);
    }
  }
}
