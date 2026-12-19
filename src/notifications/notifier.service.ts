import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { html, Mailer, type MailAttachmentInput, type SafeHtml } from '@nestjs/mail';
import { PrismaService } from '../database/prisma.service.js';
import type { Env } from '../config/env.js';

type Recipient = { name: string; email: string };
type Email = {
  to: Recipient;
  subject: string;
  lines: string[];
  action?: { label: string; path: string };
  extra?: SafeHtml;
  attachments?: MailAttachmentInput[];
};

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
  /** False when MAIL_HOST is not set: emails are only logged, nobody receives them. */
  private readonly delivers: boolean;

  constructor(
    private readonly mailer: Mailer,
    private readonly db: PrismaService,
    config: ConfigService<Env, true>,
  ) {
    this.appUrl = (config.get('APP_URL', { infer: true }) ?? config.get('FRONTEND_ORIGIN', { infer: true }).split(',')[0]!.trim()).replace(/\/$/, '');
    this.contact = config.get('CONTACT_EMAIL', { infer: true }) || undefined;
    this.redirect = config.get('MAIL_REDIRECT_TO', { infer: true }) || undefined;
    this.delivers = Boolean(config.get('MAIL_HOST', { infer: true }));
  }

  // ── One-time codes ───────────────────────────────────────────────────

  /**
   * Why an address cannot receive a one-time code, or `null` when it can:
   * without a mail server emails are only logged, and demonstration
   * addresses are never emailed (unless MAIL_REDIRECT_TO catches them).
   */
  undeliverable(email: string): string | null {
    if (!this.delivers) return 'DCS has no mail server set up (MAIL_HOST), so emails are not sent.';
    if (!this.redirect && isDemoAddress(email)) return `${email} is a demonstration address, which is never emailed.`;
    return null;
  }

  /**
   * Emails a one-time code and waits for the mail server: unlike the other
   * notifications, the person is waiting for it, so a failure is reported.
   */
  async code(to: Recipient, input: { purpose: 'sign-in' | 'step-up' | 'buyer-sign-up'; code: string; minutes: number; action?: string }) {
    const { name, use, warning } = {
      'sign-in': {
        name: 'DCS sign-in code',
        use: 'Use this code to finish signing in to the Digital Cooperative System:',
        warning: 'If you did not just sign in, someone knows your password: change it at once.',
      },
      'step-up': {
        name: 'DCS approval code',
        use: `Use this code to confirm "${input.action ?? 'your decision'}" in the Digital Cooperative System:`,
        warning: 'If you did not ask for it, change your password at once.',
      },
      'buyer-sign-up': {
        name: 'code for the cooperative market',
        use: 'Use this code to open your buyer account on the cooperative market:',
        warning: 'If you did not ask for an account, ignore this email: nothing is opened without the code.',
      },
    }[input.purpose];
    const message = this.compose({
      to,
      subject: `${input.code} is your ${name}`,
      lines: [use, input.code, `It works once, for ${input.minutes} minutes. Never share it: DCS staff will never ask you for it.`, warning],
    });
    if (!message) throw new Error(this.undeliverable(to.email) ?? 'This address cannot be emailed.');
    await this.mailer.send(message);
    this.logger.log(`Emailed a ${input.purpose} code to ${to.name}`);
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

  /** One email to someone outside DCS, e.g. a buyer of the market. */
  direct(to: Recipient, email: Omit<Email, 'to'>) {
    this.queue({ to, ...email });
  }

  // ── Governance and shares ────────────────────────────────────────────

  /** The same email to people of the cooperative with an account: by name, or everyone holding one of `roles`. */
  async people(cooperativeId: string, who: { names?: string[]; roles?: string[] }, email: Omit<Email, 'to'>) {
    for (const to of await this.accounts(cooperativeId, who)) this.queue({ to, ...email });
  }

  /** The validated minutes as a PDF, one email per address: people outside DCS too, who never see the others. */
  minutesReport(
    addresses: string[],
    input: { title: string; date: string; cooperative: string; by: string; message: string; pdf: Buffer },
  ) {
    for (const email of addresses) {
      this.queue({
        // The address is all we know of someone outside DCS.
        to: { name: email, email },
        subject: `Minutes: ${input.title}, ${input.date}`,
        lines: [
          `${input.by} sends you the validated minutes of "${input.title}" (${input.date}), ${input.cooperative}.`,
          ...(input.message ? [input.message] : []),
          'The minutes are attached as a PDF.',
        ],
        attachments: [
          { filename: `Minutes ${input.title} ${input.date}.pdf`.replace(/[^\w .-]/g, ''), content: input.pdf, contentType: 'application/pdf' },
        ],
      });
    }
  }

  /** Emails the invitees who have an account (members without one are invited at the cooperative). */
  async meeting(
    cooperativeId: string,
    names: string[],
    input: {
      change: 'invited' | 'postponed' | 'resumed' | 'cancelled' | 'updated' | 'reminder';
      title: string;
      type: string;
      date: string;
      time: string;
      venue: string;
      reason?: string;
      /** Each invitee's own secure link (`/meetings/invite/<token>`), by name. */
      links?: Record<string, string>;
    },
  ) {
    const recipients = await this.accountsByName(cooperativeId, names);
    const when = `${input.date} at ${input.time}, ${input.venue}`;
    const subject = {
      invited: `Invitation: ${input.title} on ${input.date}`,
      postponed: `Postponed: ${input.title}`,
      resumed: `New date: ${input.title} on ${input.date}`,
      cancelled: `Cancelled: ${input.title}`,
      updated: `Changed: ${input.title} on ${input.date}`,
      reminder: `Please answer: ${input.title} on ${input.date}`,
    }[input.change];
    const first = {
      invited: `You are invited to the ${input.type.toLowerCase()} "${input.title}": ${when}.`,
      postponed: `The ${input.type.toLowerCase()} "${input.title}" is postponed.`,
      resumed: `The ${input.type.toLowerCase()} "${input.title}" has a new date: ${when}.`,
      cancelled: `The ${input.type.toLowerCase()} "${input.title}" is cancelled.`,
      updated: `The ${input.type.toLowerCase()} "${input.title}" changed: ${when}.`,
      reminder: `You have not answered the invitation to the ${input.type.toLowerCase()} "${input.title}": ${when}.`,
    }[input.change];
    for (const to of recipients) {
      this.queue({
        to,
        subject,
        lines: [
          first,
          ...(input.reason ? [`Reason: ${input.reason}`] : []),
          ...(input.change === 'postponed' || input.change === 'cancelled'
            ? []
            : ['Please accept or decline in DCS before the answers close (a reason is needed to decline).']),
        ],
        // The personal link opens this meeting after sign-in; it holds no meeting id.
        action: { label: 'Open the meeting', path: input.links?.[to.name] ?? '/governance/meetings' },
      });
    }
  }

  /** Tells the people who attended, if they have an account, that the minutes are published. */
  async minutesPublished(cooperativeId: string, names: string[], input: { meetingId: string; meetingTitle: string; resolutions: number }) {
    for (const to of await this.accountsByName(cooperativeId, names)) {
      this.queue({
        to,
        subject: `Minutes published: ${input.meetingTitle}`,
        lines: [
          `The minutes of "${input.meetingTitle}" are validated and published, with ${input.resolutions} resolution${input.resolutions === 1 ? '' : 's'}.`,
          'Read them, the resolutions and the follow-up actions in DCS.',
        ],
        action: { label: 'Read the minutes', path: `/governance/meetings/${encodeURIComponent(input.meetingId)}/minutes` },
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
          'You have one secret ballot, with a candidate for every position.',
        ],
        action: { label: 'Vote in DCS', path: '/governance/elections' },
      });
    }
  }

  /** A member was proposed as a candidate: they accept or refuse in DCS. */
  async nominated(cooperativeId: string, name: string, input: { title: string; position: string; by: string }) {
    const [to] = await this.accountsByName(cooperativeId, [name]);
    if (!to) return;
    this.queue({
      to,
      subject: `You were proposed as ${input.position}: ${input.title}`,
      lines: [
        `${input.by} proposed you as a candidate for ${input.position} in "${input.title}".`,
        'Nothing is decided yet: confirm in DCS that you accept to stand and meet the criteria, or refuse.',
      ],
      action: { label: 'Answer in DCS', path: '/governance/elections' },
    });
  }

  /** The answer to a candidate proposal: the nominee's (consented, refused) or the Supervisory Committee's (accepted, declined). */
  async proposalAnswered(
    cooperativeId: string,
    name: string,
    input: { title: string; position: string; candidate: string; outcome: 'consented' | 'refused' | 'accepted' | 'declined'; reason: string },
  ) {
    const [to] = await this.accountsByName(cooperativeId, [name]);
    if (!to) return;
    const who = to.name === input.candidate ? 'You' : input.candidate;
    const first = {
      consented: `${input.candidate} accepted to stand for ${input.position} in "${input.title}". The BOD Secretary checks the requirements, then the Supervisory Committee decides.`,
      refused: `${input.candidate} refused to stand for ${input.position} in "${input.title}".`,
      accepted: `${who} ${who === 'You' ? 'are' : 'is'} on the candidate list for ${input.position} in "${input.title}". The Chair publishes the list next.`,
      declined: `The Supervisory Committee did not approve ${input.candidate} for ${input.position} in "${input.title}".`,
    }[input.outcome];
    this.queue({
      to,
      subject: `Candidate proposal ${input.outcome}: ${input.title}`,
      lines: [first, ...(input.reason && input.outcome !== 'accepted' ? [`Reason: ${input.reason}`] : [])],
      action: { label: 'Open the election', path: '/governance/elections' },
    });
  }

  /** Each candidate learns whether they were elected, once the results are published. */
  async electionResults(
    cooperativeId: string,
    candidates: { name: string; position: string; elected: boolean; votes: number; total: number }[],
    input: { title: string },
  ) {
    const accounts = await this.accountsByName(cooperativeId, [...new Set(candidates.map((entry) => entry.name))]);
    for (const to of accounts) {
      for (const entry of candidates.filter((item) => item.name === to.name)) {
        this.queue({
          to,
          subject: `${entry.elected ? 'Elected' : 'Not elected'}: ${entry.position}, ${input.title}`,
          lines: [
            entry.elected
              ? `You were elected ${entry.position} in "${input.title}" with ${entry.votes} of ${entry.total} votes.`
              : `You were not elected ${entry.position} in "${input.title}" (${entry.votes} of ${entry.total} votes).`,
            'The results are published in DCS.',
          ],
          action: { label: 'See the results', path: '/governance/elections' },
        });
      }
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

  /** The Board approved (with the refund date and time) or rejected a return of shares, or paid it. */
  async payout(
    cooperativeId: string,
    name: string,
    input: { reference: string; total: string; change: 'approved' | 'rejected' | 'paid'; reason: string; refundAt: string },
  ) {
    const [to] = await this.accountsByName(cooperativeId, [name]);
    if (!to) return;
    const lines = {
      approved: [
        `The Board approved the return of your shares ${input.reference}: ${input.total} (share capital plus your profit share).`,
        `Collect the refund on ${input.refundAt}.`,
        ...(input.reason ? [`Note: ${input.reason}`] : []),
      ],
      rejected: [`The Board did not approve the return of your shares ${input.reference}.`, `Reason: ${input.reason}`],
      paid: [`The return of your shares ${input.reference} (${input.total}) is recorded as paid.`],
    }[input.change];
    this.queue({
      to,
      subject: {
        approved: `Return of shares ${input.reference} approved`,
        rejected: `Return of shares ${input.reference} not approved`,
        paid: `Return of shares ${input.reference} paid`,
      }[input.change],
      lines,
      action: { label: 'See my shares', path: '/membership/shares' },
    });
  }

  /** Share installments are overdue: a warning, then a reminder before the member is deactivated. */
  async sharesOverdue(
    cooperativeId: string,
    name: string,
    input: { amount: string; since: string; deactivationOn: string; reminder: boolean },
  ) {
    const [to] = await this.accountsByName(cooperativeId, [name]);
    if (!to) return;
    this.queue({
      to,
      subject: input.reminder ? `Reminder: share installments overdue` : 'Your share installments are overdue',
      lines: [
        `${input.amount} of your share installments is overdue since ${input.since}.`,
        `Pay it and record the payment with its proof in DCS before ${input.deactivationOn}, or your membership is deactivated on that day.`,
      ],
      action: { label: 'Pay my shares', path: '/membership/shares' },
    });
  }

  /** The member was deactivated because share installments stayed unpaid after the warnings. */
  async membershipSuspended(cooperativeId: string, name: string, input: { since: string; amount: string }) {
    const [to] = await this.accountsByName(cooperativeId, [name]);
    if (!to) return;
    this.queue({
      to,
      subject: 'Your membership was deactivated',
      lines: [
        `Your membership was deactivated: ${input.amount} of share installments has been overdue since ${input.since}.`,
        'Pay what is overdue, then ask the Board to activate your membership again.',
      ],
      action: { label: 'See my shares', path: '/membership/me' },
    });
  }

  /** The requester of an audit, inspection or dispute: their request was accepted, declined or planned. */
  async complianceRequest(
    cooperativeId: string,
    name: string,
    input: { ref: string; title: string; change: 'accepted' | 'declined' | 'planned'; reason?: string; plan?: string },
  ) {
    const [to] = await this.accountsByName(cooperativeId, [name]);
    if (!to) return;
    const lines = {
      accepted: [`Your request ${input.ref} "${input.title}" was accepted and is now being handled.`],
      declined: [`Your request ${input.ref} "${input.title}" was declined.`, `Reason: ${input.reason ?? ''}`],
      planned: [`Your request ${input.ref} "${input.title}" is planned.`, input.plan ?? ''],
    }[input.change].filter(Boolean);
    this.queue({
      to,
      subject: {
        accepted: `Request ${input.ref} accepted`,
        declined: `Request ${input.ref} declined`,
        planned: `Request ${input.ref} planned`,
      }[input.change],
      lines,
      action: { label: 'Open the case', path: '/compliance' },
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

  private accountsByName(cooperativeId: string, names: string[]): Promise<Recipient[]> {
    return this.accounts(cooperativeId, { names });
  }

  /** Active accounts of the cooperative with these names or roles. */
  private async accounts(cooperativeId: string, { names, roles }: { names?: string[]; roles?: string[] }): Promise<Recipient[]> {
    if (!names?.length && !roles?.length) return [];
    return this.db.account.findMany({
      where: { cooperativeId, status: 'Active', ...(names ? { name: { in: names } } : {}), ...(roles ? { role: { in: roles } } : {}) },
      select: { name: true, email: true },
    });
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
      ...(email.attachments ? { attachments: email.attachments } : {}),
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
