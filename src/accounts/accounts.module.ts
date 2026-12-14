import { Module } from '@nestjs/common';
import { SecurityModule } from '../security/security.module.js';
import { AccountsService } from './accounts.service.js';

@Module({ imports: [SecurityModule], providers: [AccountsService], exports: [AccountsService] })
export class AccountsModule {}
