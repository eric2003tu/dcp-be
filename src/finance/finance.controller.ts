import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Permission } from '../access/permission.decorator.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { idParam } from '../common/schemas.js';
import { FinanceService } from './finance.service.js';
import {
  BankAccountDto,
  BankAccountStatusDto,
  DecideTransferDto,
  FinanceDto,
  RequestTransferDto,
  ReverseTransactionDto,
  ReviewTransactionDto,
  SaveBankAccountDto,
  SaveTransactionDto,
  TransactionDto,
  TransactionQueryDto,
  TransferDto,
} from './dto/finance.dto.js';

const AccountResult = z.object({ message: z.string(), account: BankAccountDto });
const TxnResult = z.object({ message: z.string(), transaction: TransactionDto });
const TransferResult = z.object({ message: z.string(), transfer: TransferDto });
const VIEW = ['finance.transaction.view', 'finance.income.view', 'finance.income.record', 'finance.expense.record'];

@ApiTags('Finance · Accounts and transactions')
@ApiErrors()
@Controller('finance')
export class FinanceController {
  constructor(private readonly finance: FinanceService) {}

  @Get()
  @Permission(...VIEW)
  @ApiOperation({ summary: 'Bank accounts with balances, transactions and transfers in one call' })
  @ApiResult(FinanceDto)
  overview(@Query({ schema: TransactionQueryDto }) query: TransactionQueryDto) {
    return this.finance.overview(query);
  }

  // ── Bank accounts ──

  @Get('accounts')
  @Permission('finance.bank-account.view', 'finance.bank-account.set', 'finance.bank-account.approve', ...VIEW, 'finance.transfer.initiate')
  @ApiOperation({ summary: 'Bank accounts with their balance (numbers masked unless you set accounts)' })
  @ApiResult(BankAccountDto, { isArray: true })
  accounts() {
    return this.finance.accounts();
  }

  @Post('accounts')
  @Permission('finance.bank-account.set')
  @ApiOperation({ summary: 'Add a bank account (at least two Board signatories); the Chairperson approves it before money moves on it' })
  @ApiResult(AccountResult, { status: 201 })
  createAccount(@Body({ schema: SaveBankAccountDto }) body: SaveBankAccountDto) {
    return this.finance.saveAccount(null, body);
  }

  @Patch('accounts/:id')
  @Permission('finance.bank-account.set')
  @ApiOperation({ summary: 'Update a bank account (a new bank, number or signatory is approved again; the opening balance is locked once money moved)' })
  @ApiResult(AccountResult)
  updateAccount(@Param('id', { schema: idParam }) id: string, @Body({ schema: SaveBankAccountDto }) body: SaveBankAccountDto) {
    return this.finance.saveAccount(id, body);
  }

  @Post('accounts/:id/status')
  @HttpCode(200)
  @Permission('finance.bank-account.approve')
  @ApiOperation({ summary: 'Freeze, unfreeze or close an account (close only at a zero balance)' })
  @ApiResult(AccountResult)
  accountStatus(@Param('id', { schema: idParam }) id: string, @Body({ schema: BankAccountStatusDto }) body: BankAccountStatusDto) {
    return this.finance.setAccountStatus(id, body);
  }

  // ── Transactions ──

  @Get('transactions')
  @Permission(...VIEW)
  @ApiOperation({ summary: 'Transactions on the accounts in your scope (filter by account, dates, status)' })
  @ApiResult(TransactionDto, { isArray: true })
  transactions(@Query({ schema: TransactionQueryDto }) query: TransactionQueryDto) {
    return this.finance.transactions(query);
  }

  @Post('transactions')
  @Permission('finance.income.record', 'finance.expense.record')
  @ApiOperation({ summary: 'Record an income or expense on an account, with its receipt' })
  @ApiResult(TxnResult, { status: 201 })
  createTransaction(@Body({ schema: SaveTransactionDto }) body: SaveTransactionDto) {
    return this.finance.saveTransaction(null, body);
  }

  @Patch('transactions/:id')
  @Permission('finance.income.update', 'finance.expense.update')
  @ApiOperation({ summary: 'Update a transaction waiting for validation or returned' })
  @ApiResult(TxnResult)
  updateTransaction(@Param('id', { schema: idParam }) id: string, @Body({ schema: SaveTransactionDto }) body: SaveTransactionDto) {
    return this.finance.saveTransaction(id, body);
  }

  @Post('transactions/:id/review')
  @HttpCode(200)
  @Permission('finance.transaction.validate', 'finance.income.validate')
  @ApiOperation({ summary: 'Validate, return or reject a transaction (never your own, never past the balance; an expense once it is authorised)' })
  @ApiResult(TxnResult)
  review(@Param('id', { schema: idParam }) id: string, @Body({ schema: ReviewTransactionDto }) body: ReviewTransactionDto) {
    return this.finance.reviewTransaction(id, body);
  }

  @Post('transactions/:id/reverse')
  @HttpCode(200)
  @Permission('finance.transaction.validate')
  @ApiOperation({ summary: 'Reverse a validated transaction with an opposite entry' })
  @ApiResult(TxnResult.extend({ reversal: TransactionDto }))
  reverse(@Param('id', { schema: idParam }) id: string, @Body({ schema: ReverseTransactionDto }) body: ReverseTransactionDto) {
    return this.finance.reverseTransaction(id, body.reason);
  }

  // ── Transfers ──

  @Get('transfers')
  @Permission('finance.transaction.view', 'finance.transfer.initiate', 'finance.transfer.approve')
  @ApiOperation({ summary: "Transfers between the cooperative's accounts" })
  @ApiResult(TransferDto, { isArray: true })
  transfers() {
    return this.finance.transfers();
  }

  @Post('transfers')
  @Permission('finance.transfer.initiate')
  @ApiOperation({ summary: "Request a transfer between the cooperative's accounts" })
  @ApiResult(TransferResult, { status: 201 })
  requestTransfer(@Body({ schema: RequestTransferDto }) body: RequestTransferDto) {
    return this.finance.requestTransfer(body);
  }

  @Post('transfers/:id/decision')
  @HttpCode(200)
  @Permission('finance.transfer.approve')
  @ApiOperation({ summary: 'Approve (posts both sides at once) or reject a transfer' })
  @ApiResult(TransferResult)
  decide(@Param('id', { schema: idParam }) id: string, @Body({ schema: DecideTransferDto }) body: DecideTransferDto) {
    return this.finance.decideTransfer(id, body);
  }
}
