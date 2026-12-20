import { BadRequestException, HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import axios from 'axios';

/**
 * Email codes from the Auth Service (`/mfa/otp`), the same codes the Back Office signs in with. The Auth Service sends
 * the email; LabOS only gets a token that goes with the code.
 */
@Injectable()
export class EmailCodesClient {
  private readonly logger = new Logger(EmailCodesClient.name);

  private get baseUrl() {
    return process.env.AUTH_API_URL ?? '';
  }

  private async clientToken(): Promise<string> {
    try {
      const resp = await axios.post(
        `${this.baseUrl}/auth/token`,
        new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: process.env.AUTH_APP_CLIENT_ID ?? '',
          client_secret: process.env.AUTH_APP_CLIENT_SECRET ?? '',
        }),
        { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }
      );
      return resp.data.access_token;
    } catch (e: any) {
      this.logger.error('Auth Service client token failed', e?.response?.data ?? e?.message);
      throw new HttpException('Sign-in is unavailable', HttpStatus.BAD_GATEWAY);
    }
  }

  /** Emails a code to the address; returns the token the code is checked with. */
  async send(email: string): Promise<string> {
    const token = await this.clientToken();
    try {
      const resp = await axios.post(
        `${this.baseUrl}/mfa/otp`,
        { recipientAddress: email, notificationType: 'EMAIL' },
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (!resp.data?.token) throw new Error('No OTP token in the Auth Service response');
      return resp.data.token;
    } catch (e: any) {
      this.logger.error('Auth Service could not send an email code', e?.response?.data ?? e?.message);
      throw new HttpException('The code could not be sent', HttpStatus.BAD_GATEWAY);
    }
  }

  /** The address the code was sent to, when the code is right. */
  async verify(otpToken: string, code: string): Promise<string> {
    const token = await this.clientToken();
    let data: any;
    try {
      ({ data } = await axios.post(
        `${this.baseUrl}/mfa/otp/verify`,
        { token: otpToken, code },
        { headers: { Authorization: `Bearer ${token}` } }
      ));
    } catch (e: any) {
      const status = e?.response?.status;
      if (status && status < 500) throw new BadRequestException({ error: 'invalid_code' });
      this.logger.error('Auth Service could not check an email code', e?.response?.data ?? e?.message);
      throw new HttpException('The code could not be checked', HttpStatus.BAD_GATEWAY);
    }
    const email = String(data?.user?.email ?? data?.email ?? data?.userEmail ?? data?.recipient ?? '')
      .trim()
      .toLowerCase();
    if (!email) {
      this.logger.error('Auth Service verified a code but returned no email');
      throw new HttpException('The code could not be checked', HttpStatus.BAD_GATEWAY);
    }
    return email;
  }
}
