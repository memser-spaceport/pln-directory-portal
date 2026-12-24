import {
  ArgumentsHost,
  HttpException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { PrismaClientKnownRequestError } from '@prisma/client/runtime';
import axios, { AxiosError } from 'axios';
import { forConsole } from '../shared/request-error-log';

@Injectable()
export class LogException extends BaseExceptionFilter {
  private readonly logger = new Logger();

  async catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse();
    console.log('global exception filter', forConsole(exception));

    if (exception instanceof PrismaClientKnownRequestError) {
      // Handle Prisma errors
      const statusCode = 500;
      const message = 'Unexpected error. Please try again.';
      response.status(statusCode).json({
        statusCode,
        message,
      });
    } else if (axios.isAxiosError(exception)) {
      // Handle Axios errors
      const axiosError = exception as AxiosError;
      const statusCode = axiosError.response?.status || 500;
      const message = 'Unexpected error. Please try again.';
      response.status(statusCode).json({
        statusCode,
        message,
      });
    } else if (exception instanceof HttpException) {
      // Handle NestJS errors
      const status = exception.getStatus();
      const responseObj = exception.getResponse();
      const body = typeof responseObj === 'object' ? (responseObj as { message?: unknown; reason?: unknown }) : {};
      const reason = typeof body.reason === 'string' ? body.reason : undefined;
      const message =
        typeof responseObj === 'string'
          ? responseObj
          : typeof body.message === 'string'
          ? body.message
          : reason ?? exception.message;
      response.status(status).json({
        statusCode: status,
        message,
        ...(reason ? { reason } : {}),
      });
    } else {
      // Handle all other errors
      const statusCode = 500;
      const message = 'Unexpected Error. Please try again.';
      response.status(statusCode).json({
        statusCode,
        message,
      });
    }

    // Log the error.
    this.logger.error('error', exception);
  }
}
