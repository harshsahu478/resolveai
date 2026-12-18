import { Controller, Get, Inject, Logger, ServiceUnavailableException } from '@nestjs/common';
import type { Database } from '@resolveai/database';
import { DATABASE } from './database.constants.js';
import { errorCode } from './error-code.js';

@Controller('health')
export class HealthController {
  private readonly logger = new Logger(HealthController.name);

  constructor(@Inject(DATABASE) private readonly database: Database) {}

  /** Readiness: 200 when the database answers, 503 otherwise. The body never carries error details. */
  @Get('ready')
  async ready(): Promise<{ status: 'ok' }> {
    try {
      await this.database.ping();
      return { status: 'ok' };
    } catch (error) {
      this.logger.warn(`Readiness check failed: database unreachable (${errorCode(error)})`);
      throw new ServiceUnavailableException({ status: 'unavailable' });
    }
  }
}
