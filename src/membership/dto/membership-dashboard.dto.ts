import { z } from 'zod';
import { MemberDto } from './member.dto.js';
import { BalanceDto, SharePaymentDto } from './share-capital.dto.js';
import { MemberDocumentDto } from './member-document.dto.js';

const period = z.object({ period: z.string(), amount: z.number(), payments: z.number() });

export const MembershipDashboardDto = z
  .object({
    members: z.object({
      total: z.number(),
      active: z.number(),
      pending: z.number(),
      inactive: z.number(),
      male: z.number(),
      female: z.number(),
      youth: z.number(),
      pendingNida: z.number(),
    }),
    shareCapital: z.object({
      /** Verified payments. */
      total: z.number(),
      awaitingVerification: z.number(),
      thisYear: z.number(),
      perMonth: z.array(period),
      perQuarter: z.array(period),
      perYear: z.array(period),
      /** Capital paid by each member, highest first. */
      individual: z.array(z.object({ member: z.string(), number: z.string(), shares: z.number(), paid: z.number(), due: z.number() })),
    }),
    certificates: z.object({ cards: z.number(), shareCertificates: z.number(), recognitions: z.number() }),
  })
  .meta({ id: 'MembershipDashboard' });

export const MyMembershipDto = z
  .object({
    member: MemberDto.nullable(),
    balance: BalanceDto.nullable(),
    payments: z.array(SharePaymentDto),
    documents: z.array(MemberDocumentDto),
  })
  .meta({ id: 'MyMembership' });
