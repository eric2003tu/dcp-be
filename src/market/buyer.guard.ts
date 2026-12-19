import { applyDecorators, type CanActivate, createParamDecorator, type ExecutionContext, Injectable, UnauthorizedException, UseGuards } from '@nestjs/common';
import { Public } from '@nestjs/authentication';
import { ApiBearerAuth } from '@nestjs/swagger';
import type { Request } from 'express';
import type { Buyer } from '../generated/prisma/client.js';
import { BuyersService } from './buyers.service.js';

type BuyerRequest = Request & { buyer?: Buyer; buyerToken?: string };

const bearerOf = (request: Request) => /^Bearer (\S+)$/i.exec(request.headers.authorization ?? '')?.[1];

/** Lets a signed-in buyer through. DCS access tokens are not buyer sessions, so they are refused. */
@Injectable()
export class BuyerGuard implements CanActivate {
  constructor(private readonly buyers: BuyersService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<BuyerRequest>();
    const token = bearerOf(request);
    const buyer = token ? await this.buyers.buyerOf(token) : null;
    if (!token || !buyer) throw new UnauthorizedException('Sign in with your buyer account.');
    request.buyer = buyer;
    request.buyerToken = token;
    return true;
  }
}

/**
 * A route for buyers of the market. `@Public()` only means that DCS accounts
 * do not apply here: the guard asks for a buyer's own session.
 */
export const BuyerOnly = () => applyDecorators(Public(), UseGuards(BuyerGuard), ApiBearerAuth());

const requestOf = (context: ExecutionContext) => context.switchToHttp().getRequest<BuyerRequest>();
export const CurrentBuyer = createParamDecorator((_data: unknown, context: ExecutionContext) => requestOf(context).buyer);
export const BuyerToken = createParamDecorator((_data: unknown, context: ExecutionContext) => requestOf(context).buyerToken);
