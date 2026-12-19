import { Module } from '@nestjs/common';
import { AccountsModule } from '../accounts/accounts.module.js';
import { FilesModule } from '../files/files.module.js';
import { FinanceApprovalsController } from './approvals.controller.js';
import { DividendsService } from './dividends.service.js';
import { FinanceController } from './finance.controller.js';
import { FinanceService } from './finance.service.js';
import { StatementsController } from './statements.controller.js';
import { StatementsService } from './statements.service.js';

/** Bank accounts, transactions, transfers, profit, balance sheet, ledger and dividends. */
@Module({
  imports: [FilesModule, AccountsModule],
  controllers: [FinanceController, FinanceApprovalsController, StatementsController],
  providers: [FinanceService, DividendsService, StatementsService],
  exports: [FinanceService],
})
export class FinanceModule {}
