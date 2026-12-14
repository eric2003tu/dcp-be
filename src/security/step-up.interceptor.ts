import { type CallHandler, type ExecutionContext, Injectable, type NestInterceptor } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthenticationContext } from '@nestjs/authentication';
import type { Request, Response } from 'express';
import { catchError, from, mergeMap, type Observable, tap, throwError } from 'rxjs';
import { PERMISSION_KEYS } from '../access/permission.decorator.js';
import { AccessService } from '../access/access.service.js';
import { AuditService } from '../audit/audit.service.js';
import { CodesService, StepUpRequired } from './codes.service.js';
import { isDecisionRoute } from './decisions.js';
import { SecuritySettingsService } from './security-settings.service.js';

/** The request header carrying the approval token. */
export const STEP_UP_HEADER = 'x-step-up';
/** Set on the answer when the token was used, so the client can forget it. */
export const STEP_UP_USED_HEADER = 'X-Step-Up-Used';

/**
 * Approval codes for decisions, for the whole API in one place: when the
 * System Administrator turned them on, a decision (see `decisions.ts`) needs
 * the header `X-Step-Up` with a token from `POST /auth/step-up/verify`.
 * Without one it answers 403 with `errorCode: "STEP_UP_REQUIRED"`.
 *
 * Runs after the guards, so a role without the permission still gets the
 * usual 403. The token is taken for the request and given back when the
 * decision was refused (a validation error, say), so it is spent only on a
 * decision that went through.
 */
@Injectable()
export class StepUpInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly context: AuthenticationContext,
    private readonly settings: SecuritySettingsService,
    private readonly codes: CodesService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const request = context.switchToHttp().getRequest<Request>();
    const keys = this.reflector.getAllAndOverride<string[] | undefined>(PERMISSION_KEYS, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!isDecisionRoute(request.method, keys)) return next.handle();
    return from(this.check(request)).pipe(
      mergeMap((claimed) => {
        if (!claimed) return next.handle();
        return next.handle().pipe(
          tap(() => {
            context.switchToHttp().getResponse<Response>().setHeader(STEP_UP_USED_HEADER, '1');
            void this.used(claimed.user, `${request.method} ${request.originalUrl ?? request.url}`);
          }),
          catchError((error: unknown) => from(this.codes.release(claimed.challenge)).pipe(mergeMap(() => throwError(() => error)))),
        );
      }),
    );
  }

  /** `null` when no code is needed; otherwise the claimed token. Throws when one is needed and missing. */
  private async check(request: Request) {
    const settings = await this.settings.get();
    if (!settings.approvalCodes) return null;
    const user = this.context.user;
    if (!user) return null; // the authentication guard has answered already
    const header = request.headers[STEP_UP_HEADER];
    const token = (Array.isArray(header) ? header[0] : header)?.trim();
    if (!token) throw new StepUpRequired();
    const challenge = await this.codes.claim(user.id, token);
    return { challenge, user };
  }

  private async used(user: { id: string; name: string; role: string; cooperativeId: string }, route: string) {
    await this.audit
      .record({
        actor: user.name,
        actorId: user.id,
        role: this.access.hasRole(user.role) ? this.access.role(user.role).shortName : null,
        action: 'Confirmed a decision with an approval code',
        module: 'User management',
        recordId: user.id,
        cooperativeId: user.cooperativeId || null,
        detail: route,
      })
      .catch(() => undefined);
  }
}
