import { Global, Injectable, Logger, Module, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LogMailTransport, MailModule, MailTransport, SmtpTransport } from '@nestjs/mail';
import type { Env } from '../config/env.js';
import { Notifier } from './notifier.service.js';
import { NotificationsController } from './notifications.controller.js';

/** SMTP when MAIL_HOST is set (Gmail: port 587 with STARTTLS and an app password); otherwise emails are only logged. */
function transportFor(config: ConfigService<Env, true>): MailTransport {
  const host = config.get('MAIL_HOST', { infer: true });
  if (!host) return new LogMailTransport({ body: false });
  const port = config.get('MAIL_PORT', { infer: true });
  const user = config.get('MAIL_USER', { infer: true });
  const pass = config.get('MAIL_PASS', { infer: true });
  return new SmtpTransport({
    host,
    port,
    secure: port === 465,
    ...(user && pass ? { auth: { user, pass } } : {}),
    pool: { maxConnections: 3, maxMessages: 100, idleTimeout: '30s' },
    timeouts: { connect: '15s', greeting: '15s', command: '30s' },
  });
}

/** Checks the mail server at startup, so a wrong password shows in the log at once. */
@Injectable()
class MailCheck implements OnApplicationBootstrap {
  private readonly logger = new Logger('Mail');

  constructor(
    private readonly transport: MailTransport,
    private readonly config: ConfigService<Env, true>,
  ) {}

  onApplicationBootstrap() {
    const host = this.config.get('MAIL_HOST', { infer: true });
    if (!host) {
      this.logger.warn('MAIL_HOST is not set: emails are logged, not sent.');
      return;
    }
    if (this.config.get('MAIL_REDIRECT_TO', { infer: true })) {
      this.logger.warn('MAIL_REDIRECT_TO is set: every email goes to that address (development).');
    }
    const verify = (this.transport as Partial<SmtpTransport>).verify?.bind(this.transport);
    if (!verify) return;
    void verify()
      .then(() => this.logger.log(`Connected to ${host}: emails will be sent.`))
      .catch((error: unknown) =>
        this.logger.error(`Cannot use ${host}: ${error instanceof Error ? error.message : String(error)}. Check MAIL_USER and MAIL_PASS.`),
      );
  }
}

@Global()
@Module({
  imports: [
    MailModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        transport: transportFor(config),
        from: config.get('MAIL_FROM', { infer: true }) || config.get('MAIL_USER', { infer: true }) || 'DCS <no-reply@localhost>',
        retry: { attempts: 3, backoff: { delay: '2s', factor: 2, maxDelay: '30s' } },
      }),
    }),
  ],
  controllers: [NotificationsController],
  providers: [Notifier, MailCheck],
  exports: [Notifier],
})
export class NotificationsModule {}
