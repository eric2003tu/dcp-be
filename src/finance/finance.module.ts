import { Module } from '@nestjs/common';
import { FilesModule } from '../files/files.module.js';
import { FinanceController } from './finance.controller.js';
import { FinanceService } from './finance.service.js';
import { StatementsController } from './statements.controller.js';
import { StatementsService } from './statements.service.js';

/** Bank accounts, transactions, transfers, profit, balance sheet and ledger. */
@Module({
  imports: [FilesModule],
  controllers: [FinanceController, StatementsController],
  providers: [FinanceService, StatementsService],
  exports: [FinanceService],
})
export class FinanceModule {}
