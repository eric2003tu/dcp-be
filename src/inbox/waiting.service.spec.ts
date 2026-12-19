import 'dotenv/config';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { ModulesContainer } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { AccessService } from '../access/access.service.js';
import { PERMISSION_KEYS } from '../access/permission.decorator.js';
import { NoticesService } from '../accounts/notices.service.js';
import { AppModule } from '../app.module.js';
import type { PrismaService } from '../database/prisma.service.js';
import { SOURCES } from './sources/index.js';
import type { Person } from './waiting.js';
import { WaitingService } from './waiting.service.js';

const COOP = 'koperative-twisungane';
const person = (role: Person['role'], group: Person['group'], more: Partial<Person> = {}): Person => ({
  id: `acc-${role}`,
  name: 'Alice Mukamana',
  role,
  group,
  cooperativeId: COOP,
  scope: [COOP],
  ...more,
});
const chair = person('bod-chairperson', 'Board of Directors');

type Query = { where: Record<string, unknown>; take?: number };
/** A database whose tables hold `rows`; it keeps the filters it was asked for. */
function setup(rows: Record<string, unknown[]>) {
  const asked: Record<string, Query['where'][]> = {};
  const table = (name: string) => ({
    findMany: ({ where, take }: Query) => {
      (asked[name] ??= []).push(where);
      return Promise.resolve((rows[name] ?? []).slice(0, take));
    },
    count: ({ where }: Query) => {
      (asked[name] ??= []).push(where);
      return Promise.resolve((rows[name] ?? []).length);
    },
    findUniqueOrThrow: () => Promise.resolve({ expenseLimit: 100_000 }),
  });
  const db = new Proxy({}, { get: (_, name: string) => table(name) }) as unknown as PrismaService;
  // The published matrix: no change of the administrator is loaded.
  const access = new AccessService(db);
  return { asked, service: new WaitingService(db, access, new NoticesService(access)) };
}

const harvest = (id: string, at: string) => ({ id, product: 'Maize', net: 1200, member: 'Jeanne Uwase', updatedAt: new Date(at) });
const member = (id: string) => ({ id, name: `Member ${id}`, updatedBy: 'Paul Habimana', createdBy: 'Paul Habimana', updatedAt: new Date('2026-12-10T08:00:00Z') });

describe('what waits for a person', () => {
  it('lists the approvals of every module, what waited longest first', async () => {
    const { service } = setup({
      harvest: [harvest('HB-1', '2026-12-10T08:00:00Z'), harvest('HB-2', '2026-12-05T08:00:00Z')],
      transfer: [{ id: 'TRF-1', reason: 'Seeds', requestedBy: 'Eric', amount: 50_000, updatedAt: new Date('2026-12-07T08:00:00Z') }],
    });
    const items = await service.approvals(chair);
    expect(items.map((item) => item.id)).toEqual(['harvests:HB-2', 'transfers:TRF-1', 'harvests:HB-1']);
    expect(items[1]).toMatchObject({
      module: 'finance',
      amount: 50_000,
      from: 'Eric',
      asDeputy: false,
      privilege: 'finance.transfer.approve',
      decision: { method: 'POST', path: '/finance/transfers/TRF-1/decision', field: 'decision', decisions: ['approve', 'reject'] },
    });
    expect((await service.approvals(chair, 'finance')).map((item) => item.id)).toEqual(['transfers:TRF-1']);
  });

  it("never asks for one's own records, nor for another cooperative's", async () => {
    const { service, asked } = setup({});
    await service.approvals(chair);
    expect(asked['harvest']).toEqual([expect.objectContaining({ cooperativeId: { in: [COOP] }, member: { not: chair.name } })]);
    expect(asked['transfer']).toEqual([expect.objectContaining({ requestedBy: { not: chair.name } })]);
  });

  it('marks what a deputy only does in the absence of the leader, and leaves their bell alone', async () => {
    const rows = { transfer: [{ id: 'TRF-1', reason: 'Seeds', requestedBy: 'Eric', amount: 1, updatedAt: new Date('2026-12-07T08:00:00Z') }] };
    const vice = person('bod-vice-chairperson', 'Board of Directors');
    const { service, asked } = setup(rows);
    expect(await service.approvals(vice)).toEqual([expect.objectContaining({ id: 'transfers:TRF-1', asDeputy: true })]);
    // The Chair's own decisions on elections are not a stand-in's.
    expect(asked['electionPlan'] ?? []).not.toContainEqual(expect.objectContaining({ status: 'Pending' }));
    expect((await service.lines(vice)).map((line) => line.id)).not.toContain('transfers:TRF-1');
  });

  it('shows new members as one list, as they are decided', async () => {
    const { service } = setup({ member: ['ABK-1', 'ABK-2', 'ABK-3', 'ABK-4'].map(member) });
    const [item] = (await service.approvals(chair)).filter((entry) => entry.id.startsWith('members:'));
    expect(item).toMatchObject({ title: '4 new members: Member ABK-1, Member ABK-2, Member ABK-3 and 1 more', decision: { path: '/membership/members/steps', field: 'step' } });
  });

  it('announces a few records one by one, and many as one line', async () => {
    const few = setup({ harvest: [harvest('HB-1', '2026-12-10T08:00:00Z')] });
    expect(await few.service.lines(chair)).toEqual([expect.objectContaining({ id: 'harvests:HB-1', title: 'Harvest to validate: Maize, 1,200 kg', count: 1 })]);
    const many = setup({ harvest: [1, 2, 3, 4].map((day) => harvest(`HB-${day}`, `2026-12-0${day}T08:00:00Z`)) });
    // Dated by the newest, so the line is unread again when one more arrives.
    expect(await many.service.lines(chair)).toEqual([expect.objectContaining({ id: 'harvests:all', title: 'Harvests to validate', count: 4, at: new Date('2026-12-04T08:00:00Z') })]);
  });

  it('asks the Committee for audits and RCA for disputes', async () => {
    const committee = setup({});
    await committee.service.approvals(person('sc-chairperson', 'Supervisory Committee'));
    expect(committee.asked['complianceCase']).toContainEqual(expect.objectContaining({ stage: 0, kind: { in: ['audit', 'inspection'] } }));
    const rca = setup({});
    await rca.service.approvals(person('rca-staff', 'Oversight', { cooperativeId: '', scope: 'all' }));
    expect(rca.asked['complianceCase']).toContainEqual(expect.objectContaining({ stage: 0, kind: { in: ['arbitration'] } }));
  });

  it('counts only what there is', async () => {
    const { service } = setup({ harvest: [harvest('HB-1', '2026-12-10T08:00:00Z')] });
    expect(await service.counts(chair)).toEqual([{ key: 'harvests', label: 'Harvests to validate', detail: 'Harvest batches recorded by members', href: '/production/harvests', count: 1 }]);
  });
});

describe('the sources', () => {
  it('have their own key', () => {
    const keys = SOURCES.map((item) => item.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('lead to a route of the API that their privilege opens', async () => {
    const app = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const routes = [...app.get(ModulesContainer, { strict: false }).values()]
      .flatMap((module) => [...module.controllers.values()])
      .flatMap(({ metatype }) => {
        const base = [Reflect.getMetadata(PATH_METADATA, metatype as object) as string | string[]].flat()[0] ?? '';
        const proto = (metatype as { prototype: Record<string, object> }).prototype;
        return Object.getOwnPropertyNames(proto)
          .filter((name) => Reflect.hasMetadata(METHOD_METADATA, proto[name]!))
          .map((name) => ({
            method: RequestMethod[Reflect.getMetadata(METHOD_METADATA, proto[name]!) as number],
            path: `/${base}/${[Reflect.getMetadata(PATH_METADATA, proto[name]!) as string | string[]].flat()[0]}`.replace(/\/+/g, '/').replace(/\/$/, ''),
            keys: (Reflect.getMetadata(PERMISSION_KEYS, proto[name]!) as string[] | undefined) ?? [],
          }));
      });
    const opens = (method: string, path: string) =>
      routes.find((route) => route.method === method && new RegExp(`^${route.path.replace(/:\w+/g, '[^/]+')}$`).test(path));
    const wrong = SOURCES.flatMap(({ key, permission, decide }) =>
      (decide?.decisions ?? []).flatMap((decision) => {
        const path = decide!.path({ ref: 'REF-1', of: 'OF-1', title: '', from: '', at: new Date() }).replace('{decision}', decision);
        const route = opens(decide!.method ?? 'POST', path);
        return route?.keys.includes(permission) ? [] : [`${key}: ${path} ${route ? `needs ${route.keys.join(' or ')}` : 'does not exist'}`];
      }),
    );
    expect(wrong).toEqual([]);
  }, 60_000);
});
