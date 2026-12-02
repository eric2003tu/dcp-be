import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { lockRow, nextValue, type Tx } from '../database/tx.js';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import { RuleException, assertFields } from '../common/rule.exception.js';
import { actsOn, capacity, scopeWhere, type Actor } from '../common/actor.js';
import { created, meta, touched } from '../common/meta.js';
import { day, today, toDay } from '../common/dates.js';
import type { Member } from '../generated/prisma/client.js';
import { isNationalId, NidaClient } from './nida.client.js';
import type { MemberDto, MemberStatusDto, RegisterMemberDto, UpdateMemberDto } from './dto/member.dto.js';

const MODULE = 'Membership';

/** "Youth" is 16 to 35 years old. */
export const ageGroup = (birthYear: number) =>
  new Date().getUTCFullYear() - birthYear <= 35 ? ('Youth' as const) : ('Adult' as const);

/** National ID shown to roles that do not verify members: only the last digits. */
export const maskNationalId = (id: string) =>
  id.length >= 16 ? `${id.slice(0, 1)} ${id.slice(1, 5)} • •••• ••• ${id.slice(-2)}` : id;

@Injectable()
export class MembersService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
    private readonly nida: NidaClient,
  ) {}

  toDto(row: Member, showId: boolean): MemberDto {
    return {
      ...meta(row),
      number: row.id,
      name: row.name,
      nationalId: showId ? row.nationalId : maskNationalId(row.nationalId),
      gender: row.gender === 'Male' ? 'Male' : 'Female',
      age: ageGroup(row.birthYear),
      birthYear: row.birthYear,
      phone: row.phone,
      joined: day(row.joined),
      shares: row.shares,
      nida: row.nida === 'Verified' ? 'Verified' : 'Pending NIDA',
      status: row.status as MemberDto['status'],
      statusReason: row.statusReason,
    };
  }

  /** The register of the cooperatives in scope. */
  async list(): Promise<MemberDto[]> {
    const actor = await this.actors.authorize('membership.member.list', 'membership.member.create');
    const showIds = await this.showsIds();
    const rows = await this.db.member.findMany({ where: scopeWhere(actor.scope), orderBy: { id: 'asc' } });
    return rows.map((row) => this.toDto(row, showIds));
  }

  /** Looks a National ID up with NIDA (when DCS is connected to it). */
  async checkNida(nationalId: string) {
    await this.actors.authorize('membership.member.verify', 'membership.member.create');
    const id = nationalId.replace(/\s+/g, '');
    if (!isNationalId(id)) throw new RuleException('A National ID has 16 digits.', { nationalId: 'A National ID has 16 digits.' });
    return this.nida.lookup(id);
  }

  async register(input: RegisterMemberDto) {
    const actor = await this.actors.authorize('membership.member.create');
    if (!actor.cooperativeId) throw RuleException.forbidden("Members are registered by their cooperative's Board.");
    // Never trust the browser about NIDA: ask again here.
    const nida = await this.nida.lookup(input.nationalId);
    if (nida.status === 'not-found') {
      throw new RuleException('NIDA does not know this National ID.', { nationalId: 'Not found at NIDA.' });
    }
    const verified = nida.status === 'verified';
    const name = verified ? nida.name : input.name;
    const gender = verified ? nida.gender : input.gender;
    const birthYear = verified ? nida.birthYear : (input.birthYear ?? 0);
    const year = new Date().getUTCFullYear();
    const fields: Record<string, string> = {};
    if (!verified) {
      if (name.split(/\s+/).filter(Boolean).length < 2) fields['name'] = 'Enter the full names as on the ID.';
      if (!(birthYear >= 1900 && birthYear <= year - 16)) fields['birthYear'] = 'Members are 16 or older.';
    }
    assertFields(fields);

    return this.db.$transaction(async (tx) => {
      if (await tx.member.findUnique({ where: { nationalId: input.nationalId }, select: { id: true } })) {
        throw RuleException.conflict('A member with this National ID is already registered.', {
          nationalId: 'Already registered.',
        });
      }
      const coop = await tx.cooperative.findUniqueOrThrow({ where: { id: actor.cooperativeId } });
      const number = `${coop.memberPrefix}-${String(await nextValue(tx, `member:${coop.memberPrefix}`)).padStart(4, '0')}`;
      const row = await tx.member.create({
        data: {
          ...created(actor, number, actor.cooperativeId, verified ? 'NIDA' : 'Entered in DCS'),
          name,
          nationalId: input.nationalId,
          gender,
          birthYear,
          phone: input.phone,
          joined: toDay(today()),
          shares: input.shares,
          nida: verified ? 'Verified' : 'Pending NIDA',
          // A member becomes active when the Board activates them.
          status: 'Pending',
        },
      });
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
          ? `${row.name} registered as ${row.id}. Activate the membership when ready.`
          : `${row.name} registered as ${row.id}, pending NIDA verification.`,
        member: this.toDto(row, true),
      };
    });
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
      const row = await tx.member.update({
        where: { id },
        data: { status: input.next, statusReason: input.next === 'Inactive' ? input.reason : '', ...touched(actor) },
      });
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
      return {
        message: input.next === 'Active' ? `${row.name} is now an active member.` : `${row.name} is deactivated.`,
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
      if (member.status !== 'Pending' || documents || payments) {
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
    return (await this.actors.can('membership.member.verify')) || (await this.actors.can('membership.member.create'));
  }

  private async find(tx: Tx, actor: Actor, id: string) {
    await lockRow(tx, 'Member', id);
    const member = await tx.member.findUnique({ where: { id } });
    if (!member || !actsOn(actor, member.cooperativeId)) throw RuleException.notFound('Member not found.');
    return member;
  }
}
