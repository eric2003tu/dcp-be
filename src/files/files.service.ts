import path from 'node:path';
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import type { Db } from '../database/tx.js';
import { ActorService } from '../access/actor.service.js';
import { RuleException } from '../common/rule.exception.js';
import { inScope, type Actor } from '../common/actor.js';
import { iso } from '../common/dates.js';
import type { FileRef, FilesInput } from '../common/schemas.js';
import { ACCEPTED, EXTENSIONS, MAX_FILE_BYTES, MAX_FILES } from './dto/files.dto.js';

export type UploadedFile = { originalname: string; mimetype: string; size: number; buffer: Buffer };

const toRef = (row: {
  id: string;
  name: string;
  docType: string;
  size: number;
  mime: string;
  uploadedBy: string;
  uploadedAt: Date;
}): FileRef => ({
  id: row.id,
  name: row.name,
  docType: row.docType,
  size: row.size,
  mime: row.mime,
  uploadedBy: row.uploadedBy,
  uploadedAt: iso(row.uploadedAt),
});

/**
 * Uploaded documents, kept in the database (description and bytes apart).
 * Each records who uploaded it and for which cooperative, so downloads are
 * checked against the reader's scope.
 */
@Injectable()
export class FilesService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
  ) {}

  /** Checks type and size of every file first: nothing is saved if any is refused. */
  async upload(files: UploadedFile[], types: string[]): Promise<FileRef[]> {
    const actor = await this.actors.authorize('general.upload');
    if (!files.length) throw new RuleException('Choose at least one document.', { files: 'Required.' });
    if (files.length > MAX_FILES) throw new RuleException(`Attach at most ${MAX_FILES} documents at a time.`);
    const checked = files.map((file, index) => {
      const name = path.basename(file.originalname).slice(0, 160);
      const ext = path.extname(name).toLowerCase();
      const allowed = ACCEPTED[file.mimetype];
      if (!EXTENSIONS.includes(ext) || (allowed && !allowed.includes(ext)) || (!allowed && file.mimetype !== 'application/octet-stream')) {
        throw new RuleException(`“${name}” is not an accepted document. Use PDF, Word, Excel, CSV, JPG or PNG.`, {
          files: 'Not an accepted document type.',
        });
      }
      if (file.size > MAX_FILE_BYTES) throw new RuleException(`“${name}” is larger than 10 MB.`, { files: 'File too large.' });
      const docType = (types[index] ?? '').trim().slice(0, 80);
      if (!docType) throw new RuleException(`Choose the document type of “${name}”.`, { types: 'Type required.' });
      const mime = allowed ? file.mimetype : (Object.entries(ACCEPTED).find(([, exts]) => exts.includes(ext))?.[0] ?? file.mimetype);
      return { file, name, docType, mime };
    });
    const saved = await this.db.$transaction(async (tx) => {
      const rows = [];
      for (const { file, name, docType, mime } of checked) {
        rows.push(
          await tx.storedFile.create({
            data: {
              name,
              docType,
              size: file.size,
              mime,
              uploadedBy: actor.name,
              uploadedById: actor.id,
              cooperativeId: actor.cooperativeId || null,
              blob: { create: { content: new Uint8Array(file.buffer) } },
            },
          }),
        );
      }
      return rows;
    });
    return saved.map(toRef);
  }

  /** A file and its bytes for a reader whose scope covers its cooperative. */
  async download(id: string) {
    const actor = await this.actors.current();
    const file = await this.db.storedFile.findUnique({ where: { id }, include: { blob: true } });
    if (!file?.blob) throw RuleException.notFound('Document not found.');
    if (file.cooperativeId && !inScope(actor.scope, file.cooperativeId)) {
      throw RuleException.forbidden('You may not open this document.');
    }
    return { file, bytes: Buffer.from(file.blob.content) };
  }

  /**
   * The documents a record keeps after an edit: those it had and the form
   * kept, plus the ones just uploaded by the same person for the same
   * cooperative.
   */
  async attach(db: Db, actor: Actor, input: FilesInput, existing: FileRef[] = []): Promise<FileRef[]> {
    const kept = existing.filter((file) => input.keep.includes(file.id));
    if (!input.added.length) return kept;
    const rows = await db.storedFile.findMany({ where: { id: { in: input.added } } });
    if (rows.length !== new Set(input.added).size) throw new RuleException('An attached document no longer exists. Upload it again.');
    for (const row of rows) {
      if (row.uploadedById !== actor.id || (row.cooperativeId ?? '') !== actor.cooperativeId) {
        throw RuleException.forbidden('Attach documents you uploaded yourself.');
      }
    }
    return [...kept, ...rows.map(toRef)];
  }

  /** FileRefs stored in a JSON column. */
  static refs(value: unknown): FileRef[] {
    return Array.isArray(value) ? (value as FileRef[]) : [];
  }
}
