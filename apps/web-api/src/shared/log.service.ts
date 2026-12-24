import { Inject, Injectable, Logger } from '@nestjs/common';
import { forConsole, safeJson } from './request-error-log';

@Injectable()
export class LogService {
  @Inject()
  private readonly logger: Logger;

  info(message: string, context?: string) {
    this.logger.log('info', JSON.stringify(message), context);
  }
  error(message: any, stack?: string, context?: string) {
    console.log("Error -------")
    console.log(forConsole(message));
    this.logger.log('error', safeJson(message), stack, context);
  }
}
