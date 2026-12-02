import { z } from 'zod';
import { recordMetaSchema } from '../../common/schemas.js';

export const DOCUMENT_KINDS = ['card', 'share', 'recognition'] as const;
export type MemberDocumentKind = (typeof DOCUMENT_KINDS)[number];

export const DOCUMENT_LABEL: Record<MemberDocumentKind, string> = {
  card: 'Membership card',
  share: 'Shareholder certificate',
  recognition: 'Recognition certificate',
};

export const RECOGNITION_TITLES = [
  'Outstanding member',
  'Full share capital paid',
  'Loyal member',
  'Best producer',
  'Community service',
] as const;

export const IssueDocumentDto = z
  .object({
    kind: z.enum(DOCUMENT_KINDS, 'Choose what to issue.'),
    member: z.string().trim().min(1, 'Choose a member of the cooperative.'),
    /** Recognition only. */
    title: z.string().trim().max(120).default(''),
    period: z.string().trim().max(40).default(''),
    reason: z.string().trim().max(2000).default(''),
  })
  .meta({ id: 'IssueDocument' });
export type IssueDocumentDto = z.infer<typeof IssueDocumentDto>;

export const MemberDocumentDto = recordMetaSchema
  .extend({
    kind: z.enum(DOCUMENT_KINDS),
    /** e.g. CARD-2026-001, CERT-2026-031, REC-2026-002 */
    number: z.string(),
    member: z.string(),
    memberNumber: z.string(),
    cooperative: z.string(),
    shares: z.number(),
    value: z.number(),
    title: z.string(),
    period: z.string(),
    reason: z.string(),
    validUntil: z.string(),
    issuedBy: z.string(),
    issuedByRole: z.string(),
    issuedOn: z.string(),
    chairperson: z.string(),
    secretary: z.string(),
    status: z.enum(['Issued', 'Replaced']),
  })
  .meta({ id: 'MemberDocument' });
export type MemberDocumentDto = z.infer<typeof MemberDocumentDto>;

export const MemberStandingDto = z
  .object({
    name: z.string(),
    number: z.string(),
    status: z.string(),
    shares: z.number(),
    due: z.number(),
    paid: z.number(),
    fullyPaid: z.boolean(),
  })
  .meta({ id: 'MemberStanding' });
export type MemberStandingDto = z.infer<typeof MemberStandingDto>;
