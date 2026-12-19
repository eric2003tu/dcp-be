import type { ActorService } from '../access/actor.service.js';
import type { NoticesService } from '../accounts/notices.service.js';
import type { AuditService } from '../audit/audit.service.js';
import { RuleException } from '../common/rule.exception.js';
import type { PrismaService } from '../database/prisma.service.js';
import type { FilesService } from '../files/files.service.js';
import type { SaveRuleDocumentDto } from './dto/rule-document.dto.js';
import { RuleDocumentsService } from './rule-documents.service.js';

const AT = new Date('2026-12-08T09:00:00.000Z');
const NATIONAL = 'governance.rules.national';
const COOPERATIVE = 'governance.rules.cooperative';

const stored = (data: Record<string, unknown> = {}) => ({
  id: 'RD-0001',
  scope: 'cooperative',
  cooperativeId: 'coop-1',
  cooperative: { name: 'Abakundakawa' },
  title: 'Internal rules 2025',
  category: 'Internal rules and regulations',
  version: '2025',
  effectiveFrom: AT,
  adoptedOn: null,
  summary: '',
  status: 'In force',
  statusReason: '',
  files: [],
  replaces: '',
  uploadedBy: 'Claudine',
  uploadedAt: AT,
  updatedBy: 'Claudine',
  updatedAt: AT,
  ...data,
});
type Stored = ReturnType<typeof stored>;

const input = (data: Partial<SaveRuleDocumentDto> = {}): SaveRuleDocumentDto => ({
  scope: 'cooperative',
  cooperativeId: '',
  title: 'Internal rules 2026',
  category: 'Internal rules and regulations',
  version: '2026',
  effectiveFrom: '2026-12-15',
  adoptedOn: '',
  summary: '',
  status: 'Draft',
  replaces: '',
  files: { keep: [], added: [{ name: 'rules.pdf' }] } as unknown as SaveRuleDocumentDto['files'],
  ...data,
});

/** A small table of documents behind the service. */
function setup({ held = [COOPERATIVE], cooperativeId = 'coop-1', rows = [stored()] as Stored[], files = [{ name: 'rules.pdf' }] as unknown[] } = {}) {
  const table = new Map(rows.map((item) => [item.id, item]));
  const ruleDocument = {
    findUnique: vi.fn(({ where }: { where: { id: string } }) => Promise.resolve(table.get(where.id) ?? null)),
    findMany: vi.fn(({ where }: { where: { id: { not: string }; OR: Partial<Stored>[] } }) =>
      Promise.resolve(
        [...table.values()].filter(
          (item) =>
            item.status === 'In force' &&
            item.id !== where.id.not &&
            where.OR.some((some) => Object.entries(some).every(([key, value]) => item[key as keyof Stored] === value)),
        ),
      ),
    ),
    create: vi.fn(({ data }: { data: Partial<Stored> }) => Promise.resolve(table.set(data.id!, stored(data)))),
    update: vi.fn(({ where, data }: { where: { id: string }; data: Partial<Stored> }) => {
      const next = { ...table.get(where.id)!, ...data };
      table.set(where.id, next);
      return Promise.resolve(next);
    }),
  };
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ id: 'RD-0001' }]),
    $executeRaw: vi.fn(),
    cooperative: { findUnique: vi.fn().mockResolvedValue({ id: 'coop-1' }) },
    counter: { upsert: vi.fn().mockResolvedValue({ value: 2 }) },
    ruleDocument,
  };
  const actor = { id: 'acc', name: 'Claudine', group: 'Board of Directors', cooperativeId, scope: cooperativeId ? [cooperativeId] : 'all', deputy: false };
  const actors = {
    authorize: vi.fn((...keys: string[]) =>
      keys.some((key) => held.includes(key) || key === 'governance.rules.view') ? Promise.resolve(actor) : Promise.reject(RuleException.forbidden('Not allowed.')),
    ),
    can: vi.fn((key: string) => Promise.resolve(held.includes(key))),
  };
  const notices = { toHolders: vi.fn() };
  const service = new RuleDocumentsService(
    { $transaction: (work: (client: typeof tx) => unknown) => Promise.resolve(work(tx)), ruleDocument } as unknown as PrismaService,
    actors as unknown as ActorService,
    { log: vi.fn() } as unknown as AuditService,
    { attach: vi.fn().mockResolvedValue(files) } as unknown as FilesService,
    notices as unknown as NoticesService,
  );
  return { service, table, ruleDocument, notices };
}

describe('RuleDocumentsService', () => {
  it('puts a new text in force and archives the one it takes the place of', async () => {
    const { service, table, notices } = setup();
    const { document } = await service.create(input({ status: 'In force' }));
    expect(document).toMatchObject({ status: 'In force', cooperativeId: 'coop-1' });
    expect(table.get('RD-0001')).toMatchObject({ status: 'Archived', statusReason: `Replaced by ${document.id}, version 2026` });
    expect(notices.toHolders).toHaveBeenCalledOnce();
  });

  it('keeps every national text in force unless the new one replaces it', async () => {
    const law = stored({ scope: 'national', cooperativeId: null, category: 'Law', title: 'Law on cooperatives' });
    const { service, table } = setup({ held: [NATIONAL], cooperativeId: '', rows: [law] });
    const text = { scope: 'national', category: 'Law', title: 'Law on labour', status: 'In force' } as const;
    await service.create(input(text));
    expect(table.get('RD-0001')).toMatchObject({ status: 'In force' });
    await service.create(input({ ...text, replaces: 'RD-0001' }));
    expect(table.get('RD-0001')).toMatchObject({ status: 'Archived' });
  });

  it('lets each kind of text be managed only by its own holders', async () => {
    await expect(setup().service.create(input({ scope: 'national', category: 'Law' }))).rejects.toMatchObject({ status: 403 });
    const law = stored({ scope: 'national', cooperativeId: null, category: 'Law' });
    await expect(setup({ rows: [law] }).service.setStatus('RD-0001', { status: 'Archived', reason: 'Old text' })).rejects.toMatchObject({ status: 403 });
  });

  it('refuses a document without a file, of another kind, or adopted in the future', async () => {
    await expect(setup({ files: [] }).service.create(input())).rejects.toMatchObject({ fields: { files: expect.any(String) } });
    await expect(setup().service.create(input({ category: 'Law', adoptedOn: '2099-01-01' }))).rejects.toMatchObject({
      fields: { category: expect.any(String), adoptedOn: expect.any(String) },
    });
  });

  it('never brings an archived text back, nor one in force back to a draft', async () => {
    const archived = setup({ rows: [stored({ status: 'Archived' })] });
    await expect(archived.service.setStatus('RD-0001', { status: 'In force', reason: '' })).rejects.toMatchObject({ status: 409 });
    await expect(setup().service.update('RD-0001', input())).rejects.toMatchObject({ status: 409 });
  });

  it('shows drafts only to the people who manage them, and only one’s own cooperative', async () => {
    const reader = setup({ held: [] });
    reader.ruleDocument.findMany.mockResolvedValue([]);
    await reader.service.list({ cooperativeId: 'coop-2' });
    const asked = JSON.stringify(reader.ruleDocument.findMany.mock.calls[0]![0].where);
    expect(asked).toContain('"cooperativeId":"coop-1","status":{"not":"Draft"}');
    expect(asked).not.toContain('coop-2');
  });
});
