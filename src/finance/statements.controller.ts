import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Permission } from '../access/permission.decorator.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { idParam } from '../common/schemas.js';
import { StatementsService } from './statements.service.js';
import {
  BalanceLineDto,
  BalanceSheetDto,
  CalculateProfitDto,
  LedgerEntryDto,
  ProfitDto,
  ReviewStatementDto,
  SaveBalanceSheetDto,
  SaveLedgerEntryDto,
  SuggestionQueryDto,
} from './dto/statements.dto.js';

@ApiTags('Finance · Statements')
@ApiErrors()
@Controller('finance')
export class StatementsController {
  constructor(private readonly statements: StatementsService) {}

  // ── Profit ──

  @Get('profits')
  @Permission('finance.profit.view', 'finance.profit.calculate', 'finance.profit.validate')
  @ApiOperation({ summary: 'Profit statements' })
  @ApiResult(ProfitDto, { isArray: true })
  profits() {
    return this.statements.profits();
  }

  @Post('profits')
  @Permission('finance.profit.calculate')
  @ApiOperation({ summary: 'Auto-calculate the profit of a period (validated income − expenses)' })
  @ApiResult(z.object({ message: z.string(), profit: ProfitDto }), { status: 201 })
  calculate(@Body({ schema: CalculateProfitDto }) body: CalculateProfitDto) {
    return this.statements.calculateProfit(body);
  }

  @Post('profits/:id/review')
  @HttpCode(200)
  @Permission('finance.profit.validate')
  @ApiOperation({ summary: 'Validate or return a profit statement' })
  @ApiResult(z.object({ message: z.string(), profit: ProfitDto }))
  reviewProfit(@Param('id', { schema: idParam }) id: string, @Body({ schema: ReviewStatementDto }) body: ReviewStatementDto) {
    return this.statements.reviewProfit(id, body);
  }

  // ── Balance sheet ──

  @Get('balance-sheets')
  @Permission('finance.balance-sheet.view', 'finance.balance-sheet.record', 'finance.balance-sheet.validate')
  @ApiOperation({ summary: 'Balance sheets' })
  @ApiResult(BalanceSheetDto, { isArray: true })
  balanceSheets() {
    return this.statements.balanceSheets();
  }

  @Get('balance-sheets/suggestion')
  @Permission('finance.balance-sheet.record')
  @ApiOperation({ summary: 'Suggested lines from the records (bank balances, assets, receivables, debts, share capital)' })
  @ApiResult(z.object({ asOf: z.string(), lines: z.array(BalanceLineDto) }))
  suggestion(@Query({ schema: SuggestionQueryDto }) query: z.infer<typeof SuggestionQueryDto>) {
    return this.statements.suggestBalanceSheet(query.asOf);
  }

  @Post('balance-sheets')
  @Permission('finance.balance-sheet.record')
  @ApiOperation({ summary: 'Record a balance sheet' })
  @ApiResult(z.object({ message: z.string(), balanceSheet: BalanceSheetDto }), { status: 201 })
  createBalanceSheet(@Body({ schema: SaveBalanceSheetDto }) body: SaveBalanceSheetDto) {
    return this.statements.saveBalanceSheet(null, body);
  }

  @Patch('balance-sheets/:id')
  @Permission('finance.balance-sheet.update')
  @ApiOperation({ summary: 'Update a balance sheet not yet validated' })
  @ApiResult(z.object({ message: z.string(), balanceSheet: BalanceSheetDto }))
  updateBalanceSheet(@Param('id', { schema: idParam }) id: string, @Body({ schema: SaveBalanceSheetDto }) body: SaveBalanceSheetDto) {
    return this.statements.saveBalanceSheet(id, body);
  }

  @Post('balance-sheets/:id/review')
  @HttpCode(200)
  @Permission('finance.balance-sheet.validate')
  @ApiOperation({ summary: 'Validate (assets = liabilities + equity) or return a balance sheet' })
  @ApiResult(z.object({ message: z.string(), balanceSheet: BalanceSheetDto }))
  reviewBalanceSheet(@Param('id', { schema: idParam }) id: string, @Body({ schema: ReviewStatementDto }) body: ReviewStatementDto) {
    return this.statements.reviewBalanceSheet(id, body);
  }

  // ── Ledger ──

  @Get('ledger')
  @Permission('finance.ledger.view', 'finance.ledger.record', 'finance.ledger.validate')
  @ApiOperation({ summary: 'Ledger book entries, newest first, with the running balance' })
  @ApiResult(LedgerEntryDto, { isArray: true })
  ledger() {
    return this.statements.ledger();
  }

  @Post('ledger')
  @Permission('finance.ledger.record')
  @ApiOperation({ summary: 'Record a ledger entry (debit or credit)' })
  @ApiResult(z.object({ message: z.string(), entry: LedgerEntryDto }), { status: 201 })
  createEntry(@Body({ schema: SaveLedgerEntryDto }) body: SaveLedgerEntryDto) {
    return this.statements.saveLedgerEntry(null, body);
  }

  @Patch('ledger/:id')
  @Permission('finance.ledger.update')
  @ApiOperation({ summary: 'Update a ledger entry not yet validated' })
  @ApiResult(z.object({ message: z.string(), entry: LedgerEntryDto }))
  updateEntry(@Param('id', { schema: idParam }) id: string, @Body({ schema: SaveLedgerEntryDto }) body: SaveLedgerEntryDto) {
    return this.statements.saveLedgerEntry(id, body);
  }

  @Post('ledger/:id/review')
  @HttpCode(200)
  @Permission('finance.ledger.validate')
  @ApiOperation({ summary: 'Validate or return a ledger entry' })
  @ApiResult(z.object({ message: z.string(), entry: LedgerEntryDto }))
  reviewEntry(@Param('id', { schema: idParam }) id: string, @Body({ schema: ReviewStatementDto }) body: ReviewStatementDto) {
    return this.statements.reviewLedgerEntry(id, body);
  }
}
