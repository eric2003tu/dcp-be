import { Module } from '@nestjs/common';
import { SecurityModule } from '../security/security.module.js';
import { AccountsService } from './accounts.service.js';
import { NoticesService } from './notices.service.js';

@Module({ imports: [SecurityModule], providers: [AccountsService, NoticesService], exports: [AccountsService, NoticesService] })
export class AccountsModule {}
