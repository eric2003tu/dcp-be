import 'dotenv/config';
import { Test } from '@nestjs/testing';
import { AppModule } from './app.module.js';

/** Builds every module without starting the app: no connection, no schedules. */
it('wires every provider of the app', async () => {
  const app = await Test.createTestingModule({ imports: [AppModule] }).compile();
  expect(app).toBeDefined();
}, 60_000);
