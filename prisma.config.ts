import 'dotenv/config';
import { defineConfig, env } from 'prisma/config';

// Prisma 7 reads the connection string here (not in schema.prisma), and does
// not load .env by itself: dotenv does. Neon: the pooled URL (host with
// "-pooler", ?sslmode=require) works for migrations from Prisma 5.10 on.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx prisma/seed.ts',
  },
  datasource: {
    url: env('DATABASE_URL'),
  },
});
