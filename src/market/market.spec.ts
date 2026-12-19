import type { ExecutionContext } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { PasswordHasher } from '@nestjs/authentication';
import { memoryTable, type Row } from '../../test/memory-table.js';
import type { ActorService } from '../access/actor.service.js';
import { activities } from '../access/permissions.js';
import { roles, type BuiltInRoleId } from '../access/roles.js';
import type { NoticesService } from '../accounts/notices.service.js';
import type { AuditService } from '../audit/audit.service.js';
import { addDays, kigaliToday, toDay } from '../common/dates.js';
import { RuleException } from '../common/rule.exception.js';
import type { Env } from '../config/env.js';
import type { PrismaService } from '../database/prisma.service.js';
import type { Buyer } from '../generated/prisma/client.js';
import type { Notifier } from '../notifications/notifier.service.js';
import { isDecisionKey } from '../security/decisions.js';
import { BuyerGuard } from './buyer.guard.js';
import { BuyersService } from './buyers.service.js';
import { AnswerPurchaseRequestDto, BuyerSignUpDto, SaveProductOfferDto, SendPurchaseRequestDto } from './dto/market.dto.js';
import { ProductOffersService } from './product-offers.service.js';
import { PurchaseRequestsService } from './purchase-requests.service.js';

// Password hashing is slow on purpose, and slower still when every spec runs at once.
vi.setConfig({ testTimeout: 30_000 });

const COOP = 'coop-1';
const today = kigaliToday();

const signUp = (change: Partial<BuyerSignUpDto> = {}) =>
  BuyerSignUpDto.parse({
    name: 'Diane Umutoni',
    email: 'Diane@Trade.rw',
    phone: '0788 123 456',
    kind: 'Business or trader',
    organisation: 'Umutoni Foods',
    district: 'Gasabo',
    password: 'maize2026',
    ...change,
  });
const maize = (change: Partial<SaveProductOfferDto> = {}) =>
  SaveProductOfferDto.parse({
    product: 'Maize',
    grade: 'Grade A',
    category: 'Agriculture',
    unit: 'kg',
    quantity: 1000,
    minimumOrder: 100,
    price: 420,
    availableFrom: today,
    location: 'Cooperative store',
    ...change,
  });

function setup() {
  const cooperative = { name: 'Twisungane', district: 'Nyagatare', archivedAt: null as Date | null };
  const buyer = memoryTable(() => ({ id: `buyer-${buyer.rows.length + 1}`, createdAt: new Date(), lastLoginAt: null }));
  const marketProduct = memoryTable(
    () => ({ createdAt: new Date() }),
    () => ({ cooperative }),
  );
  const purchaseRequest = memoryTable(
    () => ({ status: 'Sent', sentAt: new Date(), answeredAt: null, answeredBy: '', answer: '', contactPhone: '' }),
    (row) => ({
      buyer: buyer.rows.find((item) => item['id'] === row['buyerId']),
      offer: { ...marketProduct.rows.find((item) => item['id'] === row['offerId']), cooperative },
    }),
  );
  let sequence = 0;
  const db = {
    $queryRaw: vi.fn(() => Promise.resolve([{ found: 1, value: ++sequence }])),
    $executeRaw: vi.fn(),
    $transaction: (work: ((tx: unknown) => unknown) | Promise<unknown>[]) => (Array.isArray(work) ? Promise.all(work) : Promise.resolve(work(db))),
    buyer,
    buyerSignUp: memoryTable(() => ({ attempts: 0, createdAt: new Date(), usedAt: null })),
    buyerSession: memoryTable(
      () => ({ createdAt: new Date() }),
      (row) => ({ buyer: buyer.rows.find((item) => item['id'] === row['buyerId']) }),
    ),
    marketProduct,
    purchaseRequest,
  };
  let who: { name: string; role: BuiltInRoleId } = { name: 'Claude', role: 'manager' };
  const actors = {
    authorize: (...keys: string[]) => {
      const held = activities.find((activity) => keys.includes(activity.key) && activity.access[who.role]);
      if (!held) return Promise.reject(RuleException.forbidden('Not allowed.'));
      const { group, scope } = roles[who.role];
      const national = scope === 'national';
      return Promise.resolve({ id: who.name, ...who, group, cooperativeId: national ? '' : COOP, scope: national ? 'all' : [COOP] });
    },
  } as unknown as ActorService;
  const audit = { log: vi.fn(), record: vi.fn() } as unknown as AuditService;
  const codes: string[] = [];
  const notifier = {
    undeliverable: vi.fn((): string | null => null),
    code: vi.fn((_to: unknown, input: { code: string }) => Promise.resolve(void codes.push(input.code))),
    direct: vi.fn(),
  };
  const notices = { toHolders: vi.fn() };
  const [prisma, mail, notes] = [db, notifier, notices] as unknown as [PrismaService, Notifier, NoticesService];
  const config = { get: () => 'a-test-secret-of-at-least-32-bytes!!' } as unknown as ConfigService<Env, true>;
  const buyers = new BuyersService(prisma, new PasswordHasher(), mail, audit, config);
  const offers = new ProductOffersService(prisma, actors, audit);
  const requests = new PurchaseRequestsService(prisma, actors, audit, notes, mail);
  const as = (role: BuiltInRoleId) => (who = { name: role, role });
  /** An opened and signed-in buyer account. */
  const join = async (change: Partial<BuyerSignUpDto> = {}) => {
    const { challenge } = await buyers.signUp(signUp(change));
    const { accessToken } = await buyers.verify({ challenge, code: codes.at(-1)! });
    return { token: accessToken, buyer: (await buyers.buyerOf(accessToken))! };
  };
  const ask = (from: Buyer, offerId: string, change: Partial<SendPurchaseRequestDto> = {}) =>
    requests.send(from, SendPurchaseRequestDto.parse({ offerId, quantity: 400, wantedBy: today, delivery: 'Pick up at the cooperative', ...change }));
  return { as, join, ask, buyers, offers, requests, codes, notifier, notices, db, cooperative };
}

describe('buyer accounts', () => {
  it('opens the account only with the emailed code, and keeps no password or token in clear', async () => {
    const { buyers, codes, db } = setup();
    const sent = await buyers.signUp(signUp());
    expect(sent.sentTo).toBe('d•••@trade.rw');
    expect(db.buyer.rows).toEqual([]);

    const wrong = codes[0] === '000000' ? '111111' : '000000';
    await expect(buyers.verify({ challenge: sent.challenge, code: wrong })).rejects.toThrow('Wrong code. 4 tries left.');
    const { accessToken, buyer } = await buyers.verify({ challenge: sent.challenge, code: codes[0]! });
    expect(buyer).toMatchObject({ name: 'Diane Umutoni', email: 'diane@trade.rw', organisation: 'Umutoni Foods' });
    expect(buyer).not.toHaveProperty('passwordHash');
    const kept = JSON.stringify([db.buyer.rows, db.buyerSignUp.rows, db.buyerSession.rows]);
    for (const secret of ['maize2026', accessToken, codes[0]!]) expect(kept).not.toContain(secret);

    await expect(buyers.verify({ challenge: sent.challenge, code: codes[0]! })).rejects.toThrow('expired');
    await expect(buyers.signUp(signUp())).rejects.toMatchObject({ status: 409, fields: { email: expect.any(String) } });
  });

  it('ends a code after five wrong tries, when a new one is sent, or after ten minutes', async () => {
    const { buyers, codes, db } = setup();
    const first = await buyers.signUp(signUp());
    const second = await buyers.signUp(signUp());
    await expect(buyers.verify({ challenge: first.challenge, code: codes[0]! })).rejects.toThrow('expired');
    db.buyerSignUp.rows[1]!['attempts'] = 5;
    await expect(buyers.verify({ challenge: second.challenge, code: codes[1]! })).rejects.toThrow('Too many wrong codes');
    const third = await buyers.signUp(signUp());
    db.buyerSignUp.rows[2]!['expiresAt'] = new Date(Date.now() - 1);
    await expect(buyers.verify({ challenge: third.challenge, code: codes[2]! })).rejects.toThrow('expired');
    await expect(buyers.signUp(signUp())).rejects.toMatchObject({ status: 429 });
  });

  it('says why when the code cannot be emailed', async () => {
    const { buyers, notifier, db } = setup();
    notifier.undeliverable.mockReturnValue('DCS has no mail server set up.');
    await expect(buyers.signUp(signUp())).rejects.toMatchObject({ status: 503 });
    expect(db.buyerSignUp.rows).toEqual([]);
  });

  it('signs in with the same answer for an unknown email and a wrong password', async () => {
    const { buyers, join } = setup();
    await join();
    const refused = { status: 401, message: 'Wrong email or password.' };
    await expect(buyers.signIn({ email: 'diane@trade.rw', password: 'wrong' })).rejects.toMatchObject(refused);
    await expect(buyers.signIn({ email: 'nobody@trade.rw', password: 'maize2026' })).rejects.toMatchObject(refused);
    const { accessToken } = await buyers.signIn({ email: 'diane@trade.rw', password: 'maize2026' });
    await expect(buyers.buyerOf(accessToken)).resolves.toMatchObject({ name: 'Diane Umutoni' });
  });

  it('lets only a live buyer session through, never a DCS token', async () => {
    const { buyers, join, db } = setup();
    const { token } = await join();
    const guard = new BuyerGuard(buyers);
    const call = (authorization?: string) => guard.canActivate({ switchToHttp: () => ({ getRequest: () => ({ headers: { authorization } }) }) } as unknown as ExecutionContext);
    await expect(call(`Bearer ${token}`)).resolves.toBe(true);
    await expect(call()).rejects.toMatchObject({ status: 401 });
    await expect(call('Bearer eyJhbGciOiJIUzI1NiJ9.e30.signature')).rejects.toMatchObject({ status: 401 });
    db.buyerSession.rows[0]!['expiresAt'] = new Date(Date.now() - 1);
    await expect(call(`Bearer ${token}`)).rejects.toMatchObject({ status: 401 });

    const again = await buyers.signIn({ email: 'diane@trade.rw', password: 'maize2026' });
    await buyers.signOut(again.accessToken);
    await expect(call(`Bearer ${again.accessToken}`)).rejects.toMatchObject({ status: 401 });
  });

  it('asks for a business name unless the buyer is an individual, and for a strong password', () => {
    const problem = (change: Row) => BuyerSignUpDto.safeParse({ ...signUp(), password: 'maize2026', ...change }).error?.issues[0]?.path;
    expect(problem({ organisation: '' })).toEqual(['organisation']);
    expect(problem({ organisation: '', kind: 'Individual' })).toBeUndefined();
    expect(problem({ password: 'maizemaize' })).toEqual(['password']);
  });
});

describe('products on the market', () => {
  it('shows visitors what is in stock and not past its last day', async () => {
    const { offers, db, cooperative } = setup();
    const { id } = await offers.create(maize());
    expect(await offers.publicOne(id)).toMatchObject({ cooperative: 'Twisungane', district: 'Nyagatare', price: 420, availableUntil: '', status: 'On the market' });
    await offers.change(id, maize({ quantity: 0 }));
    expect(await offers.publicOne(id)).toMatchObject({ status: 'Sold out' });
    await offers.change(id, maize({ quantity: 50, minimumOrder: 10, price: null }));
    expect(await offers.publicOne(id)).toMatchObject({ status: 'On the market', price: null });
    await offers.withdraw(id);
    await expect(offers.change(id, maize())).rejects.toMatchObject({ status: 409 });
    expect(db.marketProduct.rows[0]).toMatchObject({ createdBy: 'Claude', cooperativeId: COOP });
    cooperative.archivedAt = new Date();
    await expect(offers.publicOne(id)).rejects.toMatchObject({ status: 404 });
  });

  it('is for the people of the cooperative: RCA reads, others do not', async () => {
    const { offers, as } = setup();
    const { id } = await offers.create(maize());
    as('rca-staff');
    expect(await offers.list()).toHaveLength(1);
    await expect(offers.withdraw(id)).rejects.toMatchObject({ status: 403 });
    as('member');
    await expect(offers.list()).rejects.toMatchObject({ status: 403 });
  });

  it('is everyday work: it asks for no approval code', () => {
    expect(isDecisionKey('production.market.publish')).toBe(false);
    expect(isDecisionKey('membership.share-offer.publish')).toBe(true);
  });

  it('checks the smallest order and the dates', () => {
    const problem = (change: Row) => SaveProductOfferDto.safeParse({ ...maize(), ...change }).error?.issues[0]?.path;
    expect(problem({ minimumOrder: 2000 })).toEqual(['minimumOrder']);
    expect(problem({ availableUntil: addDays(today, -1) })).toEqual(['availableUntil']);
  });
});

describe('requests to buy', () => {
  it('takes an accepted quantity off the offer, until it is sold out', async () => {
    const { offers, requests, join, ask, notices, notifier } = setup();
    const { id } = await offers.create(maize());
    const { buyer } = await join();
    const sent = await ask(buyer, id);
    expect(sent).toMatchObject({ status: 'Sent', product: 'Maize (Grade A)', price: 420, contactPhone: '', buyer: { phone: '0788 123 456' } });
    expect(notices.toHolders).toHaveBeenCalledWith(expect.anything(), COOP, 'production.market.respond', expect.objectContaining({ about: sent.id }));
    await expect(ask(buyer, id)).rejects.toMatchObject({ status: 409, message: expect.stringContaining(sent.id) });

    const accept = AnswerPurchaseRequestDto.parse({ decision: 'accept', contactPhone: '0788 000 111' });
    expect(await requests.answer(sent.id, accept)).toMatchObject({ status: 'Accepted', contactPhone: '0788 000 111', answeredBy: 'Claude' });
    expect(notifier.direct).toHaveBeenCalledWith({ name: 'Diane Umutoni', email: 'diane@trade.rw' }, expect.objectContaining({ subject: expect.stringContaining('accepted') }));
    expect(await offers.publicOne(id)).toMatchObject({ quantity: 600 });
    await expect(requests.cancel(buyer, sent.id)).rejects.toMatchObject({ status: 409 });

    const rest = await ask(buyer, id, { quantity: 600 });
    await requests.answer(rest.id, accept);
    expect(await offers.publicOne(id)).toMatchObject({ quantity: 0, status: 'Sold out' });
    await expect(ask(buyer, id)).rejects.toMatchObject({ status: 409 });
  });

  it('refuses more than is left, and leaves the request open', async () => {
    const { offers, requests, join, ask } = setup();
    const { id } = await offers.create(maize());
    const [first, second] = [await join(), await join({ email: 'paul@trade.rw' })];
    const one = await ask(first.buyer, id, { quantity: 700 });
    const two = await ask(second.buyer, id, { quantity: 700 });
    const accept = { decision: 'accept', message: '', contactPhone: '0788 000 111' } as const;
    await requests.answer(one.id, accept);
    await expect(requests.answer(two.id, accept)).rejects.toMatchObject({ status: 409, message: expect.stringContaining('300 kg') });
    expect(await requests.answer(two.id, { decision: 'decline', message: 'Not enough is left.' })).toMatchObject({ status: 'Declined', contactPhone: '' });
    expect(await requests.mine(second.buyer)).toMatchObject([{ status: 'Declined', answer: 'Not enough is left.' }]);
  });

  it('refuses a quantity outside the offer, a product past its last day and somebody else’s request', async () => {
    const { offers, requests, join, ask, db } = setup();
    const { id } = await offers.create(maize());
    const { buyer } = await join();
    const other = await join({ email: 'paul@trade.rw' });
    await expect(ask(buyer, id, { quantity: 10 })).rejects.toMatchObject({ fields: { quantity: 'At least 100.' } });
    await expect(ask(buyer, id, { quantity: 2000 })).rejects.toMatchObject({ fields: { quantity: 'At most 1000.' } });
    await expect(ask(buyer, id, { wantedBy: addDays(today, -1) })).rejects.toMatchObject({ fields: { wantedBy: expect.any(String) } });
    const sent = await ask(buyer, id);
    await expect(requests.cancel(other.buyer, sent.id)).rejects.toMatchObject({ status: 404 });
    expect(await requests.cancel(buyer, sent.id)).toMatchObject({ status: 'Cancelled' });
    db.marketProduct.rows[0]!['availableUntil'] = toDay(addDays(today, -1));
    await expect(ask(buyer, id)).rejects.toMatchObject({ status: 409 });
  });

  it('needs a phone number to accept and a reason to decline', () => {
    expect(AnswerPurchaseRequestDto.safeParse({ decision: 'accept', contactPhone: '' }).success).toBe(false);
    expect(AnswerPurchaseRequestDto.safeParse({ decision: 'decline', message: 'No' }).success).toBe(false);
  });
});
