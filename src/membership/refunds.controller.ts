import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Permission } from '../access/permission.decorator.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { idParam } from '../common/schemas.js';
import { ShareCapitalService } from './share-capital.service.js';
import { PayRefundDto, RefundDecisionDto, RefundDto, RequestPayoutDto } from './dto/share-capital.dto.js';

type Payout = Awaited<ReturnType<ShareCapitalService['payouts']>>[number];

const toRefund = (row: Payout): RefundDto => ({
  id: row.id,
  member: row.member,
  status: row.status,
  reason: row.reason,
  shares: row.capital,
  profitShare: row.profit,
  losses: row.losses,
  otherDividends: row.otherDividends,
  total: row.total,
  refundOn: row.refundAt ? new Date(Date.parse(row.refundAt) + 2 * 3_600_000).toISOString().slice(0, 10) : '',
  decidedBy: row.decidedBy,
  paidBy: row.paidBy,
  documents: row.documents,
});
const answer = ({ message, payout }: { message: string; payout: Payout }) => ({ message, refund: toRefund(payout) });
const Result = z.object({ message: z.string(), refund: RefundDto });

/** The hour members collect a refund when only the day is given (Kigali time). */
const REFUND_HOUR = '09:00';

/**
 * Share refunds (R4): the returns of shares of `/membership/payouts`, with
 * every part of the amount shown and a day instead of a date and time. Both
 * addresses work on the same requests.
 */
@ApiTags('Membership · Share capital')
@ApiErrors()
@Controller('membership/refunds')
export class RefundsController {
  constructor(private readonly shares: ShareCapitalService) {}

  @Get()
  @Permission('membership.payout.calculate', 'membership.payout.view', 'membership.refund.approve', 'membership.refund.pay')
  @ApiOperation({ summary: 'Share refunds: your own, or all in scope for the Board, the Accountant and RCA' })
  @ApiResult(RefundDto, { isArray: true })
  async list() {
    return (await this.shares.payouts()).map(toRefund);
  }

  @Post()
  @Permission('membership.payout.calculate')
  @ApiOperation({ summary: 'Ask for your shares back (total = shares + profit share − losses + other dividends)' })
  @ApiResult(Result, { status: 201 })
  async request(@Body({ schema: RequestPayoutDto }) body: RequestPayoutDto) {
    return answer(await this.shares.requestPayout(body.reason, body.documents));
  }

  @Post(':id/decision')
  @HttpCode(200)
  @Permission('membership.refund.approve')
  @ApiOperation({ summary: 'Board Chair: approve a refund with its day, or reject it with a reason' })
  @ApiResult(Result)
  async decide(@Param('id', { schema: idParam }) id: string, @Body({ schema: RefundDecisionDto }) body: RefundDecisionDto) {
    return answer(
      await this.shares.decidePayout(id, {
        decision: body.decision,
        reason: body.reason,
        ...(body.refundOn ? { refundAt: `${body.refundOn}T${REFUND_HOUR}` } : {}),
      }),
    );
  }

  @Post(':id/pay')
  @HttpCode(200)
  @Permission('membership.refund.pay')
  @ApiOperation({ summary: 'Accountant: record that an approved refund was paid (never by whoever approved it)' })
  @ApiResult(Result)
  async pay(@Param('id', { schema: idParam }) id: string, @Body({ schema: PayRefundDto }) body: PayRefundDto) {
    return answer(await this.shares.markPayoutPaid(id, body));
  }
}
