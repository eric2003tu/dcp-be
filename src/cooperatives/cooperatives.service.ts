import { Injectable } from '@nestjs/common';
import { TokenService } from '@nestjs/authentication';
import { PasswordHasher } from '@nestjs/authentication';
import { randomBytes, randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service.js';
import { lockRow, nextValues } from '../database/tx.js';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import { Notifier } from '../notifications/notifier.service.js';
import { RuleException } from '../common/rule.exception.js';
import { day, daysBetween, iso, today } from '../common/dates.js';
import { num } from '../common/money.js';
import { scopeWhere } from '../common/actor.js';
import type { Prisma, Cooperative } from '../generated/prisma/client.js';
import { clusterName, findCluster, findValueChains } from '../reference/value-chains.js';
import { ageGroup, categoriesOf, memberCounter, memberNumber } from '../membership/member-fields.js';
import { CmisClient } from './cmis/cmis.client.js';
import { summarize, verifyCmisRecord } from './cmis/cmis.verify.js';
import type { CmisCooperative } from './cmis/cmis.parser.js';
import type { CooperativeDto, PortfolioItemDto } from './dto/cooperatives.dto.js';

const MODULE = 'Cooperative registry';
const DONE_CASE = 'Closed';
/** Archived (deleted) cooperatives are left out of every list. */
const LIVE = { archivedAt: null };

const titleCase = (value: string) =>
  value.toLowerCase().replace(/(^|[\s-])\p{L}/gu, (letter) => letter.toUpperCase());

/** "Twiyubake Dairy Cooperative" → "TWI": prefix of membership numbers. */
export const memberPrefixFor = (name: string) =>
  (name.replace(/[^A-Za-z]/g, '').slice(0, 3) || 'COO').toUpperCase();

/** Keeps membership numbers globally unique when CMIS cooperatives share initials. */
const cmisMemberPrefixFor = (name: string, ref: string) => {
  const referenceCode = /^RCA\/(\d{4})\//i.exec(ref)?.[1] ?? ref.replace(/[^a-z0-9]/gi, '').slice(-4).toUpperCase();
  return `${memberPrefixFor(name)}${referenceCode}`;
};

@Injectable()
export class CooperativesService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
    private readonly cmis: CmisClient,
    private readonly tokens: TokenService,
    private readonly notifier: Notifier,
    private readonly hasher: PasswordHasher,
  ) {}

  toDto(row: Cooperative): CooperativeDto {
    return {
      id: row.id,
      name: row.name,
      sector: row.sector,
      district: row.district,
      province: row.province,
      ref: row.ref ?? '',
      tinNo: row.tinNo ?? '',
      shareValue: num(row.shareValue),
      registeredAt: iso(row.registeredAt),
      source: row.source,
    };
  }

  /** Cooperatives in the signed-in person's scope (pickers, filters). */
  async list() {
    const actor = await this.actors.current();
    const rows = await this.db.cooperative.findMany({
      where: { ...LIVE, ...(actor.scope === 'all' ? {} : { id: { in: actor.scope } }) },
      orderBy: { name: 'asc' },
    });
    return rows.map((row) => this.toDto(row));
  }

  async get(id: string) {
    const actor = await this.actors.current();
    if (actor.scope !== 'all' && !actor.scope.includes(id)) throw RuleException.notFound('Cooperative not found.');
    const row = await this.db.cooperative.findUnique({ where: { id } });
    if (!row || row.archivedAt) throw RuleException.notFound('Cooperative not found.');
    return this.toDto(row);
  }

  /** Cooperatives registered in DCS from CMIS, with their CMIS record. */
  async registry() {
    await this.actors.authorize('cooperatives.registry.view');
    const rows = await this.db.cooperative.findMany({ where: LIVE, orderBy: { name: 'asc' } });
    const openers = new Map(
      (
        await this.db.account.findMany({
          where: { id: { in: rows.map((row) => row.registeredById).filter((id): id is string => !!id) } },
          select: { id: true, name: true },
        })
      ).map((account) => [account.id, account.name]),
    );
    return rows.map((row) => ({
      ...this.toDto(row),
      cmis: (row.cmis as Record<string, unknown> | null) ?? null,
      registeredBy: row.registeredById ? (openers.get(row.registeredById) ?? '') : '',
      acceptedWarnings: row.acceptedWarnings,
    }));
  }

  async cmisInfo() {
    return { demo: this.cmis.isDemo(), references: await this.cmis.demoReferences() };
  }

  /** Seeded CMIS registry, with DCS sync status for the import screen. */
  async cmisRegistry() {
    await this.actors.authorize('cooperatives.cmis.retrieve');
    const entries = await this.cmis.registry();
    const registered = await this.db.cooperative.findMany({
      where: { ref: { in: entries.map((entry) => entry.cooperative.applicationRefNo ?? '') } },
      select: { ref: true, cmisSyncedAt: true, _count: { select: { accounts: true } } },
    });
    const byRef = new Map(registered.map((row) => [row.ref, row]));
    return entries.map(({ cooperative, people }) => {
      const saved = byRef.get(cooperative.applicationRefNo ?? null);
      return {
        cooperative,
        memberCount: people.filter((person) => person.isMember).length,
        peopleCount: people.length,
        synced: Boolean(saved?.cmisSyncedAt),
        syncedAt: saved?.cmisSyncedAt?.toISOString() ?? null,
        accountCount: saved?._count.accounts ?? 0,
      };
    });
  }

  /** Sync one sandbox cooperative and its people; safe to repeat. */
  async syncCmis(query: string) {
    const actor = await this.actors.authorize('cooperatives.cmis.register');
    const item = (await this.cmis.registry()).find(({ cooperative }) =>
      cooperative.applicationRefNo?.replace(/\s/g, '').toUpperCase() === query.replace(/\s/g, '').toUpperCase(),
    );
    if (!item) throw RuleException.notFound('CMIS has no cooperative with that Application Ref. No.');
    return this.syncCmisItem(actor, item);
  }

  /** Sync every cooperative independently and return a result for each row. */
  async syncAllCmis() {
    const actor = await this.actors.authorize('cooperatives.cmis.register');
    const entries = await this.cmis.registry();
    const results = [];
    for (const item of entries) {
      try {
        results.push({ ref: item.cooperative.applicationRefNo, ...(await this.syncCmisItem(actor, item)) });
      } catch (error) {
        results.push({ ref: item.cooperative.applicationRefNo, status: 'failed', message: error instanceof Error ? error.message : 'Sync failed.' });
      }
    }
    return { total: results.length, synced: results.filter((row) => row.status === 'synced').length, failed: results.filter((row) => row.status === 'failed').length, results };
  }

  private async syncCmisItem(actor: Awaited<ReturnType<ActorService['authorize']>>, item: Awaited<ReturnType<CmisClient['registry']>>[number]) {
    const cmis = item.cooperative;
    const existing = await this.db.cooperative.findFirst({ where: { OR: [{ ref: cmis.applicationRefNo ?? '' }, ...(cmis.tinNo ? [{ tinNo: cmis.tinNo }] : [])] } });
    const checks = verifyCmisRecord(cmis, existing ? [] : (await this.db.cooperative.findMany({ select: { ref: true, tinNo: true, name: true } })).map((row) => ({ applicationRefNo: row.ref ?? '', tinNo: row.tinNo, name: row.name })));
    const failures = checks.filter((check) => check.status === 'fail' && check.id !== 'duplicate');
    if (failures.length) throw new Error(`CMIS data needs correction: ${failures.map((check) => check.label).join(', ')}.`);

    const name = titleCase(cmis.name ?? cmis.applicationRefNo ?? 'Cooperative');
    const base = (cmis.name ?? cmis.applicationRefNo ?? 'cooperative').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'cooperative';
    const memberPrefix = cmisMemberPrefixFor(name, cmis.applicationRefNo ?? '');
    let id = existing?.id;
    if (!id) {
      id = base;
      for (let suffix = 2; await this.db.cooperative.findUnique({ where: { id }, select: { id: true } }); suffix++) id = `${base}-${suffix}`;
    }
    const cooperativeData = {
      name,
      sector: titleCase(cmis.sector ?? existing?.sector ?? ''),
      district: titleCase(cmis.district ?? existing?.district ?? ''),
      province: cmis.province ?? existing?.province ?? '',
      ref: cmis.applicationRefNo,
      tinNo: cmis.tinNo,
      memberPrefix,
      cmis: cmis as unknown as Prisma.InputJsonValue,
      source: 'Imported from CMIS',
    };
    const coop = existing
      ? await this.db.cooperative.update({ where: { id: existing.id }, data: cooperativeData })
      : await this.db.cooperative.create({ data: {
          id, ...cooperativeData,
          ...(cmis.shareValue !== null ? { shareValue: cmis.shareValue } : {}), registeredAt: new Date(),
          registeredById: actor.id, acceptedWarnings: checks.filter((check) => check.status === 'warning').map((check) => check.label),
        } });

    // Read existing identities in batches and prepare expensive password hashes
    // before opening a transaction. This keeps Neon round trips out of the
    // transaction and prevents large cooperatives from timing out.
    const memberPeople = item.people.filter((person) => person.isMember);
    const peopleWithRoles = item.people.flatMap((person) => {
      const role = cmisRole(person.role, person.isMember);
      if (!role) return [];
      return [{ person, role, fullName: `${person.firstName} ${person.lastName}`.trim(), email: person.email?.trim().toLowerCase() || `${person.nationalId}@cmis.test` }];
    });
    const [existingMembers, existingAccounts] = await Promise.all([
      memberPeople.length ? this.db.member.findMany({ where: { nationalId: { in: memberPeople.map((person) => person.nationalId) } } }) : [],
      peopleWithRoles.length ? this.db.account.findMany({
        where: { OR: [
          { email: { in: peopleWithRoles.map(({ email }) => email) } },
          { username: { in: peopleWithRoles.map(({ person }) => person.nationalId) } },
        ] },
        select: { email: true, username: true },
      }) : [],
    ]);
    const memberByNationalId = new Map(existingMembers.map((member) => [member.nationalId, member]));
    const now = new Date();
    const membersToCreate: Omit<Prisma.MemberCreateManyInput, 'id'>[] = [];
    const membersToUpdate: { id: string; data: Prisma.MemberUpdateManyMutationInput }[] = [];
    for (const person of memberPeople) {
      const fullName = `${person.firstName} ${person.lastName}`.trim();
      const current = memberByNationalId.get(person.nationalId);
      if (!current) {
        membersToCreate.push({
          cooperativeId: coop.id, createdBy: actor.name, updatedBy: actor.name, createdAt: now, updatedAt: now,
          source: 'Imported from CMIS', name: fullName, nationalId: person.nationalId, gender: person.gender,
          birthYear: person.birthYear, phone: person.phone, joined: person.joinedDate ? new Date(`${person.joinedDate}T00:00:00.000Z`) : now,
          shares: person.shares, nida: 'Pending NIDA', status: 'Active',
          // CMIS members were approved before DCS: they do not go through the registration chain again.
          stage: 'Approved', email: person.email ?? '', category: categoriesOf(person.disability ? ['PWD'] : [], ageGroup(person.birthYear)),
        });
      } else if (current.cooperativeId === coop.id && current.source === 'Imported from CMIS') {
        const changed = current.name !== fullName || current.gender !== person.gender || current.birthYear !== person.birthYear || current.phone !== person.phone || current.shares !== person.shares;
        if (changed) membersToUpdate.push({ id: current.id, data: {
          name: fullName, gender: person.gender, birthYear: person.birthYear, phone: person.phone,
          shares: person.shares, updatedBy: actor.name,
          ...(person.joinedDate ? { joined: new Date(`${person.joinedDate}T00:00:00.000Z`) } : {}),
        } });
      }
    }
    const existingEmails = new Set(existingAccounts.map((account) => account.email.toLowerCase()));
    const existingUsernames = new Set(existingAccounts.map((account) => account.username.toLowerCase()));
    const accountInputs = peopleWithRoles.filter(({ person, email }) => {
      const username = person.nationalId.toLowerCase();
      if (existingEmails.has(email) || existingUsernames.has(username)) return false;
      existingEmails.add(email);
      existingUsernames.add(username);
      return true;
    });
    const accountWithCredentials = await Promise.all(accountInputs.map(async ({ person, role, fullName, email }) => {
      const username = person.nationalId;
      const password = `Dcs-${randomBytes(6).toString('hex')}`;
      return {
        account: {
          id: randomUUID(), username, name: fullName, email, phone: person.phone, role,
          cooperativeId: coop.id, unit: coop.name, status: 'Active', statusReason: '', createdById: actor.id,
          createdAt: now, passwordHash: await this.hasher.hash(password), mustChangePassword: true,
        } satisfies Prisma.AccountCreateManyInput,
        notice: {
          id: randomUUID(), accountId: '', at: now, kind: 'credentials', title: 'Your DCS account was opened',
          detail: `${actor.name} opened your account as ${role}. Sign in with username ${username} and the temporary password sent to your email, then choose your own password.`,
        },
        recipient: { name: fullName, email, username, role, password },
      };
    }));

    const notices = accountWithCredentials.map(({ notice, account }) => ({ ...notice, accountId: account.id }));
    const membersUpdated = membersToUpdate.length;
    const accountsCreated = accountWithCredentials.length;
    await this.db.$transaction(async (tx) => {
      if (membersToCreate.length) {
        const firstNumber = await nextValues(tx, memberCounter(coop.memberPrefix), membersToCreate.length);
        await tx.member.createMany({ data: membersToCreate.map((member, index) => ({
          ...member,
          id: memberNumber(coop.memberPrefix, firstNumber + index),
        })) });
      }
      for (const update of membersToUpdate) await tx.member.updateMany({ where: { id: update.id, cooperativeId: coop.id }, data: update.data });
      if (accountsCreated) {
        await tx.account.createMany({ data: accountWithCredentials.map(({ account }) => account) });
        await tx.accountNotice.createMany({ data: notices });
      }
      await tx.cooperative.update({ where: { id: coop.id }, data: { cmisSyncedAt: now, cmisSyncedBy: actor.name } });
      await tx.auditEvent.create({ data: {
        actor: actor.name, actorId: actor.id, role: actor.roleShortName,
        action: `Synced ${name} and its CMIS people`, module: MODULE, result: 'Completed',
        recordId: coop.id, cooperativeId: coop.id,
        detail: `${membersToCreate.length} members created, ${membersUpdated} updated and ${accountsCreated} accounts created.`,
      } });
    }, { maxWait: 15_000, timeout: 60_000 });
    for (const { recipient } of accountWithCredentials) {
      this.notifier.accountOpened({ name: recipient.name, email: recipient.email }, {
        username: recipient.username, role: recipient.role, openedBy: actor.name, temporaryPassword: recipient.password,
      });
    }
    return {
      status: 'synced' as const, id: coop.id, name: coop.name, membersCreated: membersToCreate.length,
      membersUpdated, accountsCreated,
      message: `${coop.name} synced; ${membersToCreate.length} members created, ${membersUpdated} updated and ${accountsCreated} accounts created.`,
    };
  }

  /** Retrieves the CMIS record for an Application Ref. No. or TIN and verifies it. */
  async lookup(query: string) {
    const actor = await this.actors.authorize('cooperatives.cmis.retrieve');
    const result = await this.verified(query);
    await this.audit.log(actor, {
      action: `Retrieved ${query} from CMIS${result ? '' : ' (not found)'}`,
      module: MODULE,
      result: result ? 'Completed' : 'Failed',
    });
    if (!result) throw RuleException.notFound(`CMIS has no cooperative with reference or TIN "${query}".`);
    return {
      query,
      cooperative: result.cooperative as unknown as Record<string, unknown>,
      checks: result.checks,
      ...summarize(result.checks),
      demo: this.cmis.isDemo(),
    };
  }

  /**
   * Registers the cooperative in DCS. The record is retrieved and verified
   * again here, so what is saved is what CMIS holds now, not what the
   * browser sent. A record with a failed check is refused; warnings must be
   * confirmed.
   */
  async register(query: string, confirmedWarnings: boolean) {
    const actor = await this.actors.authorize('cooperatives.cmis.register');
    const result = await this.verified(query);
    if (!result) throw RuleException.notFound('CMIS no longer has this cooperative.');
    const { failures, warnings } = summarize(result.checks);
    if (failures > 0) {
      throw new RuleException(
        `The CMIS record has ${failures} problem${failures === 1 ? '' : 's'}. Ask RCA to correct it in CMIS, then retrieve it again.`,
      );
    }
    if (warnings > 0 && !confirmedWarnings) {
      throw new RuleException('Confirm that you have reviewed the warnings.', {
        confirmedWarnings: 'Required.',
      });
    }
    const accepted = result.checks
      .filter((check) => check.status === 'warning')
      .map((check) => `${check.label}: ${check.detail}`);
    const cmis = result.cooperative;

    const cooperative = await this.db.$transaction(async (tx) => {
      const base =
        (cmis.name ?? 'cooperative')
          .toLowerCase()
          .normalize('NFKD')
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '') || 'cooperative';
      let id = base;
      for (let n = 2; await tx.cooperative.findUnique({ where: { id }, select: { id: true } }); n++) id = `${base}-${n}`;
      const name = titleCase(cmis.name ?? id);
      const created = await tx.cooperative.create({
        data: {
          id,
          name,
          sector: titleCase(cmis.sector ?? ''),
          district: titleCase(cmis.district ?? ''),
          province: cmis.province ?? '',
          ref: cmis.applicationRefNo,
          tinNo: cmis.tinNo,
          memberPrefix: memberPrefixFor(name),
          ...(cmis.shareValue ? { shareValue: cmis.shareValue } : {}),
          cmis: cmis as unknown as Prisma.InputJsonValue,
          registeredAt: new Date(),
          registeredById: actor.id,
          acceptedWarnings: accepted,
          source: 'Imported from CMIS',
        },
      });
      // The cooperative works in the value chain it was registered with.
      const cluster = cmis.cluster ? findCluster(cmis.cluster) : undefined;
      const chains = cmis.valueChain ? findValueChains(cmis.valueChain) : [];
      const chain = chains.find((item) => item.clusterId === cluster?.id) ?? chains[0];
      if (chain) {
        await tx.coopValueChain.create({
          data: {
            id: `VC-${id}-${chain.id}`,
            cooperativeId: id,
            createdBy: actor.name,
            updatedBy: actor.name,
            source: 'Imported from CMIS',
            valueChainId: chain.id,
            valueChain: chain.name,
            clusterId: chain.clusterId,
            cluster: clusterName(chain.clusterId),
            isic: chain.isic,
            status: 'Registered',
            reviewedBy: 'RCA',
          },
        });
      }
      await this.audit.log(
        actor,
        {
          action: `Registered ${name} (${cmis.applicationRefNo}) from CMIS${accepted.length ? ` with ${accepted.length} confirmed warning${accepted.length === 1 ? '' : 's'}` : ''}`,
          module: MODULE,
          recordId: id,
          cooperativeId: id,
        },
        tx,
      );
      return created;
    });
    return { id: cooperative.id, name: cooperative.name, message: `${cooperative.name} is registered in DCS.` };
  }

  /**
   * Deletes a cooperative: it is archived, never erased. It leaves every list,
   * its user accounts are closed with the reason (and signed out), and its
   * records and audit history are kept.
   */
  async archive(id: string, reason: string) {
    const actor = await this.actors.authorize('cooperatives.registry.archive');
    const result = await this.db.$transaction(async (tx) => {
      await lockRow(tx, 'Cooperative', id);
      const coop = await tx.cooperative.findUnique({ where: { id } });
      if (!coop || !(actor.scope === 'all' || actor.scope.includes(id))) throw RuleException.notFound('Cooperative not found.');
      if (coop.archivedAt) throw RuleException.conflict(`${coop.name} was already deleted.`);
      await tx.cooperative.update({ where: { id }, data: { archivedAt: new Date(), archivedBy: actor.name, archiveReason: reason } });
      const accounts = await tx.account.findMany({
        where: { cooperativeId: id, status: 'Active' },
        select: { id: true, name: true, email: true },
      });
      const closing = `The cooperative ${coop.name} was deleted from DCS: ${reason}`;
      if (accounts.length) {
        await tx.account.updateMany({ where: { id: { in: accounts.map((a) => a.id) } }, data: { status: 'Inactive', statusReason: closing } });
        await tx.accountNotice.createMany({
          data: accounts.map((account) => ({
            accountId: account.id,
            kind: 'status',
            title: 'Your account was deactivated',
            detail: `${closing}. You cannot sign in any more.`,
          })),
        });
      }
      await this.audit.log(
        actor,
        {
          action: `Deleted (archived) cooperative ${coop.name}`,
          module: MODULE,
          recordId: id,
          cooperativeId: id,
          detail: `Reason: ${reason}. ${accounts.length} account${accounts.length === 1 ? '' : 's'} closed; records kept.`,
        },
        tx,
      );
      return { coop, accounts, closing };
    });
    // Sign the closed accounts out everywhere, then tell them why.
    for (const account of result.accounts) {
      await this.tokens.revokeAll(account.id).catch(() => undefined);
      this.notifier.accountStatus({ name: account.name, email: account.email }, { active: false, reason: result.closing, by: actor.name });
    }
    const closed = result.accounts.length;
    return {
      message: `${result.coop.name} was deleted. ${closed ? `${closed} user account${closed === 1 ? ' was' : 's were'} closed; ` : ''}its records are kept in the archive.`,
    };
  }

  private async verified(query: string): Promise<{ cooperative: CmisCooperative; checks: ReturnType<typeof verifyCmisRecord> } | null> {
    const cooperative = await this.cmis.find(query);
    if (!cooperative) return null;
    const registered = (
      await this.db.cooperative.findMany({ select: { ref: true, tinNo: true, name: true } })
    ).map((item) => ({ applicationRefNo: item.ref ?? '', tinNo: item.tinNo, name: item.name }));
    return { cooperative, checks: verifyCmisRecord(cooperative, registered) };
  }

  // ── Portfolio (RCA oversight) ────────────────────────────────────────

  /** Every cooperative's health, activity and issues to follow up, most at risk first. */
  async portfolio() {
    const actor = await this.actors.authorize('cooperatives.portfolio.view');
    const where = scopeWhere(actor.scope);
    const now = today();
    const youthFrom = new Date().getUTCFullYear() - 35;
    const [
      cooperatives,
      chains,
      members,
      female,
      youth,
      capital,
      plans,
      harvests,
      assemblies,
      elections,
      rules,
      cases,
      overdue,
      pendingPlans,
      pendingHarvests,
      pendingSales,
      pendingTxns,
      activity,
      users,
    ] = await Promise.all([
      this.db.cooperative.findMany({ where: { ...LIVE, ...(actor.scope === 'all' ? {} : { id: { in: actor.scope } }) } }),
      this.db.coopValueChain.findMany({ where: { ...where, status: { in: ['Registered', 'Approved'] } }, orderBy: { createdAt: 'asc' } }),
      this.db.member.groupBy({ by: ['cooperativeId'], where: { ...where, status: 'Active' }, _count: { _all: true } }),
      this.db.member.groupBy({ by: ['cooperativeId'], where: { ...where, status: 'Active', gender: 'Female' }, _count: { _all: true } }),
      this.db.member.groupBy({ by: ['cooperativeId'], where: { ...where, status: 'Active', birthYear: { gte: youthFrom } }, _count: { _all: true } }),
      this.db.sharePayment.groupBy({ by: ['cooperativeId'], where: { ...where, status: 'Paid' }, _sum: { amount: true } }),
      this.db.plan.groupBy({ by: ['cooperativeId'], where: { ...where, status: { not: 'Cancelled' } }, _sum: { planned: true } }),
      this.db.harvest.groupBy({ by: ['cooperativeId'], where: { ...where, status: 'Validated' }, _sum: { net: true } }),
      this.db.meeting.groupBy({
        by: ['cooperativeId'],
        where: { ...where, status: 'Completed', type: { in: ['General Assembly', 'Extraordinary General Assembly'] } },
        _max: { date: true },
      }),
      this.db.election.groupBy({
        by: ['cooperativeId'],
        where: { ...where, status: 'Closed', type: 'Board of Directors' },
        _max: { votingDay: true },
      }),
      this.db.governanceRules.findUnique({ where: { id: 1 } }),
      this.db.complianceCase.groupBy({
        by: ['cooperativeId'],
        where: { ...where, status: { not: DONE_CASE }, kind: { in: ['audit', 'inspection'] } },
        _count: { _all: true },
      }),
      this.db.correctiveAction.groupBy({
        by: ['cooperativeId'],
        where: { ...where, status: { not: 'Closed' }, due: { lt: new Date(`${now}T00:00:00.000Z`) } },
        _count: { _all: true },
      }),
      this.db.plan.groupBy({ by: ['cooperativeId'], where: { ...where, status: 'Pending validation' }, _count: { _all: true } }),
      this.db.harvest.groupBy({ by: ['cooperativeId'], where: { ...where, status: 'Pending validation' }, _count: { _all: true } }),
      this.db.sale.groupBy({ by: ['cooperativeId'], where: { ...where, status: 'Pending validation' }, _count: { _all: true } }),
      this.db.transaction.groupBy({ by: ['cooperativeId'], where: { ...where, status: 'Pending validation' }, _count: { _all: true } }),
      this.db.auditEvent.groupBy({ by: ['cooperativeId'], where: { cooperativeId: { not: null } }, _max: { at: true } }),
      this.db.account.groupBy({ by: ['cooperativeId'], where: { cooperativeId: { not: null } }, _count: { _all: true } }),
    ]);

    const count = (rows: { cooperativeId: string | null; _count: { _all: number } }[], id: string) =>
      rows.find((row) => row.cooperativeId === id)?._count._all ?? 0;
    const termYears = rules?.termYears ?? 5;

    const items = cooperatives.map((coop) => {
      const planned = plans.find((row) => row.cooperativeId === coop.id)?._sum.planned ?? 0;
      const harvested = harvests.find((row) => row.cooperativeId === coop.id)?._sum.net ?? 0;
      const lastElection = elections.find((row) => row.cooperativeId === coop.id)?._max.votingDay;
      const boardTermEnds = lastElection
        ? day(new Date(Date.UTC(lastElection.getUTCFullYear() + termYears, lastElection.getUTCMonth(), lastElection.getUTCDate())))
        : '';
      const chain = chains.find((row) => row.cooperativeId === coop.id);
      const cmis = (coop.cmis ?? {}) as Record<string, unknown>;
      const entry = {
        id: coop.id,
        name: coop.name,
        sector: coop.sector,
        district: coop.district,
        province: coop.province || String(cmis['province'] ?? ''),
        cluster: chain?.cluster ?? String(cmis['cluster'] ?? ''),
        valueChain: chain?.valueChain ?? String(cmis['valueChain'] ?? ''),
        members: count(members, coop.id),
        female: count(female, coop.id),
        youth: count(youth, coop.id),
        shareCapital: num(capital.find((row) => row.cooperativeId === coop.id)?._sum.amount),
        production: planned > 0 ? Math.round((harvested / planned) * 100) : null,
        lastAssembly: day(assemblies.find((row) => row.cooperativeId === coop.id)?._max.date),
        boardTermEnds,
        // DCS keeps no schedule of the reports owed to RCA yet.
        reportsMissing: 0,
        openCases: count(cases, coop.id),
        overdueActions: count(overdue, coop.id),
        pendingValidations:
          count(pendingPlans, coop.id) +
          count(pendingHarvests, coop.id) +
          count(pendingSales, coop.id) +
          count(pendingTxns, coop.id),
        lastActivity: day(activity.find((row) => row.cooperativeId === coop.id)?._max.at),
        users: count(users, coop.id),
      };
      const issues = this.issuesOf(entry, now);
      return { ...entry, issues, health: this.healthOf(issues) };
    });

    const ORDER = ['At risk', 'Follow up', 'Good'] as const;
    items.sort(
      (a, b) =>
        ORDER.indexOf(a.health) - ORDER.indexOf(b.health) ||
        b.issues.length - a.issues.length ||
        a.name.localeCompare(b.name),
    );
    return {
      items,
      totals: {
        cooperatives: items.length,
        members: items.reduce((sum, item) => sum + item.members, 0),
        female: items.reduce((sum, item) => sum + item.female, 0),
        youth: items.reduce((sum, item) => sum + item.youth, 0),
        shareCapital: items.reduce((sum, item) => sum + item.shareCapital, 0),
        health: Object.fromEntries(ORDER.map((health) => [health, items.filter((item) => item.health === health).length])),
        openCases: items.reduce((sum, item) => sum + item.openCases, 0),
        overdueActions: items.reduce((sum, item) => sum + item.overdueActions, 0),
        reportsMissing: 0,
      },
    };
  }

  /** What RCA should follow up on, most serious first. */
  private issuesOf(entry: Omit<PortfolioItemDto, 'issues' | 'health'>, now: string) {
    const issues: PortfolioItemDto['issues'] = [];
    if (!entry.lastAssembly) issues.push({ text: 'No general assembly recorded in DCS', level: 'watch' });
    else if (daysBetween(entry.lastAssembly, now) > 365)
      issues.push({ text: 'No general assembly in 12 months', level: 'risk' });
    if (entry.boardTermEnds) {
      const termLeft = daysBetween(now, entry.boardTermEnds);
      if (termLeft < 0) issues.push({ text: 'Board term has expired', level: 'risk' });
      else if (termLeft <= 90) issues.push({ text: `Board term ends in ${termLeft} days`, level: 'watch' });
    }
    if (entry.overdueActions >= 3)
      issues.push({ text: `${entry.overdueActions} corrective actions overdue`, level: 'risk' });
    else if (entry.overdueActions > 0)
      issues.push({
        text: `${entry.overdueActions} corrective action${entry.overdueActions === 1 ? '' : 's'} overdue`,
        level: 'watch',
      });
    if (!entry.lastActivity) issues.push({ text: 'No activity in DCS yet', level: 'watch' });
    else {
      const idle = daysBetween(entry.lastActivity, now);
      if (idle >= 90) issues.push({ text: `No activity in DCS for ${idle} days`, level: 'risk' });
      else if (idle >= 30) issues.push({ text: `No activity in DCS for ${idle} days`, level: 'watch' });
    }
    if (entry.production !== null && entry.production < 60)
      issues.push({ text: `Production at ${entry.production}% of plan`, level: 'watch' });
    if (entry.openCases > 0)
      issues.push({
        text: `${entry.openCases} open audit or inspection case${entry.openCases === 1 ? '' : 's'}`,
        level: 'watch',
      });
    return issues.sort((a, b) => (a.level === b.level ? 0 : a.level === 'risk' ? -1 : 1));
  }

  private healthOf(issues: PortfolioItemDto['issues']): PortfolioItemDto['health'] {
    if (issues.some((issue) => issue.level === 'risk')) return 'At risk';
    return issues.length ? 'Follow up' : 'Good';
  }
}

/** Maps CMIS job titles to the existing cooperative role matrix. */
function cmisRole(title: string, isMember: boolean): string | null {
  const normalized = title.toLowerCase().replace(/[^a-z]+/g, ' ').trim();
  const isBoard = normalized.includes('board') || normalized.includes('bod');
  const isSupervisory = normalized.includes('supervisory') || normalized.split(' ').includes('sc');
  const chairRole = normalized.includes('chair');
  if (chairRole && isBoard) return normalized.includes('vice') ? 'bod-vice-chairperson' : 'bod-chairperson';
  if (normalized.includes('secretary') && isBoard) return 'bod-secretary';
  if ((normalized.includes('advisor') || normalized.includes('adviser')) && isBoard) return 'bod-advisor';
  if (chairRole && isSupervisory) return normalized.includes('vice') ? 'sc-vice-chairperson' : 'sc-chairperson';
  if (normalized.includes('secretary') && isSupervisory) return 'sc-secretary';
  if (normalized.includes('manager')) return 'manager';
  if (normalized.includes('accountant')) return 'accountant';
  if (normalized.includes('cashier')) return 'cashier';
  if (normalized.includes('veterinary')) return 'veterinary';
  if (normalized.includes('agronomist')) return 'agronomist';
  if (normalized.includes('logistics')) return 'logistics';
  return isMember ? 'member' : null;
}
