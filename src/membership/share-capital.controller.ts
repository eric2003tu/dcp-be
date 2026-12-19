import { Body, Controller, Get, HttpCode, Param, Post, Put } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Permission, SignedIn } from '../access/permission.decorator.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { idParam } from '../common/schemas.js';
import { CommitmentsService } from './commitments.service.js';
import { PaymentChainService, type PaymentStep } from './payment-chain.service.js';
import { ShareCapitalService } from './share-capital.service.js';
import { ShareValueService } from './share-value.service.js';
import {
  AddPaymentProofDto,
  BalanceDto,
  BuySharesDto,
  CreateCommitmentDto,
  DividendDto,
  PayInstallmentDto,
  PaymentStepDto,
  PayoutDto,
  PayoutDecisionDto,
  PayoutEstimateDto,
  PayRefundDto,
  PublishOfferDto,
  RequestPayoutDto,
  ShareCommitmentDto,
  ShareOfferDto,
  SharePaymentDto,
  ShareValueChangeDto,
  ShareValueDecisionDto,
  ShareValueDto,
} from './dto/share-capital.dto.js';

const PaymentResult = z.object({ message: z.string(), payment: SharePaymentDto });
const OfferResult = z.object({ message: z.string(), offer: ShareOfferDto });
const PayoutResult = z.object({ message: z.string(), payout: PayoutDto });

@ApiTags('Membership · Share capital')
@ApiErrors()
@Controller('membership')
export class ShareCapitalController {
  constructor(
    private readonly shares: ShareCapitalService,
    private readonly values: ShareValueService,
    private readonly chain: PaymentChainService,
    private readonly commitments: CommitmentsService,
  ) {}

  @Get('share-value')
  @Permission('membership.share-value.set', 'membership.offer.publish', 'membership.contribution.view')
  @ApiOperation({ summary: 'The value of one share, and the changes asked for' })
  @ApiResult(z.object({ shareValue: z.number(), setBy: z.string(), setAt: z.string(), changes: z.array(ShareValueChangeDto) }))
  shareValue() {
    return this.values.get();
  }

  @Put('share-value')
  @Permission('membership.share-value.set')
  @ApiOperation({
    summary: 'Set the value of one share (not while an offer is open)',
    description:
      'The Board Chair’s value applies at once. Anyone else allowed to enter it gives the General Assembly resolution number, and the value applies once the Chair approves it.',
  })
  @ApiResult(z.object({ message: z.string(), shareValue: z.number(), change: ShareValueChangeDto.optional() }))
  setShareValue(@Body({ schema: ShareValueDto }) body: ShareValueDto) {
    return this.values.set(body);
  }

  @Post('share-value/:id/decision')
  @HttpCode(200)
  @Permission('membership.offer.publish')
  @ApiOperation({ summary: 'Board Chair: approve or reject a new share value' })
  @ApiResult(z.object({ message: z.string(), shareValue: z.number(), change: ShareValueChangeDto }))
  decideShareValue(@Param('id', { schema: idParam }) id: string, @Body({ schema: ShareValueDecisionDto }) body: ShareValueDecisionDto) {
    return this.values.decide(id, body);
  }

  @Get('commitments')
  @Permission('membership.contribution.view', 'membership.commitment.record', 'membership.contribution.sc-verify', 'membership.contribution.approve')
  @ApiOperation({ summary: 'Share commitments: your own, or the cooperative’s for whoever handles payments' })
  @ApiResult(ShareCommitmentDto, { isArray: true })
  listCommitments() {
    return this.commitments.list();
  }

  @Post('commitments')
  @Permission('membership.contribution.full', 'membership.contribution.installment', 'membership.commitment.record')
  @ApiOperation({
    summary: 'Commit to shares with a payment plan and the first payment',
    description:
      'The member for themself, or the Manager, Accountant or Cashier for an active member. The plan has 1 to 5 equal installments, weekly or monthly, the first due today. Shares held, waiting and new together stay within RCA’s limit.',
  })
  @ApiResult(z.object({ message: z.string(), commitment: ShareCommitmentDto }), { status: 201 })
  createCommitment(@Body({ schema: CreateCommitmentDto }) body: CreateCommitmentDto) {
    return this.commitments.create(body);
  }

  @Get('offers')
  @SignedIn()
  @ApiOperation({ summary: 'Share offers of the cooperatives in your scope' })
  @ApiResult(ShareOfferDto, { isArray: true })
  offers() {
    return this.shares.offers();
  }

  @Post('offers')
  @Permission('membership.offer.publish')
  @ApiOperation({ summary: 'Publish a share offer (one open offer at a time)' })
  @ApiResult(OfferResult, { status: 201 })
  publishOffer(@Body({ schema: PublishOfferDto }) body: PublishOfferDto) {
    return this.shares.publishOffer(body);
  }

  @Post('offers/:id/close')
  @HttpCode(200)
  @Permission('membership.offer.publish')
  @ApiOperation({ summary: 'Close a share offer' })
  @ApiResult(OfferResult)
  closeOffer(@Param('id', { schema: idParam }) id: string) {
    return this.shares.closeOffer(id);
  }

  @Get('payments')
  @Permission(
    'membership.contribution.view',
    'membership.contribution.verify',
    'membership.contribution.sc-verify',
    'membership.contribution.approve',
    'membership.commitment.record',
  )
  @ApiOperation({ summary: 'Share payments: your own, or all in scope for the Board and oversight' })
  @ApiResult(SharePaymentDto, { isArray: true })
  payments() {
    return this.shares.payments();
  }

  @Get('balance')
  @Permission('membership.contribution.view', 'membership.contribution.full', 'membership.contribution.installment')
  @ApiOperation({ summary: 'What you owe on your shares and what you have paid' })
  @ApiResult(BalanceDto)
  balance() {
    return this.shares.myBalance();
  }

  @Post('payments/buy')
  @Permission('membership.contribution.full', 'membership.contribution.installment')
  @ApiOperation({ summary: 'Buy shares from the open offer and record the first payment' })
  @ApiResult(PaymentResult, { status: 201 })
  buy(@Body({ schema: BuySharesDto }) body: BuySharesDto) {
    return this.shares.buyShares(body);
  }

  @Post('payments/installment')
  @Permission('membership.contribution.installment', 'membership.commitment.record')
  @ApiOperation({
    summary: 'Pay an installment of the shares you still owe',
    description: 'With `memberNumber`, the Manager, Accountant or Cashier records a payment the member made.',
  })
  @ApiResult(PaymentResult, { status: 201 })
  installment(@Body({ schema: PayInstallmentDto }) body: PayInstallmentDto) {
    return this.shares.payInstallment(body);
  }

  @Post('payments/:reference/proof')
  @HttpCode(200)
  @Permission('membership.contribution.full', 'membership.contribution.installment')
  @ApiOperation({
    summary: 'Add proof to your own payment while it waits for verification',
    description: 'Upload the documents first (POST /files), then send their ids in `proof.added`. They are added to the proof the payment already has.',
  })
  @ApiResult(PaymentResult)
  addProof(@Param('reference', { schema: idParam }) reference: string, @Body({ schema: AddPaymentProofDto }) body: AddPaymentProofDto) {
    return this.shares.addProof(reference, body);
  }

  @Post('payments/:reference/verify')
  @HttpCode(200)
  @Permission('membership.contribution.sc-verify')
  @ApiOperation({ summary: 'Supervisory Committee: verify a payment and send it to the Board Chair' })
  @ApiResult(PaymentResult)
  verify(@Param('reference', { schema: idParam }) reference: string, @Body({ schema: PaymentStepDto }) body: PaymentStepDto) {
    return this.chain.move(reference, 'verify', body);
  }

  @Post('payments/:reference/:step')
  @HttpCode(200)
  @Permission('membership.contribution.approve')
  @ApiOperation({
    summary: 'Board Chair: approve a verified payment, return it to the Committee or reject it',
    description:
      '`step` is approve, return or reject (the last two with a reason). An approved payment counts: shares are added, and once everything is paid the membership card and share certificate are issued.',
  })
  @ApiResult(PaymentResult)
  decidePayment(
    @Param('reference', { schema: idParam }) reference: string,
    @Param('step', { schema: z.enum(['approve', 'return', 'reject']) }) step: PaymentStep,
    @Body({ schema: PaymentStepDto }) body: PaymentStepDto,
  ) {
    return this.chain.move(reference, step, body);
  }

  @Get('dividends')
  @Permission('membership.contribution.view', 'membership.payout.calculate')
  @ApiOperation({
    summary: 'Your dividends: 30% of each year’s validated net profit, by the shares you held at year end',
    description: 'Declared once the year is over and its profit validated; Provisional while the year runs.',
  })
  @ApiResult(DividendDto, { isArray: true })
  dividends() {
    return this.shares.dividends();
  }

  @Get('payouts')
  @Permission('membership.payout.view', 'membership.payout.calculate', 'membership.payout.decide', 'membership.refund.approve', 'membership.refund.pay')
  @ApiOperation({ summary: 'Share capital returned to members (yours, or all for the Board)' })
  @ApiResult(PayoutDto, { isArray: true })
  payouts() {
    return this.shares.payouts();
  }

  @Get('payouts/estimate')
  @Permission('membership.payout.calculate')
  @ApiOperation({ summary: 'Your shares plus profit, auto-calculated' })
  @ApiResult(PayoutEstimateDto)
  estimate() {
    return this.shares.estimate();
  }

  @Post('payouts')
  @Permission('membership.payout.calculate')
  @ApiOperation({ summary: 'Ask for your shares and profit to be returned (the Board approves it)' })
  @ApiResult(PayoutResult, { status: 201 })
  requestPayout(@Body({ schema: RequestPayoutDto }) body: RequestPayoutDto) {
    return this.shares.requestPayout(body.reason, body.documents);
  }

  @Post('payouts/:id/decision')
  @HttpCode(200)
  @Permission('membership.payout.decide', 'membership.refund.approve')
  @ApiOperation({
    summary: 'Board: approve a return of shares with the refund date and time, or reject it with a reason',
    description: 'The member is notified in DCS and by email. A time without a zone is Kigali time.',
  })
  @ApiResult(PayoutResult)
  decide(@Param('id', { schema: idParam }) id: string, @Body({ schema: PayoutDecisionDto }) body: PayoutDecisionDto) {
    return this.shares.decidePayout(id, body);
  }

  @Post('payouts/:id/paid')
  @HttpCode(200)
  @Permission('membership.refund.pay', 'finance.transaction.validate')
  @ApiOperation({
    summary: 'Mark an approved return of shares as paid',
    description: 'Never by whoever approved it. The shares are returned and the membership ends.',
  })
  @ApiResult(PayoutResult)
  paid(@Param('id', { schema: idParam }) id: string, @Body({ schema: PayRefundDto.default({ paidOn: '', reference: '' }) }) body: PayRefundDto) {
    return this.shares.markPayoutPaid(id, body);
  }
}
