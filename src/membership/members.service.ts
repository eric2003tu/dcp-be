import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { lockRow, nextValues, type Tx } from '../database/tx.js';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import { RuleException, assertFields } from '../common/rule.exception.js';
import { actsOn, capacity, scopeWhere, type Actor } from '../common/actor.js';
import { created, meta, touched } from '../common/meta.js';
import { day, kigaliToday, today, toDay } from '../common/dates.js';
import { Prisma, type Member } from '../generated/prisma/client.js';
import { NoticesService } from '../accounts/notices.service.js';
import { maxSharesPerMember, sharesText } from '../governance/share-limit.js';
import { isNationalId, NidaClient, type NidaResult } from './nida.client.js';
import {
  ageGroupOf,
  ageOn,
  categoriesOf,
  maskNationalId,
  memberCounter,
  memberNumber,
  MIN_AGE,
  SHARES_NOT_PAID,
  withStatus,
  workflowFields,
} from './member-fields.js';
import type { DisableOverdueDto, ImportMembersDto, MemberDto, MemberStatusDto, RegisterMemberDto, UpdateMemberDto } from './dto/member.dto.js';

const MODULE = 'Membership';
const REGISTER = '/membership/members';
/** NIDA is asked for this many rows of a file at a time. */
const NIDA_AT_ONCE = 10;

/** A registration checked with NIDA and ready to save. */
type Checked = {
  nationalId: string;
  name: string;
  gender: string;
  birthYear: number;
  dateOfBirth: string;
  verified: boolean;
  input: RegisterMemberDto;
};

@Injectable()
export class MembersService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
    private readonly nida: NidaClient,
    private readonly notices: NoticesService,
  ) {}

  toDto(row: Member, showId: boolean): MemberDto {
    const today = kigaliToday();
    const workflow = workflowFields(row, today);
    return {
      ...meta(row),
      number: row.id,
      name: row.name,
      nationalId: showId ? row.nationalId : maskNationalId(row.nationalId),
      gender: row.gender === 'Male' ? 'Male' : 'Female',
      age: ageGroupOf({ dateOfBirth: workflow.dateOfBirth, birthYear: row.birthYear }, today),
      birthYear: row.birthYear,
      phone: row.phone,
      joined: day(row.joined),
      shares: row.shares,
      nida: row.nida === 'Verified' ? 'Verified' : 'Pending NIDA',
      status: row.status as MemberDto['status'],
      statusReason: row.statusReason,
      ...workflow,
    };
  }

  /** The register of the cooperatives in scope. */
  async list(): Promise<MemberDto[]> {
    const actor = await this.actors.authorize('membership.member.list', 'membership.member.create', 'membership.member.submit');
    const showIds = await this.showsIds();
    const rows = await this.db.member.findMany({ where: scopeWhere(actor.scope), orderBy: { id: 'asc' } });
    return rows.map((row) => this.toDto(row, showIds));
  }

  /** Looks a National ID up with NIDA (when DCS is connected to it). */
  async checkNida(nationalId: string) {
    await this.actors.authorize('membership.member.verify', 'membership.member.create', 'membership.member.submit');
    const id = nationalId.replace(/\s+/g, '');
    if (!isNationalId(id)) throw new RuleException('A National ID has 16 digits.', { nationalId: 'A National ID has 16 digits.' });
    return this.nida.lookup(id);
  }

  async register(input: RegisterMemberDto) {
    const actor = await this.registrar();
    // Never trust the browser about NIDA: ask again here.
    const { row: checked, fields } = this.check(input, await this.nida.lookup(input.nationalId), await maxSharesPerMember(this.db));
    assertFields(fields);
    const { verified } = checked;

    return this.db.$transaction(async (tx) => {
      if (await tx.member.findUnique({ where: { nationalId: input.nationalId }, select: { id: true } })) {
        throw RuleException.conflict('A member with this National ID is already registered.', {
          nationalId: 'Already registered.',
        });
      }
      const coop = await tx.cooperative.findUniqueOrThrow({ where: { id: actor.cooperativeId } });
      const first = await nextValues(tx, memberCounter(coop.memberPrefix), 1);
      const row = await tx.member.create({ data: this.newMember(actor, memberNumber(coop.memberPrefix, first), checked) });
      await this.audit.log(
        actor,
        {
          action: `Registered member ${row.id}: ${row.name}`,
          module: MODULE,
          recordId: row.id,
          detail: `${row.shares} shares subscribed · NIDA ${verified ? 'verified' : 'pending (not connected)'}${capacity(actor)}`,
        },
        tx,
      );
      return {
        message: verified
          ? `${row.name} registered as ${row.id}. Send the registration to the Supervisory Committee when ready.`
          : `${row.name} registered as ${row.id}, pending NIDA verification.`,
        member: this.toDto(row, true),
      };
    });
  }

  /**
   * Registers the members of a file (M3): every row is checked again, with
   * NIDA too, and either all of them are registered or none. Errors are
   * keyed by row: `rows[3].nationalId`.
   */
  async import(input: ImportMembersDto) {
    const actor = await this.registrar();
    const limit = await maxSharesPerMember(this.db);
    const fields: Record<string, string> = {};
    const checked: Checked[] = [];
    const seen = new Map<string, number>();
    for (let start = 0; start < input.rows.length; start += NIDA_AT_ONCE) {
      const batch = input.rows.slice(start, start + NIDA_AT_ONCE);
      const answers = await Promise.all(batch.map((row) => this.nida.lookup(row.nationalId)));
      batch.forEach((row, offset) => {
        const index = start + offset;
        const result = this.check(row, answers[offset]!, limit);
        for (const [field, message] of Object.entries(result.fields)) fields[`rows[${index}].${field}`] = message;
        const first = seen.get(row.nationalId);
        if (first !== undefined) fields[`rows[${index}].nationalId`] = `Same National ID as row ${first + 1}.`;
        else seen.set(row.nationalId, index);
        checked.push(result.row);
      });
    }
    const known = await this.db.member.findMany({ where: { nationalId: { in: [...seen.keys()] } }, select: { nationalId: true } });
    for (const member of known) fields[`rows[${seen.get(member.nationalId)}].nationalId`] = 'Already registered.';
    if (Object.keys(fields).length) throw new RuleException('Nothing was registered. Correct these rows and try again.', fields);

    const rows = await this.db.$transaction(
      async (tx) => {
        const coop = await tx.cooperative.findUniqueOrThrow({ where: { id: actor.cooperativeId } });
        const first = await nextValues(tx, memberCounter(coop.memberPrefix), checked.length);
        const saved = await tx.member.createManyAndReturn({
          data: checked.map((row, index) => this.newMember(actor, memberNumber(coop.memberPrefix, first + index), row)),
        });
        await this.audit.log(
          actor,
          {
            action: `Registered ${saved.length} members from a file`,
            module: MODULE,
            recordId: saved[0]!.id,
            detail: `${saved[0]!.id} to ${saved.at(-1)!.id} · ${checked.filter((row) => row.verified).length} verified with NIDA${capacity(actor)}`,
          },
          tx,
        );
        return saved;
      },
      { maxWait: 15_000, timeout: 60_000 },
    );
    return {
      message: `${rows.length} member${rows.length === 1 ? '' : 's'} registered. Send them to the Supervisory Committee when ready.`,
      members: rows.map((row) => this.toDto(row, true)),
    };
  }

  /** The BOD Secretary registers members, or the Chair (and whoever acts in their absence). */
  private async registrar() {
    const actor = await this.actors.authorize('membership.member.submit', 'membership.member.create');
    if (!actor.cooperativeId) throw RuleException.forbidden("Members are registered by their cooperative's Board.");
    return actor;
  }

  /** One registration against NIDA's answer and the rules: the row to save, and what is wrong with it. */
  private check(input: RegisterMemberDto, nida: NidaResult, limit: number): { row: Checked; fields: Record<string, string> } {
    const fields: Record<string, string> = {};
    if (nida.status === 'not-found') fields['nationalId'] = 'NIDA does not know this National ID.';
    const verified = nida.status === 'verified';
    const name = verified ? nida.name : input.name;
    const birthYear = (verified && nida.birthYear) || Number(input.dateOfBirth.slice(0, 4)) || input.birthYear || 0;
    if (nida.status === 'unavailable') {
      if (name.split(/\s+/).filter(Boolean).length < 2) fields['name'] = 'Enter the full names as on the ID.';
      if (!(birthYear >= 1900 && birthYear <= new Date().getUTCFullYear() - MIN_AGE)) fields['birthYear'] = 'Members are 16 or older.';
    }
    if (input.dateOfBirth && ageOn(input.dateOfBirth, kigaliToday()) < MIN_AGE) fields['dateOfBirth'] = 'A member is 16 or older.';
    else if (input.dateOfBirth && verified && nida.birthYear && Number(input.dateOfBirth.slice(0, 4)) !== nida.birthYear) {
      fields['dateOfBirth'] = `NIDA says born in ${nida.birthYear}.`;
    }
    if (input.shares > limit) fields['shares'] = `RCA allows at most ${sharesText(limit)} per member.`;
    return {
      row: { nationalId: input.nationalId, name, gender: verified ? nida.gender : input.gender, birthYear, dateOfBirth: input.dateOfBirth, verified, input },
      fields,
    };
  }

  /** The columns of a new member: Pending until the Chair approves them. */
  private newMember(actor: Actor, number: string, row: Checked) {
    const age = ageGroupOf(row, kigaliToday());
    return {
      ...created(actor, number, actor.cooperativeId, row.verified ? 'NIDA' : 'Entered in DCS'),
      name: row.name,
      nationalId: row.nationalId,
      gender: row.gender,
      birthYear: row.birthYear,
      phone: row.input.phone,
      joined: toDay(today()),
      shares: row.input.shares,
      nida: row.verified ? 'Verified' : 'Pending NIDA',
      status: 'Pending',
      stage: 'Registered',
      dateOfBirth: row.dateOfBirth ? toDay(row.dateOfBirth) : null,
      email: row.input.email,
      category: categoriesOf(row.input.category, age),
      ...(row.input.location ? { location: row.input.location } : {}),
      registeredById: actor.id,
      statusHistory: withStatus([], { by: actor.name, status: 'Pending', reason: 'Registered' }),
    } satisfies Prisma.MemberCreateManyInput;
  }

  /** Verifies a member registered while NIDA was not reachable. */
  async verifyWithNida(id: string) {
    const actor = await this.actors.authorize('membership.member.verify');
    const member = await this.db.member.findUnique({ where: { id } });
    if (!member || !actsOn(actor, member.cooperativeId)) throw RuleException.notFound('Member not found.');
    if (member.nida === 'Verified') return { message: `${member.name} is already verified with NIDA.`, member: this.toDto(member, true) };
    const nida = await this.nida.lookup(member.nationalId);
    if (nida.status === 'unavailable') throw new RuleException(nida.reason);
    if (nida.status === 'not-found') throw new RuleException('NIDA does not know this National ID. Deactivate or delete the member.');
    return this.db.$transaction(async (tx) => {
      const row = await tx.member.update({
        where: { id },
        data: { nida: 'Verified', name: nida.name, gender: nida.gender, birthYear: nida.birthYear || member.birthYear, source: 'NIDA', ...touched(actor) },
      });
      await this.audit.log(
        actor,
        {
          action: `Verified member ${row.id} with NIDA`,
          module: MODULE,
          recordId: row.id,
          detail: member.name !== nida.name ? `name: ${member.name} → ${nida.name}` : 'Names match.',
        },
        tx,
      );
      return { message: `${row.name} is verified with NIDA.`, member: this.toDto(row, true) };
    });
  }

  async setStatus(id: string, input: MemberStatusDto) {
    const actor = await this.actors.authorize(
      input.next === 'Active' ? 'membership.member.activate' : 'membership.member.deactivate',
    );
    if (input.next === 'Inactive' && input.reason.length < 5) {
      throw new RuleException('Give the reason for deactivating.', { reason: 'Required (5 characters or more).' });
    }
    return this.db.$transaction(async (tx) => {
      const member = await this.find(tx, actor, id);
      if (member.status === input.next) throw new RuleException(`${member.name} is already ${input.next.toLowerCase()}.`);
      // A new member is activated by the Chair's approval at the end of the chain, not by a shortcut.
      if (input.next === 'Active' && member.stage !== 'Approved') {
        throw RuleException.conflict(
          member.stage === 'Rejected'
            ? `The registration of ${member.name} was rejected. Register them again if the Board agrees.`
            : `${member.name} is not approved yet (${member.stage.toLowerCase()}): the Supervisory Committee verifies the registration, then the Board Chair approves it.`,
        );
      }
      const row = await this.changeStatus(tx, actor, member, input.next, input.reason);
      await this.audit.log(
        actor,
        {
          action: `${input.next === 'Active' ? 'Activated' : 'Deactivated'} member ${row.id}: ${row.name}`,
          module: MODULE,
          recordId: row.id,
          detail: `${input.reason ? `Reason: ${input.reason}` : ''}${capacity(actor)}`,
        },
        tx,
      );
      await this.notices.toPerson(tx, row.cooperativeId, row.name, {
        kind: 'membership',
        title: input.next === 'Active' ? 'Your membership is active' : 'Your membership was deactivated',
        detail: input.next === 'Active' ? `${actor.name} activated your membership.` : `Reason: ${input.reason}`,
        href: '/membership/me',
      });
      return {
        message: input.next === 'Active' ? `${row.name} is now an active member.` : `${row.name} is deactivated.`,
        member: this.toDto(row, await this.showsIds()),
      };
    });
  }

  /** Saves a change of status with its place in the history; a request to deactivate is answered by it. */
  private async changeStatus(tx: Tx, actor: Pick<Actor, 'name'>, member: Member, next: 'Active' | 'Inactive', reason: string, extra: Prisma.MemberUpdateInput = {}) {
    const row = await tx.member.update({
      where: { id: member.id },
      data: {
        status: next,
        statusReason: next === 'Inactive' ? reason : '',
        statusHistory: withStatus(member.statusHistory, { by: actor.name, status: next, reason }),
        deactivationRequest: Prisma.DbNull,
        ...touched(actor),
        ...extra,
      },
    });
    const where = { cooperativeId: row.cooperativeId, member: row.name };
    if (next === 'Inactive') {
      await tx.shareCommitment.updateMany({ where: { ...where, status: 'Active' }, data: { status: 'Lapsed', ...touched(actor) } });
    } else {
      // The commitments that lapsed with the membership run again; one whose payment was rejected does not.
      const paid = await tx.sharePayment.findMany({ where: { ...where, commitmentId: { not: '' }, status: { not: 'Rejected' } }, select: { commitmentId: true } });
      await tx.shareCommitment.updateMany({
        where: { id: { in: paid.map((payment) => payment.commitmentId) }, status: 'Lapsed' },
        data: { status: 'Active', ...touched(actor) },
      });
    }
    return row;
  }

  /** The Secretary asks the Chair to deactivate a member (R7); the Chair decides with `setStatus`. */
  async requestDeactivation(id: string, reason: string) {
    const actor = await this.actors.authorize('membership.member.submit', 'membership.member.deactivate');
    return this.db.$transaction(async (tx) => {
      const member = await this.find(tx, actor, id);
      if (member.status !== 'Active') throw RuleException.conflict(`${member.name} is not an active member.`);
      if (member.deactivationRequest) throw RuleException.conflict(`The Chair was already asked to deactivate ${member.name}.`);
      const row = await tx.member.update({
        where: { id },
        data: { deactivationRequest: { reason, by: actor.name, at: new Date().toISOString() }, ...touched(actor) },
      });
      await this.audit.log(
        actor,
        { action: `Asked to deactivate member ${row.id}: ${row.name}`, module: MODULE, recordId: row.id, detail: `Reason: ${reason}${capacity(actor)}` },
        tx,
      );
      await this.notices.toHolders(
        tx,
        row.cooperativeId,
        'membership.member.deactivate',
        { kind: 'update', title: `Deactivate ${row.name}?`, detail: `${actor.name} asks you to deactivate ${row.id}. Reason: ${reason}`, href: REGISTER },
        { except: actor.name },
      );
      return { message: `The Board Chair was asked to deactivate ${row.name}.`, member: this.toDto(row, await this.showsIds()) };
    });
  }

  /** The Chair disables a member whose share installments are overdue, or undoes it (R5). */
  async disableOverdue(id: string, input: DisableOverdueDto) {
    const actor = await this.actors.authorize('membership.member.disable-overdue');
    return this.db.$transaction(async (tx) => {
      const member = await this.find(tx, actor, id);
      const confirm = input.decision === 'confirm';
      if (confirm && member.status !== 'Active') throw RuleException.conflict(`${member.name} is not an active member.`);
      if (confirm && !member.overdueSince) throw RuleException.conflict(`${member.name} has no overdue share installment.`);
      if (!confirm && !(member.status === 'Inactive' && member.statusReason.startsWith(SHARES_NOT_PAID))) {
        throw RuleException.conflict(`${member.name} was not deactivated for unpaid shares.`);
      }
      const reason = confirm ? `${SHARES_NOT_PAID}: overdue since ${day(member.overdueSince)}${input.reason ? `. ${input.reason}` : ''}` : input.reason;
      const row = await this.changeStatus(
        tx,
        actor,
        member,
        confirm ? 'Inactive' : 'Active',
        reason,
        // Undone: the arrears start again from a new warning.
        confirm ? {} : { overdueSince: null, overdueWarnedAt: null, overdueWarnings: 0 },
      );
      await this.audit.log(
        actor,
        {
          action: `${confirm ? 'Deactivated' : 'Activated again'} member ${row.id}: ${row.name}`,
          module: MODULE,
          recordId: row.id,
          detail: `${reason || 'Overdue shares settled with the Board'}${capacity(actor)}`,
        },
        tx,
      );
      await this.notices.toPerson(tx, row.cooperativeId, row.name, {
        kind: 'membership',
        title: confirm ? 'Your membership was deactivated' : 'Your membership is active again',
        detail: confirm ? `${reason}.` : `${actor.name} activated your membership again.${input.reason ? ` ${input.reason}` : ''}`,
        href: '/membership/me',
      });
      return {
        message: confirm ? `${row.name} is deactivated for unpaid shares.` : `${row.name} is an active member again.`,
        member: this.toDto(row, await this.showsIds()),
      };
    });
  }

  /** Contact details only: never the National ID or names (matrix). Members change their own. */
  async update(id: string, input: UpdateMemberDto) {
    const actor = await this.actors.authorize('membership.member.update');
    return this.db.$transaction(async (tx) => {
      const member = await this.find(tx, actor, id);
      if (actor.role === 'member' && member.name !== actor.name) {
        throw RuleException.forbidden('You can only change your own contact details.');
      }
      if (member.phone === input.phone) return { message: 'Nothing changed.', member: this.toDto(member, await this.showsIds()) };
      const row = await tx.member.update({ where: { id }, data: { phone: input.phone, ...touched(actor) } });
      await this.audit.log(
        actor,
        { action: `Updated member ${row.id}: ${row.name}`, module: MODULE, recordId: row.id, detail: `phone: ${member.phone || '—'} → ${row.phone || '—'}` },
        tx,
      );
      return { message: 'Member updated.', member: this.toDto(row, await this.showsIds()) };
    });
  }

  /**
   * Deletes a member registered by mistake. Only a member who was never
   * activated and has no contributions, cards or certificates can be
   * deleted; anyone with history is deactivated instead.
   */
  async remove(id: string, reason: string) {
    const actor = await this.actors.authorize('membership.member.deactivate');
    await this.db.$transaction(async (tx) => {
      const member = await this.find(tx, actor, id);
      const [documents, payments] = await Promise.all([
        tx.memberDocument.count({ where: { cooperativeId: member.cooperativeId, member: member.name } }),
        tx.sharePayment.count({ where: { cooperativeId: member.cooperativeId, member: member.name, status: { not: 'Rejected' } } }),
      ]);
      // A rejected registration was never a membership: it can be deleted too.
      if ((member.status !== 'Pending' && member.stage !== 'Rejected') || documents || payments) {
        throw new RuleException(
          `${member.name} has a membership history (activation, contributions or documents). Deactivate the member instead; records are never deleted.`,
        );
      }
      await tx.member.delete({ where: { id } });
      await this.audit.log(
        actor,
        { action: `Deleted member ${member.id}: ${member.name}`, module: MODULE, recordId: member.id, detail: `Registered by mistake. Reason: ${reason}` },
        tx,
      );
    });
  }

  private async showsIds() {
    for (const key of ['membership.member.verify', 'membership.member.create', 'membership.member.submit', 'membership.member.sc-verify']) {
      if (await this.actors.can(key)) return true;
    }
    return false;
  }

  private async find(tx: Tx, actor: Actor, id: string) {
    await lockRow(tx, 'Member', id);
    const member = await tx.member.findUnique({ where: { id } });
    if (!member || !actsOn(actor, member.cooperativeId)) throw RuleException.notFound('Member not found.');
    return member;
  }
}
