/* eslint-disable prettier/prettier */
import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Post,
  Req,
  UseGuards,
  Res,
  Redirect,
  UsePipes,
  Put,
  Param,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuthService } from './auth.service';
import { NoCache } from '../decorators/no-cache.decorator';
import { UserAccessTokenValidateGuard } from '../guards/user-access-token-validate.guard';
import { LogService } from '../shared/log.service';
import { ZodValidationPipe } from 'nestjs-zod';
import { UserAuthTokenValidation } from '../guards/user-authtoken-validation.guard';
import {
  AuthRequestDto,
  AuthLinkIssueReportDto,
  DeleteUserAccountDto,
  ResendOtpRequestDto,
  SendOtpRequestDto,
  TokenRequestDto,
  VerifyOtpRequestDto,
  RedeemLoginTokenRequestDto,
} from 'libs/contracts/src/schema/auth';

@Controller('v1/auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('/otp')
  @Throttle(5, 60)
  @NoCache()
  @UseGuards(UserAuthTokenValidation)
  @UsePipes(ZodValidationPipe)
  async sendOtp(@Body() sendOtpRequest: SendOtpRequestDto) {
    return await this.authService.verifyAndSendEmailOtp(sendOtpRequest.email);
  }

  @Put('/otp')
  @Throttle(5, 60)
  @NoCache()
  @UseGuards(UserAuthTokenValidation)
  @UsePipes(ZodValidationPipe)
  async resendOtp(@Body() resendOtpRequest: ResendOtpRequestDto) {
    return await this.authService.resendEmailOtp(resendOtpRequest.otpToken);
  }

  @Post('/otp/verify')
  @NoCache()
  @UseGuards(UserAuthTokenValidation)
  @UsePipes(ZodValidationPipe)
  async verifyOtp(@Body() verifyOtpRequest: VerifyOtpRequestDto) {
    return await this.authService.verifyEmailOtpAndLinkAccount(
      verifyOtpRequest.otp,
      verifyOtpRequest.otpToken,
      verifyOtpRequest.idToken
    );
  }

  @Post()
  @NoCache()
  @UsePipes(ZodValidationPipe)
  async createAuthRequest(@Body() authRequest: AuthRequestDto) {
    return await this.authService.createAuthRequest(authRequest);
  }

  @Post('token')
  @NoCache()
  @UsePipes(ZodValidationPipe)
  async getToken(@Body() tokenRequest: TokenRequestDto) {
    return await this.authService.getTokenAndUserInfo(tokenRequest);
  }

  @Post('login-token/redeem')
  @NoCache()
  @UsePipes(ZodValidationPipe)
  async redeemLoginToken(@Body() body: RedeemLoginTokenRequestDto) {
    return await this.authService.redeemLoginToken(body.token);
  }

  @Post('accounts/external/:id')
  @NoCache()
  @UsePipes(ZodValidationPipe)
  async deleteUserAccount(@Body() deleteRequest: DeleteUserAccountDto, @Param() params) {
    await this.authService.deleteUserAccount(deleteRequest.token, params.id);
    return { message: 'Deleted successfully' };
  }

  @Post('/report-link-issue')
  @Throttle(3, 60)
  @NoCache()
  @UsePipes(ZodValidationPipe)
  async reportAuthLinkIssue(@Body() reportRequest: AuthLinkIssueReportDto) {
    return await this.authService.reportAuthLinkIssue(reportRequest.name, reportRequest.email);
  }
}
