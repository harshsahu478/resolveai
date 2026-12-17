import { Global, Inject, Logger, Module, type OnApplicationShutdown } from '@nestjs/common';
import { createDatabase, type Database } from '@resolveai/database';
import { readConfig } from '../config.js';
import { DATABASE } from './database.constants.js';
import { errorCode } from './error-code.js';
import { HealthController } from './health.controller.js';

const logger = new Logger('Database');

@Global()
@Module({
  controllers: [HealthController],
  providers: [
    {
      provide: DATABASE,
      // Until the runtime role exists, DATABASE_URL is the developer's own login. TEN-5 requires
      // the API to connect as `resolveai_app` (ARCHITECTURE §11.2); that comes with the roles migration.
      useFactory: (): Database =>
        createDatabase(readConfig().databaseUrl, {
          onIdleError: (error) => logger.warn(`Idle database connection failed (${errorCode(error)})`),
        }),
    },
  ],
  exports: [DATABASE],
})
export class DatabaseModule implements OnApplicationShutdown {
  constructor(@Inject(DATABASE) private readonly database: Database) {}

  async onApplicationShutdown(): Promise<void> {
    await this.database.close();
  }
}
