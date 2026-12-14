import { Body, Controller, Get, HttpCode, Param, Post, Put } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Permission, SignedIn } from '../access/permission.decorator.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { idParam } from '../common/schemas.js';
import { ShareCapitalService } from './share-capital.service.js';
import {
  AddPaymentProofDto,
  BalanceDto,
  BuySharesDto,
  DividendDto,
  PayInstallmentDto,
  PayoutDto,
  PayoutDecisionDto,
  PayoutEstimateDto,
  PublishOfferDto,
  RequestPayoutDto,
  ShareOfferDto,
  SharePaymentDto,
  ShareValueDto,
  VerifyPaymentDto,
} from './dto/share-capital.dto.js';

const PaymentResult = z.object({ message: z.string(), payment: SharePaymentDto });
const OfferResult = z.object({ message: z.string(), offer: ShareOfferDto });
const PayoutResult = z.object({ message: z.string(), payout: PayoutDto });

@ApiTags('Membership · Share capital')
@ApiErrors()
@Controller('membership')
export class ShareCapitalController {
  constructor(private readonly shares: ShareCapitalService) {}

  @Put('share-value')
  @Permission('membership.share-value.set')
  @ApiOperation({ summary: 'Set the value of one share (not while an offer is open)' })
  @ApiResult(z.object({ message: z.string(), shareValue: z.number() }))
  setShareValue(@Body({ schema: ShareValueDto }) body: ShareValueDto) {
    return this.shares.setShareValue(body.shareValue);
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
  @Permission('membership.contribution.view', 'membership.contribution.verify')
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
  @Permission('membership.contribution.installment')
  @ApiOperation({ summary: 'Pay an installment of the shares you still owe' })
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
  @Permission('membership.contribution.verify')
  @ApiOperation({ summary: 'Board: confirm a payment was received (shares are added), or reject it' })
  @ApiResult(PaymentResult)
  verify(@Param('reference', { schema: idParam }) reference: string, @Body({ schema: VerifyPaymentDto }) body: VerifyPaymentDto) {
    return this.shares.verifyPayment(reference, body);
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
  @Permission('membership.payout.view', 'membership.payout.calculate', 'membership.payout.decide')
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
    return this.shares.requestPayout(body.reason);
  }

  @Post('payouts/:id/decision')
  @HttpCode(200)
  @Permission('membership.payout.decide')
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
  @Permission('finance.transaction.validate')
  @ApiOperation({ summary: 'Mark an approved return of shares as paid' })
  @ApiResult(PayoutResult)
  paid(@Param('id', { schema: idParam }) id: string) {
    return this.shares.markPayoutPaid(id);
  }
}
