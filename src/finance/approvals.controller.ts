import { Body, Controller, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Permission } from '../access/permission.decorator.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { idParam } from '../common/schemas.js';
import { DividendsService } from './dividends.service.js';
import { FinanceService } from './finance.service.js';
import {
  AuthoriseExpenseDto,
  BankAccountDto,
  DecideAccountDto,
  FinanceSettingsDto,
  SaveFinanceSettingsDto,
  TransactionDto,
} from './dto/finance.dto.js';
import {
  CalculateDividendsDto,
  DecideDividendsDto,
  DividendQueryDto,
  DividendYearDto,
  PayDividendsDto,
  yearParam,
} from './dto/dividends.dto.js';

const DividendResult = z.object({ message: z.string(), dividend: DividendYearDto });

/** Roles review R12 to R14: expense authorisation, bank account approval and dividends. */
@ApiTags('Finance · Approvals and dividends')
@ApiErrors()
@Controller('finance')
export class FinanceApprovalsController {
  constructor(
    private readonly finance: FinanceService,
    private readonly dividends: DividendsService,
  ) {}

  @Post('transactions/:id/authorise')
  @HttpCode(200)
  @Permission('finance.expense.authorise')
  @ApiOperation({ summary: "Authorise an expense before it is paid (the Manager up to the cooperative's limit, the Chairperson above it; never your own)" })
  @ApiResult(z.object({ message: z.string(), transaction: TransactionDto }))
  authorise(@Param('id', { schema: idParam }) id: string, @Body({ schema: AuthoriseExpenseDto }) body: AuthoriseExpenseDto) {
    return this.finance.authoriseExpense(id, body);
  }

  @Get('settings')
  @Permission('finance.transaction.view', 'finance.expense.authorise', 'finance.expense.record', 'finance.transaction.validate')
  @ApiOperation({ summary: "The cooperative's expense approval limit and the Board resolution that set it" })
  @ApiResult(FinanceSettingsDto)
  settings() {
    return this.finance.settings();
  }

  @Put('settings')
  @Permission('finance.transaction.validate')
  @ApiOperation({ summary: 'Set the expense approval limit from a Board resolution' })
  @ApiResult(z.object({ message: z.string(), settings: FinanceSettingsDto }))
  saveSettings(@Body({ schema: SaveFinanceSettingsDto }) body: SaveFinanceSettingsDto) {
    return this.finance.saveSettings(body);
  }

  @Post('accounts/:id/decision')
  @HttpCode(200)
  @Permission('finance.bank-account.approve')
  @ApiOperation({ summary: 'Approve a bank account and its signatories, or reject it with a reason (never your own)' })
  @ApiResult(z.object({ message: z.string(), account: BankAccountDto }))
  decideAccount(@Param('id', { schema: idParam }) id: string, @Body({ schema: DecideAccountDto }) body: DecideAccountDto) {
    return this.finance.decideAccount(id, body);
  }

  // ── Dividends ──

  @Get('dividends')
  @Permission('finance.dividend.view', 'finance.dividend.calculate', 'finance.dividend.approve')
  @ApiOperation({ summary: 'Dividends per year: your own amount for members, every member for leaders, the Accountant and RCA' })
  @ApiResult(DividendYearDto, { isArray: true })
  list(@Query({ schema: DividendQueryDto }) query: DividendQueryDto) {
    return this.dividends.list(query);
  }

  @Post('dividends/calculate')
  @HttpCode(200)
  @Permission('finance.dividend.calculate')
  @ApiOperation({ summary: "Calculate a year's dividends: at least 30% of the validated profit, in proportion to fully paid shares" })
  @ApiResult(DividendResult)
  calculate(@Body({ schema: CalculateDividendsDto }) body: CalculateDividendsDto) {
    return this.dividends.calculate(body);
  }

  @Post('dividends/:year/decision')
  @HttpCode(200)
  @Permission('finance.dividend.approve')
  @ApiOperation({ summary: "Approve the dividends with the General Assembly's resolution, or reject them with a reason" })
  @ApiResult(DividendResult)
  decide(@Param('year', { schema: yearParam }) year: number, @Body({ schema: DecideDividendsDto }) body: DecideDividendsDto) {
    return this.dividends.decide(year, body);
  }

  @Post('dividends/:year/pay')
  @HttpCode(200)
  @Permission('finance.dividend.calculate')
  @ApiOperation({ summary: 'Record that approved dividends were paid (never whoever approved them)' })
  @ApiResult(DividendResult)
  pay(@Param('year', { schema: yearParam }) year: number, @Body({ schema: PayDividendsDto }) body: PayDividendsDto) {
    return this.dividends.pay(year, body);
  }
}
