import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { html, Mailer, type SafeHtml } from '@nestjs/mail';
import { PrismaService } from '../database/prisma.service.js';
import type { Env } from '../config/env.js';

type Recipient = { name: string; email: string };
type Email = { to: Recipient; subject: string; lines: string[]; action?: { label: string; path: string }; extra?: SafeHtml };

/**
 * Addresses that must never be emailed: the demonstration accounts (seeded on
 * the reserved `.test` domain) and every reserved or sample domain (RFC 2606,
 * RFC 6761: `.test`, `.example`, `.invalid`, `.localhost`, `example.*`).
 */
export const isDemoAddress = (email: string) =>
  /@(?:[a-z0-9-]+\.)*(?:test|example|invalid|localhost)$/i.test(email) || /@example\.[a-z.]+$/i.test(email);

/**
 * Notification emails (matrix: "Receive new credential notification",
 * "Receive password reset or change notification", "Account activation or
 * deactivation notification, with the reason"), plus meeting invitations,
 * voting, share payments and forgotten-password requests.
 *
 * Emails go out after the change is saved and never fail the request: a
 * delivery problem is retried by the mailer, then logged. The in-app
 * notifications stay the record.
 */
@Injectable()
export class Notifier {
  private readonly logger = new Logger(Notifier.name);
  private readonly appUrl: string;
  private readonly contact?: string;
  private readonly redirect?: string;

  constructor(
    private readonly mailer: Mailer,
    private readonly db: PrismaService,
    config: ConfigService<Env, true>,
  ) {
    this.appUrl = (config.get('APP_URL', { infer: true }) ?? config.get('FRONTEND_ORIGIN', { infer: true }).split(',')[0]!.trim()).replace(/\/$/, '');
    this.contact = config.get('CONTACT_EMAIL', { infer: true }) || undefined;
    this.redirect = config.get('MAIL_REDIRECT_TO', { infer: true }) || undefined;
  }

  // ── Accounts ─────────────────────────────────────────────────────────

  accountOpened(to: Recipient, input: { username: string; role: string; openedBy: string; temporaryPassword: string }) {
    this.queue({
      to,
      subject: 'Your DCS account is ready',
      lines: [
        `${input.openedBy} opened a Digital Cooperative System account for you as ${input.role}.`,
        `Username: ${input.username}`,
        `Temporary password: ${input.temporaryPassword}`,
        'Sign in with them, then choose your own password. The temporary password works until you change it.',
      ],
      action: { label: 'Sign in to DCS', path: '/login' },
    });
  }

  passwordReset(to: Recipient, input: { username: string; by: string; temporaryPassword: string }) {
    this.queue({
      to,
      subject: 'Your DCS password was reset',
      lines: [
        `${input.by} reset the password of your account (${input.username}).`,
        `Temporary password: ${input.temporaryPassword}`,
        'Sign in with it, then choose your own password. If you did not ask for this, contact them.',
      ],
      action: { label: 'Sign in to DCS', path: '/login' },
    });
  }

  passwordChanged(to: Recipient) {
    this.queue({
      to,
      subject: 'Your DCS password was changed',
      lines: [
        'The password of your DCS account was just changed, and your other devices were signed out.',
        'If this was not you, ask the person who gave you access to reset it at once.',
      ],
    });
  }

  accountStatus(to: Recipient, input: { active: boolean; reason: string; by: string }) {
    this.queue({
      to,
      subject: input.active ? 'Your DCS account was activated' : 'Your DCS account was deactivated',
      lines: input.active
        ? [`${input.by} activated your account. You can sign in to DCS again.`]
        : [`${input.by} deactivated your account.`, `Reason: ${input.reason}`, 'You cannot sign in until it is activated again.'],
      ...(input.active ? { action: { label: 'Sign in to DCS', path: '/login' } } : {}),
    });
  }

  resetRequested(to: Recipient, input: { name: string; username: string; role: string }) {
    this.queue({
      to,
      subject: `${input.name} forgot their DCS password`,
      lines: [
        `${input.name} (@${input.username}, ${input.role}) asked for their password to be reset.`,
        'Open Users & access, reset the password and give them the temporary password.',
      ],
      action: { label: 'Open Users & access', path: '/admin/users' },
    });
  }

  // ── Governance and shares ────────────────────────────────────────────

  /** Emails the invitees who have an account (members without one are invited at the cooperative). */
  async meeting(
    cooperativeId: string,
    names: string[],
    input: { change: 'invited' | 'postponed' | 'resumed' | 'cancelled' | 'updated'; title: string; type: string; date: string; time: string; venue: string; reason?: string },
  ) {
    const recipients = await this.accountsByName(cooperativeId, names);
    const when = `${input.date} at ${input.time}, ${input.venue}`;
    const subject = {
      invited: `Invitation: ${input.title} on ${input.date}`,
      postponed: `Postponed: ${input.title}`,
      resumed: `New date: ${input.title} on ${input.date}`,
      cancelled: `Cancelled: ${input.title}`,
      updated: `Changed: ${input.title} on ${input.date}`,
    }[input.change];
    const first = {
      invited: `You are invited to the ${input.type.toLowerCase()} "${input.title}": ${when}.`,
      postponed: `The ${input.type.toLowerCase()} "${input.title}" is postponed.`,
      resumed: `The ${input.type.toLowerCase()} "${input.title}" has a new date: ${when}.`,
      cancelled: `The ${input.type.toLowerCase()} "${input.title}" is cancelled.`,
      updated: `The ${input.type.toLowerCase()} "${input.title}" changed: ${when}.`,
    }[input.change];
    for (const to of recipients) {
      this.queue({
        to,
        subject,
        lines: [
          first,
          ...(input.reason ? [`Reason: ${input.reason}`] : []),
          ...(input.change === 'invited' || input.change === 'resumed' || input.change === 'updated'
            ? ['Please confirm or decline in DCS (a reason is needed to decline).']
            : []),
        ],
        action: { label: 'Open the meeting', path: '/governance/meetings' },
      });
    }
  }

  async votingOpen(cooperativeId: string, names: string[], input: { title: string; positions: string[] }) {
    for (const to of await this.accountsByName(cooperativeId, names)) {
      this.queue({
        to,
        subject: `Voting is open: ${input.title}`,
        lines: [
          `Voting is open in "${input.title}" for: ${input.positions.join(', ')}.`,
          'You have one secret vote per position.',
        ],
        action: { label: 'Vote in DCS', path: '/governance/elections' },
      });
    }
  }

  async payment(cooperativeId: string, name: string, input: { reference: string; amount: string; verified: boolean; reason: string }) {
    const [to] = await this.accountsByName(cooperativeId, [name]);
    if (!to) return;
    this.queue({
      to,
      subject: input.verified ? `Share payment ${input.reference} received` : `Share payment ${input.reference} rejected`,
      lines: input.verified
        ? [`The Board confirmed your payment ${input.reference} of ${input.amount}. It now counts towards your share capital.`]
        : [`The Board rejected your payment ${input.reference} of ${input.amount}.`, `Reason: ${input.reason}`],
      action: { label: 'See my shares', path: '/membership/me' },
    });
  }

  // ── Test ─────────────────────────────────────────────────────────────

  /** Sends one email now and waits for the result (for checking the mail settings). */
  async test(to: Recipient) {
    const message = this.compose({
      to,
      subject: 'DCS email test',
      lines: ['This is a test email from the Digital Cooperative System. Email delivery works.'],
      action: { label: 'Open DCS', path: '/' },
    });
    if (!message) return { sent: false, to: to.email, reason: 'Demonstration addresses (@example.*) are never emailed; set MAIL_REDIRECT_TO.' };
    const result = await this.mailer.send(message);
    return { sent: true, to: result.accepted.join(', '), messageId: result.messageId };
  }

  // ── Helpers ──────────────────────────────────────────────────────────

  private async accountsByName(cooperativeId: string, names: string[]): Promise<Recipient[]> {
    if (!names.length) return [];
    const rows = await this.db.account.findMany({
      where: { cooperativeId, status: 'Active', name: { in: names } },
      select: { name: true, email: true },
    });
    return rows;
  }

  /** Builds the message, or `null` when the recipient must not be emailed. */
  private compose(email: Email) {
    let address = email.to.email;
    let subject = email.subject;
    if (this.redirect) {
      subject = `[to ${email.to.name} <${address}>] ${subject}`;
      address = this.redirect;
    } else if (isDemoAddress(address)) {
      return null;
    }
    const link = email.action ? `${this.appUrl}${email.action.path}` : '';
    const body = html`
      <div style="font-family: Arial, sans-serif; color: #1f2937; max-width: 560px; margin: 0 auto;">
        <p style="font-size: 13px; color: #6b7280; margin: 0 0 16px;">Digital Cooperative System · Rwanda Cooperative Agency</p>
        <p>Hello ${email.to.name},</p>
        ${email.lines.map((line) => html`<p>${line}</p>`)}
        ${email.extra ?? ''}
        ${email.action
          ? html`<p style="margin: 24px 0;"><a href="${link}" style="background: #1d4ed8; color: #ffffff; padding: 10px 16px; border-radius: 6px; text-decoration: none;">${email.action.label}</a></p>`
          : ''}
        <p style="font-size: 12px; color: #6b7280; margin-top: 32px;">
          This message was sent by DCS. ${this.contact ? html`Questions: <a href="mailto:${this.contact}">${this.contact}</a>.` : ''}
        </p>
      </div>
    `;
    const text = [`Hello ${email.to.name},`, '', ...email.lines, ...(link ? ['', `${email.action!.label}: ${link}`] : [])].join('\n');
    return {
      to: { name: email.to.name, address },
      subject,
      html: body,
      text,
      ...(this.contact ? { replyTo: this.contact } : {}),
    };
  }

  /** Sends in the background: the request does not wait, and a failure is logged. */
  private queue(email: Email) {
    const message = this.compose(email);
    if (!message) {
      this.logger.debug(`Not emailed (demonstration address): "${email.subject}" to ${email.to.email}`);
      return;
    }
    void this.mailer
      .send(message)
      .then(() => this.logger.log(`Emailed "${email.subject}" to ${email.to.name}`))
      .catch((error: unknown) =>
        this.logger.warn(`Could not email "${email.subject}" to ${email.to.name}: ${error instanceof Error ? error.message : String(error)}`),
      );
  }
}
