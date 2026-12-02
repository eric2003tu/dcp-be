import 'dotenv/config';
import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, StandardSchemaValidationPipe } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from './../src/app.module.js';

/**
 * Runs the real app against the database in DATABASE_URL, seeded with the
 * demonstration data (`npm run db:seed`). Read-only: it signs in and reads.
 */
describe('DCS API (e2e)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api', { exclude: ['health', 'ready'] });
    app.useGlobalPipes(new StandardSchemaValidationPipe());
    await app.init();
  }, 60_000);

  afterAll(async () => {
    await app.close();
  });

  it('GET /ready reaches the database', () => request(app.getHttpServer()).get('/ready').expect(200));

  it('refuses a request without a token (401)', async () => {
    const res = await request(app.getHttpServer()).get('/api/auth/me').expect(401);
    expect(res.body).toMatchObject({ statusCode: 401, message: expect.any(String) });
  });

  it('answers a wrong password and an unknown user the same way', async () => {
    const wrong = await request(app.getHttpServer()).post('/api/auth/sign-in').send({ login: 'e.habimana', password: 'nope' });
    const unknown = await request(app.getHttpServer()).post('/api/auth/sign-in').send({ login: 'nobody.at.all', password: 'nope' });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.message).toBe(unknown.body.message);
  });

  it('validates the body with one message per field (400)', async () => {
    const res = await request(app.getHttpServer()).post('/api/auth/sign-in').send({ login: '' }).expect(400);
    expect(res.body.fields).toHaveProperty('login');
  });

  it('signs in, then applies the matrix: the member reads members but not users', async () => {
    const signIn = await request(app.getHttpServer())
      .post('/api/auth/sign-in')
      .send({ login: 'j.uwase', password: 'Demo@2026' })
      .expect(200);
    expect(signIn.body.session.role.id).toBe('member');
    const auth = { Authorization: `Bearer ${signIn.body.accessToken}` };
    await request(app.getHttpServer()).get('/api/membership/members').set(auth).expect(200);
    await request(app.getHttpServer()).get('/api/users').set(auth).expect(403);
  }, 30_000);
});
