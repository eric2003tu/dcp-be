import { Injectable } from '@nestjs/common';
import { AccessService } from '../access/access.service.js';
import type { RoleId } from '../access/roles.js';
import type { Actor } from '../common/actor.js';
import { rwf, round2 } from '../common/money.js';
import { PrismaService } from '../database/prisma.service.js';
import type { Db } from '../database/tx.js';
import type { ElectionPlan } from '../generated/prisma/client.js';
import { shareStandings } from '../membership/standing.js';
import type { PersonRef } from './dto/election-plan.dto.js';
import type { AutomaticKind } from './requirements.service.js';

/** What DCS finds for a candidate; `reason` says what is missing. */
export type Finding = { ok: boolean; reason: string };

/** The last nine digits of a phone number, however it was typed; '' when there are fewer. */
const phoneKey = (phone: string) => {
  const digits = phone.replace(/\D/g, '');
  return digits.length >= 9 ? digits.slice(-9) : '';
};

/** The people of a cooperative as an election sees them: voters, candidates and the election board. */
@Injectable()
export class PlanPeopleService {
  constructor(
    private readonly db: PrismaService,
    private readonly access: AccessService,
  ) {}

  /**
   * The active members of a cooperative (on the register on `asOf`, when
   * given) and its leaders who are not on the register, by name.
   */
  async people(cooperativeId: string, asOf: Date | null = null, db: Db = this.db): Promise<PersonRef[]> {
    if (!cooperativeId) return [];
    const [register, accounts] = await Promise.all([
      db.member.findMany({ where: { cooperativeId }, select: { id: true, name: true, status: true, joined: true } }),
      db.account.findMany({ where: { cooperativeId, status: 'Active' }, select: { id: true, name: true, role: true } }),
    ]);
    // Employees of the cooperative neither vote nor stand.
    const leaders = accounts.filter((account) => this.access.hasRole(account.role) && this.access.role(account.role).group !== 'Cooperative staff');
    const offices = new Map(leaders.map((account) => [account.name, this.access.role(account.role as RoleId).name]));
    const registered = new Set(register.map((member) => member.name));
    return [
      ...register
        .filter((member) => member.status === 'Active' && (!asOf || member.joined <= asOf))
        .map((member) => ({ id: member.id, name: member.name, number: member.id, role: offices.get(member.name) ?? 'Member' })),
      ...leaders.filter((account) => !registered.has(account.name)).map((account) => ({ id: account.id, name: account.name, role: offices.get(account.name)! })),
    ].sort((a, b) => a.name.localeCompare(b.name));
  }

  /** The voters list of a plan: fixed once voting opened, as of its snapshot date before. */
  async voters(plan: Pick<ElectionPlan, 'cooperativeId' | 'snapshotDate' | 'voters'>, db: Db = this.db): Promise<PersonRef[]> {
    return Array.isArray(plan.voters) ? (plan.voters as PersonRef[]) : this.people(plan.cooperativeId, plan.snapshotDate, db);
  }

  /**
   * The signed-in person on a list. Two members of the same name are told
   * apart by the phone or email of the account; `null` when that fails too.
   */
  async find(list: PersonRef[], actor: Pick<Actor, 'id' | 'name'>, db: Db = this.db): Promise<PersonRef | null> {
    const same = list.filter((person) => person.name === actor.name || person.id === actor.id);
    if (same.length < 2) return same[0] ?? null;
    const [account, members] = await Promise.all([
      db.account.findUniqueOrThrow({ where: { id: actor.id }, select: { phone: true, email: true } }),
      db.member.findMany({ where: { id: { in: same.map((person) => person.id) } }, select: { id: true, phone: true, email: true } }),
    ]);
    const phone = phoneKey(account.phone);
    const mine = members.filter(
      (member) => (phone && phoneKey(member.phone) === phone) || (member.email && member.email.toLowerCase() === account.email.toLowerCase()),
    );
    return mine.length === 1 ? same.find((person) => person.id === mine[0]!.id)! : null;
  }

  /** What DCS can check itself about a candidate: their ID, share capital and roles elsewhere. */
  async findings(person: PersonRef, actor: Pick<Actor, 'id' | 'cooperativeId'>, db: Db = this.db): Promise<Record<AutomaticKind, Finding>> {
    const [member, standings, elsewhere] = await Promise.all([
      person.number ? db.member.findUnique({ where: { id: person.number }, select: { nida: true } }) : null,
      shareStandings(db, actor.cooperativeId, person.name),
      this.roleElsewhere(actor, db),
    ]);
    const standing = standings.find((entry) => entry.number === person.number);
    const left = standing ? Math.max(0, round2(standing.due - standing.paid)) : 0;
    return {
      'verified-id': member
        ? { ok: member.nida === 'Verified', reason: 'Your national ID is not verified by NIDA yet.' }
        : { ok: false, reason: 'You are not on the member register of the cooperative.' },
      'share-capital-paid': {
        ok: standing?.fullyPaid ?? false,
        reason: standing?.shares ? `${rwf(left)} of share capital is still to be paid or verified.` : 'You hold no shares yet.',
      },
      'no-other-coop-role': { ok: !elsewhere, reason: elsewhere },
    };
  }

  /** A role the person holds in another cooperative, recognised by their phone number; '' when none. */
  private async roleElsewhere(actor: Pick<Actor, 'id' | 'cooperativeId'>, db: Db): Promise<string> {
    const account = await db.account.findUnique({ where: { id: actor.id }, select: { phone: true } });
    const phone = phoneKey(account?.phone ?? '');
    if (!phone) return '';
    const others = await db.$queryRaw<{ role: string; cooperative: string }[]>`
      SELECT a."role", c."name" AS cooperative
      FROM "Account" a JOIN "Cooperative" c ON c."id" = a."cooperativeId"
      WHERE a."status" = 'Active' AND a."cooperativeId" <> ${actor.cooperativeId}
        AND right(regexp_replace(a."phone", '[^0-9]', '', 'g'), 9) = ${phone}`;
    for (const { role, cooperative } of others) {
      if (this.access.hasRole(role) && this.access.role(role).group !== 'Members') return `You are ${this.access.role(role).name} of ${cooperative}.`;
    }
    return '';
  }
}
