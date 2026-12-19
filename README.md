# DCS API

Backend of the **Digital Cooperative System** of the Rwanda Cooperative Agency (RCA), for the Next.js frontend in `dcp-fe`. It manages cooperatives, their members, leaders, staff and supervisors along the **DCS user matrix**: 18 roles and about 150 activities across user management, governance, membership and shares, production, finance, assets and liabilities, compliance, reports and system logs.

- **NestJS 12** (ESM, Express), **Prisma 7** with the `pg` driver adapter, **PostgreSQL on Neon**
- **Swagger / OpenAPI** at `/docs`, with examples for every request and response
- Sign-in with `@nestjs/authentication` (short-lived JWT + rotating refresh tokens stored in the database), permissions with `@nestjs/authorization` driven by the user matrix
- Validation with **Zod** DTOs (Nest 12's `StandardSchemaValidationPipe`), which also produce the OpenAPI schemas
- Email notifications with `@nestjs/mail` over SMTP

## Getting started

Requires Node.js 22+.

```sh
npm install                 # also generates the Prisma client
cp .env.example .env        # then fill in DATABASE_URL and JWT_SECRET (see below)
npm run db:deploy           # creates the tables
npm run db:seed             # reference data + demonstration data
npm run start:dev           # http://localhost:4000/api, docs on http://localhost:4000/docs
```

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | Neon connection string. The pooled URL (`-pooler` host) works for the app and for migrations. |
| `JWT_SECRET` | At least 32 bytes: `openssl rand -base64 48`. |
| `PORT` | 4000 (the frontend uses 3000). |
| `FRONTEND_ORIGIN` | Optional. Browser origins allowed to call the API, comma-separated (default `https://dcp-kappa.vercel.app,http://localhost:3000`). The deployed frontend, `https://dcp-kappa.vercel.app`, is always allowed. |
| `MAIL_HOST`, `MAIL_PORT`, `MAIL_USER`, `MAIL_PASS`, `MAIL_FROM` | SMTP for notification emails. Gmail: `smtp.gmail.com`, 587, an app password. Without `MAIL_HOST`, emails are only logged. |
| `CONTACT_EMAIL` | Reply-to address, shown in the email footer. |
| `MAIL_REDIRECT_TO` | Optional, for development: every email goes to this address instead, with the intended recipient in the subject. |
| `APP_URL` | Optional. The web app's address for links in emails (defaults to the first `FRONTEND_ORIGIN`, so the deployed frontend when it is not set). |
| `CMIS_API_URL`, `CMIS_API_KEY` | CMIS registry. Without them, sample CMIS records answer. |
| `NIDA_API_URL`, `NIDA_API_KEY` | National ID checks. Without them, members are registered as "Pending NIDA". |

At startup the log says whether the database and the mail server are reachable (`Connected to the database`, `[Mail] Connected to smtp.gmail.com`). `GET /health` (process up) and `GET /ready` (database reachable) are for probes.

### Demo accounts

`npm run db:seed` creates one account per role in the cooperative *Abahuzamugambi Coffee Cooperative* (Huye), all with the password **`Demo@2026`**:

| Role | Username | Role | Username |
| --- | --- | --- | --- |
| System Administrator | `s.iradukunda` | Ordinary Member | `j.uwase` |
| RCA Staff | `g.mutesi` | BOD Chairperson | `e.habimana` |
| DCO (Huye) | `o.mugisha` | BOD Vice-Chair | `c.mukamana` |
| BDE (Maraba) | `d.umutoni` | BOD Secretary | `e.niyonzima` |
| Manager | `a.nkurunziza` | SC Chairperson | `jb.twizeyimana` |
| Accountant | `j.uwamahoro` | SC Secretary | `p.nshimiyimana` |
| Cashier | `f.ndayisaba` | Agronomist | `s.murekatete` |

Demo accounts use addresses on the reserved `demo.dcs.test` domain, so they are never emailed. Accounts you open with real addresses are. In production (`NODE_ENV=production`) the seed creates only the reference data and the first System Administrator, **Eric TUYISHIME** (`erictuyishime574@gmail.com`, `FIRST_ADMIN` in `prisma/seed.ts`), who opens every other account. Their first password is given on the command line and never kept in a file; they must choose their own at first sign-in:

```sh
npm run db:wipe -- --confirm <database name>   # backs up every table to backups/, then empties them
NODE_ENV=production ADMIN_PASSWORD='<first password>' npm run db:seed
```

`db:wipe` keeps the tables and the migration history (only records go), refuses to run until the database name is typed back, and writes the backup to `backups/<time>/` (git-ignored: it holds personal data).

## How it works

**Signing in.** `POST /api/auth/sign-in` with `{ login, password }` (username or email) returns `accessToken` (15 minutes), `refreshToken` and `session` (the account, role, permissions with their matrix level, data scope and notifications). Send `Authorization: Bearer <accessToken>`. Before it expires, `POST /api/auth/refresh` with the refresh token returns a new pair. Each refresh token works once, and reusing one signs out every device of that sign-in. A refresh token unused for 7 days expires, and the session has a 30-day absolute lifetime. `GET /api/auth/me` returns the session again.

**Permissions.** `src/access/permissions.ts` is the user matrix (the PDF plus the project owner's changes), shared with the frontend. Every route declares the activities it needs with `@Permission(...)`; Swagger lists them under `x-permissions`. The services then apply:

- the **level**: `own` records only, `all` records, `deputy` (only when the responsible leader is absent; logged as such), `conditional`;
- the **data scope**: own cooperative, the BDE's sector, the DCO's district, or nationwide for RCA and the System Administrator;
- the **rules** of each workflow: nobody validates their own record, validated records are final (finance uses reversals), a sale cannot exceed validated stock, leaders cannot answer invitations they sent, one secret vote per member and position, two committee signatures before a report goes to the General Assembly, and so on.

The System Administrator changes roles and privileges at run time (`/api/roles`, `/api/privileges`). Changes are stored as differences from the published matrix and apply on every instance within seconds.

**Access chain.** There is no public sign-up. System Administrator → RCA staff, DCO, BDE → each cooperative's Board → members, Supervisory Committee and staff (`POST /api/users`). A new account gets a temporary password, returned once to whoever opened it and emailed to the person, who must change it.

**Errors.** Every error is `{ statusCode, error, message, fields? }`; `fields` has one message per invalid form field, ready to show next to the field.

**Consistency.** Each workflow step runs in one database transaction that first locks the record (`SELECT … FOR UPDATE`), so concurrent requests on the same record run one after the other. References such as `GA-2026-004` come from atomic counters. Every change is written to the system log in the same transaction.

**Files.** `POST /api/files` (multipart: `files[]`, `types[]`; PDF, Word, Excel, CSV, JPG, PNG; 10 MB each) returns references. Attach them to a record with `files: { keep: [...], added: [ids] }`. Files are stored in PostgreSQL and only served to readers whose scope covers their cooperative.

**Emails.** Sent after the change is saved, retried, and never block or fail the request:

| Event | Recipient |
| --- | --- |
| Account opened (username + temporary password) | the new account holder |
| Password reset by the opener (temporary password) / password changed | the account holder |
| Account activated or deactivated (with the reason) | the account holder |
| Forgotten password request | whoever opened the account (or a System Administrator) |
| Meeting invitations, postponed, new date, cancelled | invitees with an account |
| Voting opened | eligible members with an account |
| Share payment verified or rejected | the member |
| Weekly summary of what waits for a decision (Mondays, 07:00 Kigali) | each Board Chair |

The System Administrator can check the mail settings with `POST /api/notifications/test-email`.

## API map

All routes are under `/api` (the full list, with bodies and examples, is in Swagger at `/docs`).

| Area | Routes |
| --- | --- |
| Auth, profile | `/auth/sign-in`, `/auth/refresh`, `/auth/sign-out`, `/auth/forgot-password`, `/auth/me`, `/auth/me/sign-ins`, `/auth/me/sessions` (sign a device out), `/profile`, `/profile/password` |
| Users & access | `/users`, `/users/grantable-roles`, `/users/summary`, `/users/recent-logins`, `/users/{id}/reset-password`, `/users/{id}/status` |
| Roles & privileges | `/roles`, `/roles/{id}/status`, `/roles/assign`, `/privileges`, `/privileges/cells`, `/privileges/{key}/availability` |
| Cooperatives | `/cooperatives`, `/cooperatives/registry`, `/cooperatives/portfolio`, `/cooperatives/cmis/lookup`, `/cooperatives/cmis/register` |
| Governance | `/governance/dashboard`, `/governance/announcements`, `/governance/meetings` (invitations, respond, attendance, quorum), `/governance/minutes`, `/governance/elections` (candidates, Board → RCA → publish, vote), `/governance/rules`, `/governance/rule-documents` |
| Election plans | `/governance/election-plans` (plan → Supervisory Committee → candidates → vote → results), `/governance/election-requirements`, `/governance/applications`, `/governance/committee-reviews`, `/governance/appeals` |
| Membership | `/membership/members` (NIDA, status), `/membership/offers`, `/membership/payments` (buy, installment, verify), `/membership/share-value`, `/membership/refunds`, `/membership/payouts`, `/membership/documents`, `/membership/me`, `/membership/dashboard` |
| Production | `/production/seasons`, `/production/catalogue`, `/production/value-chains`, `/production/products`, `/production/plans`, `/production/harvests`, `/production/sales`, `/production/{kind}/{id}/review`, `/production/consolidations`, `/production/contributions`, `/production/taxes`, `/production/dashboard` |
| Market | public: `/market/offers`; buyers: `/market/buyers`, `/market/auth/sign-in`, `/market/requests`; cooperatives: `/production/market/offers`, `/production/market/requests` |
| Finance | `/finance/accounts`, `/finance/transactions` (review, authorise, reverse), `/finance/settings`, `/finance/dividends`, `/finance/transfers`, `/finance/profits`, `/finance/balance-sheets`, `/finance/ledger` |
| Assets & liabilities | `/assets`, `/assets/depreciation`, `/liabilities`, `/liabilities/{id}/plan`, `/liabilities/{id}/installments/{n}/pay` |
| Compliance | `/compliance/cases` (and each step), `/compliance/cases/{ref}/report`, `/compliance/ga-items`, `/compliance/reviews`, `/compliance/actions` |
| Waiting work | `/approvals` (everything the person may decide on, with the request that decides it), `/notifications` (the bell and what was read), `/me/updates` |
| Cross-cutting | `/dashboard/activities`, `/dashboard/figures`, `/reports`, `/reports/{family}?format=csv`, `/search`, `/files`, `/audit/history`, `/system-logs`, `/system-logs/export` |

## Project structure

```
prisma/
  schema.prisma          the database
  migrations/            SQL migrations (npm run db:migrate in development)
  seed.ts, seed-data/    reference and demonstration data
src/
  main.ts, app.module.ts, swagger.ts, swagger-examples*.ts
  config/                environment validation
  database/              Prisma service (Neon-friendly pool), row locks, reference counters
  access/                the user matrix, roles, AccessService, ActorService, @Permission()
  auth/, profile/, users/, admin/        sign-in, own profile, access chain, roles and privileges
  cooperatives/          CMIS client and checks, registry, RCA portfolio
  governance/ election-plans/ membership/ production/ market/ finance/ assets/ compliance/
  inbox/                 what waits for each person: approvals, the bell, the weekly summary (`sources/` lists every kind of work)
  dashboard/ reports/ files/ audit/ notifications/ health/
  common/                errors, dates, money, shared schemas, Swagger helpers
```

Each feature module has its `dto/` (Zod schemas and their types), `*.service.ts` (the rules) and `*.controller.ts` (HTTP only).

## Scripts

| Script | Purpose |
| --- | --- |
| `npm run start:dev` | Start with reload |
| `npm run build` / `npm start` | Build to `dist/` / run the build (`npm run start:prod` is the same) |
| `npm run db:migrate` | Create and apply a migration after changing `schema.prisma` (development) |
| `npm run db:deploy` | Apply migrations (production, CI) |
| `npm run db:seed` / `npm run db:reset` | Seed an empty database / empty it and seed again |
| `npm run db:wipe -- --confirm <name>` | Back up every table to `backups/`, then delete every record (tables and migrations stay) |
| `npm test` / `npm run test:e2e` | Unit tests / end-to-end tests against the database in `DATABASE_URL` |
| `npm run lint`, `npm run format` | oxlint, Prettier |

## Production notes

- Set `NODE_ENV=production`, apply migrations with `npm run db:deploy` as a release step, and keep secrets in the platform's secret store.
- Run the build (`npm start`), never `nest start` or `start:dev` on the server: they compile the whole project, the Prisma client included, at boot, which runs a small instance out of memory. The built app needs about 130 MB.
- **Render**: Build Command `npm install --include=dev && npm run build && npm run db:deploy` (`--include=dev` because the build tools are dev dependencies, which `NODE_ENV=production` would skip), Start Command `npm start`, Health Check Path `/health`. Set the variables above in Environment, but not `PORT`: Render sets it.
- Rate limits (300 requests a minute per user, 10 sign-ins a minute per IP) are counted in memory: with several instances, give the throttler shared storage.
- The pool closes idle connections after a minute, before Neon suspends an idle compute, so the API does not reuse dead connections after a quiet period. The first request after a suspension takes a few seconds.
