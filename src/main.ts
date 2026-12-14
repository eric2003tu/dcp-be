
import { ConsoleLogger, Logger, StandardSchemaValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import { DEPLOYED_FRONTEND, type Env } from './config/env.js';
import { setupSwagger } from './swagger.js';

async function bootstrap() {
  const production = process.env.NODE_ENV === 'production';

  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: new ConsoleLogger({
      json: production,
      logLevels: production
        ? ['log', 'warn', 'error', 'fatal']
        : ['log', 'warn', 'error', 'fatal', 'debug'],
      redact: ['password', 'authorization', 'refreshToken', 'accessToken'],
    }),
  });

  const config = app.get(ConfigService<Env, true>);

  app.setGlobalPrefix('api', { exclude: ['health', 'ready'] });

  app.useGlobalPipes(new StandardSchemaValidationPipe());

  app.useBodyParser('json', { limit: '1mb' });

  const origins = config
    .get('FRONTEND_ORIGIN', { infer: true })
    .split(',')
    .map((origin) => origin.trim().replace(/\/$/, ''))
    .filter(Boolean);

  app.enableCors({
    origin: [...new Set([DEPLOYED_FRONTEND, ...origins])],
    credentials: true,
    exposedHeaders: ['Content-Disposition', 'Retry-After'],
  });

  app.set('trust proxy', 1);
  app.enableShutdownHooks();

  setupSwagger(app);

  const port = config.get('PORT', { infer: true });

  await app.listen(port, '0.0.0.0');

  const logger = new Logger('Bootstrap');

  logger.log(`DCS API running at: http://localhost:${port}/api`);
  logger.log(
    `Token lifetimes: access ${config.get('ACCESS_TOKEN_TTL', { infer: true })}, refresh idle ${config.get('SESSION_IDLE_TTL', { infer: true })}, absolute ${config.get('SESSION_ABSOLUTE_TTL', { infer: true })}`,
  );
  logger.log(`Swagger documentation available at: http://localhost:${port}/docs`);
}

await bootstrap();
