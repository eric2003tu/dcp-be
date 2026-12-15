/**
 * Seeds the database.
 *
 * - Always: the national reference data (11 clusters, 181 value chains with
 *   ISIC codes, seasons, governance rules), and the CMIS sandbox (`seed-cmis.ts`).
 * - Outside production: the demonstration data of the frontend (5
 *   cooperatives, one account per role with password Demo@2026, members,
 *   share capital, governance, production, finance, assets and compliance
 *   records), so every page has something to show.
 * - In production: the first System Administrator (`FIRST_ADMIN` below), who
 *   opens every other account.
 *
 * Runs only on an empty database: `npm run db:wipe` (backs up, then empties
 * it) or `npx prisma migrate reset` first.
 */
import 'dotenv/config';
import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { PasswordHasher } from '@nestjs/authentication';
import { Prisma, PrismaClient } from '../src/generated/prisma/client.js';
import { ROLE_IDS, type RoleId } from '../src/access/roles.js';
import { passwordProblem } from '../src/profile/dto/profile.dto.js';
import { seedCmisSandbox } from './seed-cmis.js';
import { createPool } from '../src/database/prisma.service.js';

const db = new PrismaClient({ adapter: new PrismaPg(createPool(process.env.DATABASE_URL!)) });
const production = process.env.NODE_ENV === 'production';
const COOP = 'abahuzamugambi';
const COOP_NAME = 'Abahuzamugambi Coffee Cooperative';
/** Reserved domain (RFC 6761): demo accounts can never be emailed by mistake. */
const DEMO_DOMAIN = 'demo.dcs.test';
const YEAR = new Date().getUTCFullYear();

type Row = Record<string, unknown>;
const fixture = <T = Record<string, Row[]>>(name: string): T =>
  JSON.parse(readFileSync(path.join(import.meta.dirname, 'seed-data', `${name}.json`), 'utf8')) as T;
const str = (value: unknown) => String(value ?? '');
const n = (value: unknown) => Number(value ?? 0);
const date = (value: string) => new Date(`${value.slice(0, 10)}T00:00:00.000Z`);
const at = (value: string) => new Date(value.length === 10 ? `${value}T08:00:00.000Z` : value);
const today = () => new Date().toISOString().slice(0, 10);
const sample = (by: string, when: string, cooperativeId = COOP) => ({
  cooperativeId,
  createdBy: by,
  updatedBy: by,
  createdAt: at(when),
  source: 'Sample data',
});

/** Sets a reference counter to the highest number seeded, so new references follow on. */
async function counter(key: string, value: number) {
  if (value > 0) await db.counter.upsert({ where: { key }, create: { key, value }, update: { value } });
}
const suffix = (ids: string[], prefix: string) =>
  Math.max(0, ...ids.filter((id) => id.startsWith(prefix)).map((id) => Number(id.slice(prefix.length)) || 0));

// ── Reference data ─────────────────────────────────────────────────────

async function reference() {
  const ref = fixture<{
    clusters: { id: number; name: string }[];
    clusterEnglish: Record<string, string>;
    valueChains: { id: number; name: string; clusterId: number; isic: string }[];
  }>('reference');
  const stamp = { updatedBy: 'RCA list', updatedAt: new Date('2025-01-10T08:00:00.000Z') };
  await db.catalogueCluster.createMany({
    data: ref.clusters.map((c) => ({ id: c.id, name: c.name, english: ref.clusterEnglish[String(c.id)] ?? '', ...stamp })),
  });
  await db.catalogueValueChain.createMany({ data: ref.valueChains.map((v) => ({ ...v, ...stamp })) });

  const production = fixture('production');
  await db.season.createMany({
    data: production.seasons!.map((s) => ({
      name: str(s['season']),
      code: str(s['code']) || 'A',
      type: str(s['type']) || 'Persistent',
      from: date(str(s['from'])),
      to: date(str(s['to'])),
      status: str(s['status']) === 'Open' ? 'Open' : 'Closed',
      updatedBy: 'Installation',
      updatedAt: new Date('2026-01-01T08:00:00.000Z'),
    })),
  });

  const installed = { updatedBy: 'Installation', updatedAt: new Date('2025-01-10T08:00:00.000Z') };
  await db.governanceRules.create({
    select: { id: true },
    data: { id: 1, termYears: 5, maxConsecutiveTerms: 2, termUpdatedBy: 'Installation', termUpdatedAt: installed.updatedAt },
  });
  await db.leaderCriterion.createMany({
    data: [
      'Member of the cooperative for at least 2 years',
      'All shares fully paid',
      'At least 18 years old',
      'Not an employee of the cooperative',
    ].map((text) => ({ text, required: true, appliesTo: 'both', ...installed })),
  });
}

// ── Production install: one System Administrator ───────────────────────

/**
 * The first System Administrator of the production install: they open every
 * other account. ADMIN_NAME and ADMIN_EMAIL can name someone else for another
 * install. The password is never kept in code or in a file: give it as
 * ADMIN_PASSWORD on the command line when seeding. It is a first password
 * only: the administrator must choose their own at first sign-in.
 */
export const FIRST_ADMIN = { name: 'Eric TUYISHIME', email: 'erictuyishime574@gmail.com' } as const;

async function administrator(hasher: PasswordHasher) {
  const name = process.env.ADMIN_NAME?.trim() || FIRST_ADMIN.name;
  const email = (process.env.ADMIN_EMAIL?.trim() || FIRST_ADMIN.email).toLowerCase();
  const password = process.env.ADMIN_PASSWORD ?? '';
  if (password.length < 8) {
    throw new Error('Give the first password of the System Administrator as ADMIN_PASSWORD (8+ characters) when seeding.');
  }
  const problem = passwordProblem(password);
  if (problem) {
    console.warn(
      `The first password lacks: ${problem.toLowerCase()}. It works for the first sign-in only; the administrator then chooses one that meets every rule.`,
    );
  }
  const account = await db.account.create({
    data: {
      username: email.split('@')[0]!,
      name,
      email,
      role: 'system-admin',
      unit: 'Rwanda Cooperative Agency',
      passwordHash: await hasher.hash(password),
      mustChangePassword: true,
    },
    select: { username: true, email: true },
  });
  console.log(`System Administrator: ${name} <${account.email}>, username ${account.username}.`);
}

// ── Demonstration data ─────────────────────────────────────────────────

type Demo = {
  people: Record<string, string> & { others: string[] };
  cooperativeMembers: string[];
  shareValue: number;
  demoUsers: Record<RoleId, { name: string; email: string; unit: string }>;
  demoPassword: string;
};

async function demo(hasher: PasswordHasher) {
  const d = fixture<Demo>('demo');
  const p = d.people;

  // Cooperatives
  await db.cooperative.createMany({
    data: [
      { id: COOP, name: COOP_NAME, sector: 'Maraba', district: 'Huye', province: 'Amajyepfo', memberPrefix: 'ABK', ref: 'RCA/0127/2012', tinNo: '102345678' },
      { id: 'koperative-twiyubake', name: 'Twiyubake Dairy Cooperative', sector: 'Nyagatare', district: 'Nyagatare', province: 'Iburasirazuba', memberPrefix: 'TWI' },
      { id: 'abakorerabushake-kivu', name: 'Abakorerabushake Kivu Fishers', sector: 'Gihundwe', district: 'Rusizi', province: 'Iburengerazuba', memberPrefix: 'AKF' },
      { id: 'agaseke-kigali', name: 'Agaseke Weavers Cooperative', sector: 'Kimironko', district: 'Gasabo', province: 'Umujyi wa Kigali', memberPrefix: 'AGW' },
      { id: 'rutongo-mining', name: 'Rutongo Artisanal Miners Cooperative', sector: 'Masoro', district: 'Rulindo', province: 'Amajyaruguru', memberPrefix: 'RAM' },
    ].map((coop) => ({ ...coop, shareValue: d.shareValue, source: 'Sample data' })),
  });

  // One account per role, opened along the access chain. Same password for all.
  // Emails are on the reserved `.test` domain, which can never receive mail:
  // the frontend's sample addresses include a real one (rca.gov.rw).
  const passwordHash = await hasher.hash(d.demoPassword);
  const demoEmail = (email: string) => `${email.split('@')[0]!.toLowerCase()}@${DEMO_DOMAIN}`;
  const creator = (role: RoleId): string | null =>
    role === 'system-admin'
      ? null
      : ['rca-staff', 'dco', 'dbe'].includes(role)
        ? 'system-admin'
        : role.startsWith('bod-')
          ? 'rca-staff'
          : 'bod-chairperson';
  const oversight = ['rca-staff', 'dco', 'dbe', 'system-admin'];
  await db.account.createMany({
    data: ROLE_IDS.map((role) => {
      const user = d.demoUsers[role];
      return {
        id: role,
        username: user.email.split('@')[0]!.toLowerCase(),
        name: user.name,
        email: demoEmail(user.email),
        role,
        cooperativeId: oversight.includes(role) ? null : COOP,
        unit: user.unit,
        createdById: creator(role),
        passwordHash,
      };
    }),
  });

  await membership(d);
  await governance(d);
  await productionRecords(d);
  await finance(d);
  await assets(d);
  await compliance();
}

async function membership(d: Demo) {
  const m = fixture('membership');
  const chair = d.people['chair']!;
  const members = m.members!.map((row, index) => {
    const youth = str(row['age']) === 'Youth';
    const birthYear = youth ? YEAR - 26 - (index % 8) : 1960 + index;
    const female = str(row['gender']) !== 'Male';
    const tail = String(4810025530 + index * 7919).padStart(10, '0').slice(0, 10);
    return {
      id: str(row['number']),
      ...sample(chair, str(row['joined'])),
      name: str(row['name']),
      nationalId: `1${birthYear}${female ? 7 : 8}${tail}`,
      gender: female ? 'Female' : 'Male',
      birthYear,
      joined: date(str(row['joined'])),
      shares: n(row['shares']),
      nida: str(row['nida']) === 'Verified' ? 'Verified' : 'Pending NIDA',
      status: str(row['status']) || 'Active',
    };
  });
  await db.member.createMany({ data: members });
  await counter('member:ABK', suffix(members.map((x) => x.id), 'ABK-'));

  const payments = m.contributions!.map((row) => {
    const paid = str(row['status']) === 'Paid';
    return {
      id: str(row['reference']),
      ...sample(str(row['member']), str(row['date'])),
      member: str(row['member']),
      amount: n(row['amount']),
      type: str(row['type']),
      method: str(row['method']),
      date: date(str(row['date'])),
      status: paid ? 'Paid' : 'Awaiting verification',
      verifiedBy: paid ? chair : '',
      verifiedOn: paid ? date(str(row['date'])) : null,
    };
  });
  await db.sharePayment.createMany({ data: payments });
  await counter('SC', suffix(payments.map((x) => x.id), 'SC-'));

  await db.sharePayout.createMany({
    data: m.payouts!.map((row, index) => ({
      id: `PAY-${str(row['date']).slice(0, 4)}-${String(index + 1).padStart(3, '0')}`,
      ...sample(chair, str(row['date'])),
      member: str(row['member']),
      reason: str(row['reason']),
      shares: 0,
      capital: n(row['capital']),
      profit: n(row['profit']),
      total: n(row['capital']) + n(row['profit']),
      date: date(str(row['date'])),
      status: str(row['status']) === 'Paid' ? 'Paid' : 'Calculated',
    })),
  });
  await counter('PAY-2026', m.payouts!.length);

  const certificates = m.certificates!.filter((row) => str(row['status']) === 'Issued');
  await db.memberDocument.createMany({
    data: certificates.map((row) => ({
      id: str(row['number']),
      ...sample(chair, str(row['issued'])),
      kind: 'share',
      member: str(row['member']),
      memberNumber: members.find((x) => x.name === str(row['member']))?.id ?? '',
      cooperative: COOP_NAME,
      shares: n(row['shares']),
      value: n(row['value']),
      issuedBy: chair,
      issuedByRole: 'BOD Chairperson',
      issuedOn: date(str(row['issued'])),
      chairperson: chair,
      secretary: d.people['secretary']!,
      status: 'Issued',
    })),
  });
  await counter('CERT-2026', suffix(m.certificates!.map((row) => str(row['number'])), 'CERT-2026-'));
}

async function governance(d: Demo) {
  const g = fixture('governance');
  const p = d.people;
  const roster = d.cooperativeMembers;

  // Meetings, with the meetings the sample minutes refer to.
  const extra: Row[] = [
    { id: 'GA-2026-01', title: 'Annual accounts', type: 'General Assembly', date: '2026-03-01', venue: 'Cooperative hall, Maraba', quorumRule: '2/3', status: 'Completed' },
    { id: 'BM-2026-11', title: 'Board meeting', type: 'Board meeting', date: '2026-11-02', venue: 'Board room', quorumRule: '1/2', status: 'Completed' },
    { id: 'BM-2026-12', title: 'Board meeting', type: 'Board meeting', date: '2026-11-19', venue: 'Board room', quorumRule: '1/2', status: 'Completed' },
  ];
  for (const row of [...g.meetings!, ...extra]) {
    const status = str(row['status']);
    const held = status === 'Completed';
    const board = str(row['type']) === 'Board meeting';
    const invited = board ? [p['chair']!, p['viceChair']!, p['secretary']!, p['advisor']!] : roster;
    const confirmed = Math.min(invited.length, Math.round(invited.length * 0.75));
    const present = held ? invited.slice(0, Math.max(Math.ceil(invited.length * 0.8), board ? 3 : 0)) : [];
    await db.meeting.create({
      data: {
        id: str(row['id']),
        ...sample(p['chair']!, str(row['date'])),
        title: str(row['title']),
        type: str(row['type']),
        date: date(str(row['date'])),
        time: '09:00',
        venue: str(row['venue']),
        quorumRule: str(row['quorumRule']),
        status,
        invitationsSentBy: p['chair']!,
        invitationsSentAt: at(str(row['date'])),
        present,
        attendanceVerifiedBy: held ? p['scChair']! : '',
        quorum: held ? 'Met' : status === 'Postponed' ? 'Not met' : 'Not yet held',
        quorumValidatedBy: held ? p['chair']! : '',
        statusReason: status === 'Postponed' ? 'Quorum could not be reached.' : '',
        invitees: {
          create: invited.map((name, index) => ({
            name,
            response: status === 'Postponed' ? 'Pending' : index < confirmed ? 'Accepted' : 'Pending',
          })),
        },
      },
    });
  }
  const meetingIds = [...g.meetings!, ...extra].map((row) => str(row['id']));
  await counter('GA-2026', suffix(meetingIds, 'GA-2026-'));
  await counter('BM-2026', suffix(meetingIds, 'BM-2026-'));

  for (const [index, row] of g.minutes!.entries()) {
    const [meetingId = '', meetingTitle = ''] = str(row['meeting']).split(' · ');
    const status = str(row['status']);
    await db.minutes.create({
      data: {
        id: `MIN-${meetingId}`,
        ...sample(str(row['takenBy']), str(row['updated'])),
        meetingId,
        meetingTitle,
        summary: `Discussion and decisions of the ${meetingTitle.toLowerCase()}.`,
        resolutions: Array.from({ length: n(row['resolutions']) }, (_, k) => `Resolution ${k + 1} (sample)`),
        audience: meetingId.startsWith('BM') ? 'Board of Directors' : 'All members',
        status,
        takenBy: str(row['takenBy']),
        reviewedBy: str(row['reviewedBy']),
        validatedBy: status === 'Validated' ? p['chair']! : '',
        validatedAt: status === 'Validated' ? at(`${str(row['updated'])}T12:00:00.000Z`) : null,
        actionItems:
          index === 0
            ? {
                create: [
                  {
                    position: 0,
                    task: 'Request quotations for the washing station',
                    owner: p['manager']!,
                    due: date('2026-10-15'),
                    done: true,
                    doneBy: p['manager']!,
                    doneAt: at('2026-10-12T09:00:00.000Z'),
                  },
                ],
              }
            : undefined,
      },
    });
  }

  await db.announcement.createMany({
    data: g.announcements!.map((row, index) => ({
      id: `ANN-${str(row['published']).slice(0, 4)}-S${String(index + 1).padStart(2, '0')}`,
      ...sample(str(row['author']), str(row['published'])),
      title: str(row['title']),
      body: `${str(row['title'])}. Details are available at the cooperative office.`,
      audience: str(row['audience']) === 'Members' ? 'Members' : 'All',
      status: 'Published',
      publishOn: date(str(row['published'])),
      expiresOn: date(str(row['expires'])),
      publishedBy: str(row['author']),
    })),
  });

  const POSITIONS: Record<string, string[]> = {
    'Board of Directors': ['Chairperson', 'Vice-Chairperson', 'Secretary', 'Advisor'],
    'Supervisory Committee': ['Chairperson', 'Vice-Chairperson', 'Secretary'],
  };
  for (const row of g.elections!) {
    const id = str(row['id']);
    const closed = str(row['status']) === 'Closed';
    const type = str(row['type']) === 'BOD' ? 'Board of Directors' : 'Supervisory Committee';
    const results = g.voteResults!.filter((result) => result['election'] === id);
    const positions = results.length
      ? [...new Set(results.map((result) => str(result['position']).replace(/^SC /, '')))]
      : closed && str(row['positions']) !== 'All board positions'
        ? [str(row['positions'])]
        : POSITIONS[type]!;
    await db.election.create({
      data: {
        id,
        ...sample(p['chair']!, str(row['date'])),
        title: str(row['title']),
        type,
        positions,
        votingDay: date(str(row['date'])),
        // Past elections: voting closed and the results were published.
        status: closed ? 'Results published' : 'Planning',
        eligible: n(row['eligible']),
        publishedBy: closed ? p['chair']! : '',
        ...(closed
          ? { closedBy: p['chair']!, resultsPublishedBy: p['chair']!, resultsPublishedAt: date(str(row['date'])) }
          : {}),
        candidates: {
          create: results.map((result, index) => ({
            id: `${id}-C${index + 1}`,
            seq: index + 1,
            name: str(result['candidate']),
            position: str(result['position']).replace(/^SC /, ''),
            status: 'Approved',
            addedBy: p['secretary']!,
            reviewedBy: 'RCA',
            votes: n(result['votes']),
          })),
        },
      },
    });
  }
  await counter('EL-2026', suffix(g.elections!.map((row) => str(row['id'])), 'EL-2026-'));
}

async function productionRecords(d: Demo) {
  const pr = fixture('production');
  const p = d.people;
  const chains = await db.catalogueValueChain.findMany({ include: { cluster: true } });
  const chainOf = (name: string) => chains.find((chain) => chain.name === name);

  // Crop categories and crops of the national catalogue, from the sample products.
  const stamp = { updatedBy: 'RCA list', updatedAt: new Date('2025-01-10T08:00:00.000Z') };
  for (const row of pr.products!) {
    const chain = chainOf(str(row['valueChain']));
    if (!chain) continue;
    const category =
      (await db.cropCategory.findFirst({ where: { valueChainId: chain.id, name: str(row['category']) } })) ??
      (await db.cropCategory.create({ data: { valueChainId: chain.id, name: str(row['category']), ...stamp } }));
    await db.crop.create({
      data: { categoryId: category.id, name: str(row['product']), variety: str(row['variety']), unit: str(row['unit']) || 'kg', ...stamp },
    });
  }

  // The demo cooperative's value chains: registered with RCA, and one added at the Board's request.
  for (const [name, status, when] of [
    ['Ikawa', 'Registered', '2021-04-30'],
    ['Ibishyimbo, Soya, amashaza', 'Approved', '2025-08-12'],
  ] as const) {
    const chain = chainOf(name);
    if (!chain) continue;
    await db.coopValueChain.create({
      data: {
        id: `VC-${COOP}-${chain.id}`,
        ...sample('RCA', when),
        source: status === 'Registered' ? 'Imported from CMIS' : 'Sample data',
        valueChainId: chain.id,
        valueChain: chain.name,
        clusterId: chain.clusterId,
        cluster: chain.cluster.name,
        isic: chain.isic,
        status,
        reason: status === 'Approved' ? 'Beans are intercropped with the coffee.' : '',
        requestedBy: status === 'Approved' ? p['chair']! : '',
        reviewedBy: 'RCA',
      },
    });
  }

  const products = pr.products!.map((row, index) => ({
    id: `PRD-${String(index + 1).padStart(3, '0')}`,
    ...sample(p['chair']!, '2026-01-10'),
    valueChain: str(row['valueChain']),
    category: str(row['category']),
    name: str(row['product']),
    variety: str(row['variety']),
    unit: str(row['unit']) || 'kg',
    status: 'Active',
  }));
  await db.product.createMany({ data: products });
  await counter('PRD', products.length);
  const productId = (name: string) => products.find((x) => x.name === name)?.id ?? products[0]!.id;

  const plans = pr.plans!.map((row) => ({
    id: str(row['id']),
    ...sample(str(row['member']), '2026-09-05'),
    member: str(row['member']),
    season: str(row['season']),
    productId: productId(str(row['product'])),
    product: str(row['product']),
    valueChain: str(row['valueChain']),
    area: n(row['area']),
    planned: n(row['planned']),
    status: str(row['status']),
    reviewedBy: str(row['status']) === 'Validated' ? p['chair']! : '',
  }));
  await db.plan.createMany({ data: plans });

  await db.harvest.createMany({
    data: pr.harvests!.map((row) => ({
      id: str(row['id']),
      ...sample(str(row['member']), str(row['date'])),
      member: str(row['member']),
      planId: plans.find((plan) => plan.member === row['member'] && plan.status === 'Validated')?.id ?? '',
      productId: productId(str(row['product'])),
      product: str(row['product']),
      date: date(str(row['date'])),
      batch: str(row['batch']),
      grade: str(row['grade']),
      quantity: n(row['quantity']),
      loss: n(row['loss']),
      net: n(row['net']),
      status: str(row['status']),
      reviewedBy: str(row['status']) === 'Validated' ? p['chair']! : '',
    })),
  });

  await db.sale.createMany({
    data: pr.sales!.map((row) => ({
      id: str(row['id']),
      ...sample(str(row['member']), str(row['date'])),
      member: str(row['member']),
      productId: productId('Arabica red cherries'),
      product: 'Arabica red cherries',
      date: date(str(row['date'])),
      buyer: str(row['buyer']),
      quantity: n(row['quantity']),
      price: n(row['price']),
      amount: n(row['amount']),
      payment: str(row['payment']),
      status: str(row['status']),
      reviewedBy: str(row['status']) === 'Validated' ? p['chair']! : '',
    })),
  });
}

async function finance(d: Demo) {
  const f = fixture('finance');
  const p = d.people;
  const accounts = f.bankAccounts!.map((row, index) => ({
    id: `ACC-${index + 1}`,
    ...sample(p['chair']!, '2024-01-15'),
    bank: str(row['bank']),
    accountName: `${COOP_NAME} · ${str(row['purpose'])}`,
    number: index === 0 ? '000400582130021' : '441000917307',
    purpose: str(row['purpose']),
    openingDate: date('2026-01-01'),
    signatories: [p['chair']!, p['secretary']!],
    status: 'Active',
    target: n(row['balance']),
  }));
  const accountFor = (purpose: string) => accounts.find((a) => a.purpose === purpose)?.id ?? accounts[0]!.id;
  const transactions = f.transactions!.map((row) => {
    const type = str(row['type']);
    return {
      id: str(row['reference']),
      ...sample(str(row['recordedBy']) || p['manager']!, str(row['date'])),
      accountId: accountFor(str(row['account'])),
      type,
      direction: type === 'Income' ? 1 : -1,
      category: str(row['category']),
      description: str(row['description']),
      party: str(row['party']),
      amount: n(row['amount']),
      date: date(str(row['date'])),
      method: 'Bank transfer',
      status: str(row['status']),
      recordedBy: str(row['recordedBy']) || p['manager']!,
      validatedBy: str(row['status']) === 'Validated' ? p['chair']! : '',
    };
  });
  // Opening balances chosen so today's balances match the sample bank balances.
  for (const { target, ...account } of accounts) {
    const movement = transactions
      .filter((t) => t.accountId === account.id && t.status === 'Validated')
      .reduce((sum, t) => sum + t.direction * t.amount, 0);
    await db.bankAccount.create({ data: { ...account, openingBalance: target - movement } });
  }
  await db.transaction.createMany({ data: transactions });
  await counter('TR-2026', suffix(transactions.map((t) => t.id), 'TR-2026-'));

  const quarter = (period: string) =>
    period.includes('Q3') ? ['2026-07-01', '2026-09-30'] : period.includes('Q4') ? ['2026-10-01', today()] : ['2026-01-01', today()];
  await db.profitStatement.createMany({
    data: f.profits!.map((row, index) => {
      const [from, to] = quarter(str(row['period']));
      const validated = str(row['status']) === 'Validated';
      return {
        id: `PRF-2026-${String(index + 1).padStart(3, '0')}`,
        ...sample(p['accountant']!, to!),
        period: str(row['period']),
        from: date(from!),
        to: date(to!),
        income: n(row['income']),
        expenses: n(row['expenses']),
        profit: n(row['profit']),
        status: validated ? 'Validated' : 'Pending validation',
        calculatedBy: p['accountant']!,
        validatedBy: validated ? p['chair']! : '',
      };
    }),
  });
  await counter('PRF-2026', f.profits!.length);

  await db.balanceSheet.create({
    data: {
      id: 'BS-2026-001',
      ...sample(p['accountant']!, '2026-10-05'),
      asOf: date('2026-09-30'),
      lines: f.balanceSheet!.map((row) => ({ section: str(row['section']), item: str(row['item']), amount: n(row['amount']) })) as Prisma.InputJsonValue,
      status: 'Validated',
      recordedBy: p['accountant']!,
      validatedBy: p['chair']!,
    },
  });
  await counter('BS-2026', 1);

  await db.ledgerEntry.createMany({
    data: f.ledger!.map((row, index) => {
      const opening = index === 0;
      return {
        id: `LG-2026-${String(index + 1).padStart(4, '0')}`,
        ...sample(p['cashier']!, str(row['date'])),
        date: date(str(row['date'])),
        entry: str(row['entry']),
        debit: opening ? n(row['balance']) : n(row['debit']),
        credit: n(row['credit']),
        status: 'Validated',
        recordedBy: p['cashier']!,
        validatedBy: p['chair']!,
      };
    }),
  });
  await counter('LG-2026', f.ledger!.length);
}

async function assets(d: Demo) {
  const a = fixture<Record<string, Row[]> & { loanPlanTitle: string }>('assets');
  const p = d.people;
  const charges = new Map(a.depreciation!.map((row) => [str(row['asset']), row]));
  for (const row of a.assets!) {
    const cost = n(row['cost']);
    const book = n(row['bookValue']);
    const acquired = str(row['acquired']);
    const sampleRow = charges.get(str(row['asset']));
    const years = Math.max(1, YEAR - Number(acquired.slice(0, 4)));
    const rate = sampleRow ? Number(str(sampleRow['rate']).replace('%', '')) : Math.round(((cost - book) / cost / years) * 10_000) / 100;
    const created = await db.asset.create({
      data: {
        id: str(row['tag']),
        ...sample(p['manager']!, acquired),
        name: str(row['asset']),
        category: str(row['category']),
        acquired: date(acquired),
        custodian: str(row['custodian']),
        cost,
        method: 'Straight line',
        rate,
        status: str(row['status']) === 'Inactive' ? 'Inactive' : 'Active',
      },
    });
    // Yearly charges back from this year, so the book value matches the register.
    let remaining = Math.round((cost - book) * 100) / 100;
    const rows: { year: number; charge: number }[] = [];
    for (let year = YEAR; remaining > 0 && year >= Number(acquired.slice(0, 4)); year--) {
      const yearly = year === YEAR && sampleRow ? n(sampleRow['charge']) : Math.round((cost * rate) / 100);
      const charge = year === Number(acquired.slice(0, 4)) ? remaining : Math.min(remaining, yearly || remaining);
      rows.push({ year, charge });
      remaining = Math.round((remaining - charge) * 100) / 100;
    }
    // Oldest year first, so each row's book value follows the previous one.
    let after = cost;
    for (const entry of rows.reverse()) {
      after = Math.round((after - entry.charge) * 100) / 100;
      await db.depreciation.create({
        data: {
          cooperativeId: COOP,
          assetId: created.id,
          year: entry.year,
          method: 'Straight line',
          rate,
          charge: entry.charge,
          bookValue: after,
          recordedBy: p['accountant']!,
          recordedAt: at(`${entry.year}-12-31`),
        },
      });
    }
  }
  await counter('AS', suffix(a.assets!.map((row) => str(row['tag'])), 'AS-'));

  for (const row of a.liabilities!) {
    const reference = str(row['reference']);
    const principal = n(row['principal']);
    const outstanding = n(row['outstanding']);
    const rate = Number(str(row['rate']).replace('%', '')) || 0;
    const loan = reference.startsWith('LN');
    const maturity = str(row['maturity']);
    const installments: Prisma.LoanInstallmentCreateWithoutLiabilityInput[] = [];
    if (reference === 'LN-2024-01') {
      // 24 monthly installments; the sample shows 9 and 10 paid, 11 due.
      for (let k = 1; k <= 24; k++) {
        // Installment k falls on the last day of month k of 2026 (9 → 30 September).
        const due = new Date(Date.UTC(2026, k, 0));
        const paid = k <= 10;
        const planRow = a.loanPlan!.find((r) => str(r['installment']).startsWith(`${k} of`));
        installments.push({
          number: k,
          of: 24,
          due: date(due.toISOString()),
          amount: 1_375_000,
          principal: 1_250_000,
          interest: 125_000,
          status: paid ? 'Paid' : 'Due',
          paidOn: paid ? date(due.toISOString()) : null,
          proof: paid ? (str(planRow?.['proof']) || `BK-TRF-${80000 + k}`) : Prisma.DbNull,
          markedBy: paid ? p['accountant']! : '',
        });
      }
    } else if (outstanding < principal) {
      const done = principal - outstanding;
      installments.push(
        { number: 1, of: 2, due: date(maturity), amount: done, principal: done, interest: 0, status: 'Paid', paidOn: date('2026-11-01'), proof: 'Cash receipt', markedBy: p['cashier']! },
        { number: 2, of: 2, due: date(maturity), amount: outstanding, principal: outstanding, interest: 0, status: 'Due' },
      );
    }
    await db.liability.create({
      data: {
        id: reference,
        ...sample(p['accountant']!, `${reference.slice(3, 7)}-01-15`),
        party: str(row['party']),
        direction: str(row['direction']),
        kind: loan ? 'Loan' : str(row['party']).startsWith('Member') ? 'Member' : 'Supplier',
        principal,
        rate,
        startDate: date(loan ? '2025-12-31' : `${reference.slice(3, 7)}-06-01`),
        maturity: date(maturity),
        status: 'Active',
        installments: { create: installments },
      },
    });
  }
}

async function compliance() {
  const c = fixture<{
    cases: Row[];
    reviews: Row[];
    gaItems: Row[];
    actions: Row[];
  }>('compliance');
  const json = (value: unknown) => (value === undefined ? Prisma.DbNull : (value as Prisma.InputJsonValue));
  for (const row of c.cases) {
    await db.complianceCase.create({
      data: {
        ref: str(row['ref']),
        kind: str(row['kind']),
        title: str(row['title']),
        cooperativeId: COOP,
        cooperative: str(row['cooperative']) || COOP_NAME,
        origin: str(row['origin']),
        requester: str(row['requester']),
        requesterRole: str(row['requesterRole']),
        urgency: str(row['urgency']) || 'Normal',
        requestedOn: date(str(row['requestedOn'])),
        description: str(row['description']),
        stage: n(row['stage']),
        status: str(row['status']),
        category: (row['category'] as string) ?? null,
        scope: (row['scope'] as string) ?? null,
        period: (row['period'] as string) ?? null,
        lead: (row['lead'] as string) ?? null,
        team: (row['team'] as string) ?? null,
        schedule: (row['schedule'] as string) ?? null,
        location: (row['location'] as string) ?? null,
        conflictCheck: (row['conflictCheck'] as string) ?? null,
        records: json(row['records']),
        checklist: json(row['checklist']),
        findings: json(row['findings']),
        report: json(row['report']),
        responses: json(row['responses']),
        closedReason: (row['closedReason'] as string) ?? null,
        decision: (row['decision'] as string) ?? null,
        dispute: json(row['dispute']),
      },
    });
  }
  const refs = c.cases.map((row) => str(row['ref']));
  for (const prefix of ['AUD-2026-', 'INS-2026-', 'ARB-2026-']) await counter(prefix.slice(0, -1), suffix(refs, prefix));

  await db.externalReview.createMany({
    data: c.reviews.map((row) => ({
      ref: str(row['ref']),
      caseRef: str(row['caseRef']),
      cooperativeId: COOP,
      finding: str(row['finding']),
      requestedBy: str(row['requestedBy']),
      requestedOn: date(str(row['requestedOn'])),
      reason: str(row['reason']),
      files: n(row['files']),
      stage: n(row['stage']),
      officer: (row['officer'] as string) ?? null,
      reportSummary: (row['reportSummary'] as string) ?? null,
    })),
  });
  await counter('RCA-REF-2026', suffix(c.reviews.map((row) => str(row['ref'])), 'RCA-REF-2026-'));

  await db.gaItem.createMany({
    data: c.gaItems.map((row) => ({
      caseRef: str(row['caseRef']),
      cooperativeId: COOP,
      agendaItem: str(row['agendaItem']),
      meetingDate: date(str(row['meetingDate'])),
      resolution: str(row['resolution']),
      decision: str(row['decision']),
      papers: (row['papers'] as string[]) ?? [],
      quorum: (row['quorum'] as string) ?? null,
      recordedBy: (row['recordedBy'] as string) ?? null,
      note: (row['note'] as string) ?? null,
    })),
  });

  await db.correctiveAction.createMany({
    data: c.actions.map((row) => ({
      ref: str(row['ref']),
      caseRef: str(row['caseRef']),
      cooperativeId: COOP,
      action: str(row['action']),
      owner: str(row['owner']),
      ownerRole: str(row['ownerRole']),
      due: date(str(row['due'])),
      evidence: str(row['evidence']),
      verification: str(row['verification']),
      status: str(row['status']),
      progressNote: (row['progressNote'] as string) ?? null,
      returnReason: (row['returnReason'] as string) ?? null,
      verifiedBy: (row['verifiedBy'] as string) ?? null,
    })),
  });
  await counter('ACT-2026', suffix(c.actions.map((row) => str(row['ref'])), 'ACT-2026-'));
}

// ── Run ────────────────────────────────────────────────────────────────

async function main() {
  if ((await db.catalogueCluster.count()) > 0) {
    console.log('The database already has data: nothing seeded. Run `npx prisma migrate reset` to start over.');
    return;
  }
  const hasher = new PasswordHasher();
  await reference();
  console.log('Seeded the reference data (clusters, value chains, seasons, governance rules).');
  const sandbox = await seedCmisSandbox(db);
  console.log(`Seeded the CMIS sandbox: ${sandbox.cooperatives} cooperatives, ${sandbox.people} people.`);
  if (production) {
    await administrator(hasher);
    console.log('Seeded the System Administrator.');
  } else {
    await demo(hasher);
    console.log('Seeded the demonstration data. Every sample account uses the password Demo@2026.');
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
