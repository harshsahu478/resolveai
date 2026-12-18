import { NestFactory } from '@nestjs/core';
import { configureApp } from './app-setup.js';
import { AppModule } from './app.module.js';
import { loadEnvFileIfPresent, readConfig } from './config.js';

// Load apps/api/.env when present; variables already in the environment take precedence.
loadEnvFileIfPresent();
// Fail fast on missing or invalid configuration (ARCHITECTURE §15.4).
const config = readConfig();

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  configureApp(app);
  // Runs onApplicationShutdown hooks on SIGINT/SIGTERM, which closes the database pool.
  app.enableShutdownHooks();
  await app.listen(config.port);
}
await bootstrap();
