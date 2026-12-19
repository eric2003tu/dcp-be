import { Injectable } from '@nestjs/common';
import { PasswordHasher, TokenService } from '@nestjs/authentication';
import { PrismaService } from '../database/prisma.service.js';
import type { Tx } from '../database/tx.js';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import type { ClientInfo } from '../auth/client-info.js';
import { SessionsService } from '../auth/sessions.service.js';
import { AccountsService } from '../accounts/accounts.service.js';
import { Notifier } from '../notifications/notifier.service.js';
import { RuleException } from '../common/rule.exception.js';
import { toAuthUser } from '../auth/auth-user.js';
import type { UploadedFile } from '../files/files.service.js';
import { MAX_PHOTO_BYTES, type ChangePasswordDto, type UpdateProfileDto } from './dto/profile.dto.js';

const MODULE = 'User management';
const PHOTO = 'Profile photo';

/** The picture's type from its first bytes (the name and the browser's type can lie). */
function photoType(bytes: Buffer): { mime: string; ext: string } | null {
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (bytes.length > 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { mime: 'image/png', ext: 'png' };
  }
  if (bytes.length > 12 && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') {
    return { mime: 'image/webp', ext: 'webp' };
  }
  return null;
}

@Injectable()
export class ProfileService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly hasher: PasswordHasher,
    private readonly tokens: TokenService,
    private readonly sessions: SessionsService,
    private readonly audit: AuditService,
    private readonly accounts: AccountsService,
    private readonly notifier: Notifier,
  ) {}

  /**
   * The person's own details (matrix: "Change/update/edit user profile", own,
   * not the username). A member's names come from the member register, so
   * only the Board changes them; their phone is kept in step with the register.
   */
  async update(input: UpdateProfileDto) {
    const actor = await this.actors.authorize('users.profile.update');
    const before = await this.db.account.findUniqueOrThrow({ where: { id: actor.id } });
    const member = actor.cooperativeId
      ? await this.db.member.findFirst({ where: { cooperativeId: actor.cooperativeId, name: before.name } })
      : null;
    const name = member ? before.name : input.name;
    const taken = await this.db.account.findFirst({
      where: { id: { not: actor.id }, email: { equals: input.email, mode: 'insensitive' } },
      select: { id: true },
    });
    if (taken) {
      throw RuleException.conflict('Another account already uses this email.', {
        email: 'Another account already uses this email.',
      });
    }

    return this.db.$transaction(async (tx) => {
      const after = await tx.account.update({
        where: { id: actor.id },
        data: { name, email: input.email, phone: input.phone },
      });
      const changes = (['name', 'email', 'phone'] as const)
        .filter((key) => before[key] !== after[key])
        .map((key) => `${key}: ${before[key] || '—'} → ${after[key] || '—'}`);
      if (member && member.phone !== input.phone && (await this.actors.can('membership.member.update'))) {
        await tx.member.update({
          where: { id: member.id },
          data: { phone: input.phone, updatedBy: name },
        });
        if (!changes.some((change) => change.startsWith('phone'))) {
          changes.push(`member register phone: ${member.phone || '—'} → ${input.phone || '—'}`);
        }
      }
      if (changes.length) {
        await this.audit.log(
          actor,
          { action: 'Updated own profile', module: MODULE, recordId: actor.id, detail: changes.join('; ') },
          tx,
        );
      }
      return {
        message: changes.length ? 'Your profile was saved.' : 'Nothing changed.',
        account: this.accounts.toDto(after),
      };
    });
  }

  /**
   * Changes the person's own password (matrix: "Change credentials", password
   * only). Every other device is signed out; this one gets a new token pair.
   */
  async changePassword(input: ChangePasswordDto, client: ClientInfo) {
    const actor = await this.actors.authorize('users.credentials.change');
    const account = await this.db.account.findUniqueOrThrow({ where: { id: actor.id } });
    if (!(await this.hasher.verify(input.current, account.passwordHash))) {
      throw new RuleException('Your current password is not correct.', {
        current: 'Your current password is not correct.',
      });
    }
    if (await this.hasher.verify(input.next, account.passwordHash)) {
      throw new RuleException('Choose a password different from the current one.', {
        next: 'Choose a password different from the current one.',
      });
    }
    const passwordHash = await this.hasher.hash(input.next);
    await this.db.$transaction(async (tx) => {
      await tx.account.update({
        where: { id: actor.id },
        data: { passwordHash, mustChangePassword: false },
      });
      await this.accounts.pushNotice(tx, actor.id, {
        kind: 'password',
        title: 'Your password was changed',
        detail:
          'You changed your password. If this was not you, ask the person who gave you access to reset it.',
      });
      await this.audit.log(
        actor,
        { action: 'Changed own password', module: MODULE, recordId: actor.id },
        tx,
      );
    });
    await this.tokens.revokeAll(actor.id);
    this.notifier.passwordChanged({ name: account.name, email: account.email });
    const tokens = await this.sessions.open(actor.id, client, 'password');
    return { message: 'Your password was changed.', ...tokens };
  }

  /**
   * Sets the person's profile photo (JPG, PNG or WebP, up to 2 MB, checked
   * from its bytes). It is kept like an uploaded document, for the person's
   * cooperative, so the people who can see them can see it. The earlier
   * photo is deleted.
   */
  async setPhoto(photo: UploadedFile | undefined) {
    const actor = await this.actors.authorize('users.profile.update');
    if (!photo?.buffer?.length) throw new RuleException('Choose a photo.', { photo: 'Choose a photo.' });
    if (photo.size > MAX_PHOTO_BYTES) throw new RuleException('The picture must be 2 MB or smaller.', { photo: 'Too large.' });
    const type = photoType(photo.buffer);
    if (!type) throw new RuleException('Choose a JPG, PNG or WebP picture.', { photo: 'Not a JPG, PNG or WebP picture.' });
    const before = await this.db.account.findUniqueOrThrow({ where: { id: actor.id } });
    return this.db.$transaction(async (tx) => {
      const file = await tx.storedFile.create({
        data: {
          name: `profile-photo.${type.ext}`,
          docType: PHOTO,
          size: photo.size,
          mime: type.mime,
          uploadedBy: actor.name,
          uploadedById: actor.id,
          cooperativeId: actor.cooperativeId || null,
          blob: { create: { content: new Uint8Array(photo.buffer) } },
        },
      });
      const after = await tx.account.update({ where: { id: actor.id }, data: { photoFileId: file.id } });
      await this.dropPhoto(tx, actor.id, before.photoFileId);
      await this.audit.log(
        actor,
        { action: before.photoFileId ? 'Changed own profile photo' : 'Added own profile photo', module: MODULE, recordId: actor.id },
        tx,
      );
      return { message: 'Your profile photo was saved.', account: this.accounts.toDto(after) };
    });
  }

  async removePhoto() {
    const actor = await this.actors.authorize('users.profile.update');
    const before = await this.db.account.findUniqueOrThrow({ where: { id: actor.id } });
    if (!before.photoFileId) return { message: 'You have no profile photo.', account: this.accounts.toDto(before) };
    return this.db.$transaction(async (tx) => {
      const after = await tx.account.update({ where: { id: actor.id }, data: { photoFileId: null } });
      await this.dropPhoto(tx, actor.id, before.photoFileId);
      await this.audit.log(actor, { action: 'Removed own profile photo', module: MODULE, recordId: actor.id }, tx);
      return { message: 'Your profile photo was removed.', account: this.accounts.toDto(after) };
    });
  }

  /** Deletes an earlier photo: only a photo the person uploaded as their own. */
  private async dropPhoto(tx: Tx, accountId: string, fileId: string | null) {
    if (!fileId) return;
    await tx.storedFile.deleteMany({ where: { id: fileId, uploadedById: accountId, docType: PHOTO } });
  }

  async dismissNotice(id: string) {
    const user = this.actors.user();
    const { count } = await this.db.accountNotice.deleteMany({ where: { id, accountId: user.id } });
    if (!count) throw RuleException.notFound('Notification not found.');
  }

  async session() {
    const user = this.actors.user();
    const row = await this.db.account.findUniqueOrThrow({ where: { id: user.id } });
    return this.accounts.session(toAuthUser(row));
  }
}
