import { z } from 'zod';
import { isoDay, optionalDay, positiveMoney, requiredText, text } from '../../common/schemas.js';

export const OFFER_STATUSES = ['On the market', 'Sold out', 'Withdrawn'] as const;
export const REQUEST_STATUSES = ['Sent', 'Accepted', 'Declined', 'Cancelled'] as const;
export const BUYER_KINDS = [
  'Individual',
  'Business or trader',
  'Processor or factory',
  'Exporter',
  'School, hospital or institution',
] as const;
export const DELIVERIES = ['Pick up at the cooperative', 'Deliver to me'] as const;

const phone = z
  .string()
  .trim()
  .regex(/^\+?\d[\d\s-]{8,14}$/, 'Enter a phone number, e.g. 0788 123 456.');
const email = z.string().trim().toLowerCase().pipe(z.email('Enter a valid email address.')).pipe(z.string().max(254));
const amount = (message: string) => z.number(message).positive(message).max(1e12);

// ── Products on the market ─────────────────────────────────────────────

export const ProductOfferDto = z
  .object({
    id: z.string(),
    cooperativeId: z.string(),
    cooperative: z.string(),
    district: z.string(),
    location: z.string().describe('Where the buyer collects it'),
    product: z.string(),
    grade: z.string(),
    category: z.string().describe('Cluster in English'),
    unit: z.string(),
    quantity: z.number().describe('Still available, in `unit`'),
    minimumOrder: z.number(),
    price: z.number().nullable().describe('RWF per unit; null when agreed with each buyer'),
    availableFrom: z.string(),
    availableUntil: z.string().describe("A day, or '' when open-ended"),
    description: z.string(),
    status: z.enum(OFFER_STATUSES),
    publishedAt: z.string(),
    publishedBy: z.string(),
  })
  .meta({ id: 'ProductOffer' });
export type ProductOfferDto = z.infer<typeof ProductOfferDto>;

export const SaveProductOfferDto = z
  .object({
    product: requiredText(2, 'Choose or type the product.', 120),
    grade: text(120).default(''),
    category: requiredText(1, 'Choose the category.', 80),
    unit: requiredText(1, 'Choose the unit.', 20),
    /** 0 marks the product sold out. */
    quantity: z.number('Enter the quantity available.').min(0, 'Enter the quantity available.').max(1e12),
    minimumOrder: amount('More than 0.').default(1),
    price: positiveMoney.nullable(),
    availableFrom: isoDay,
    availableUntil: optionalDay.default(''),
    location: requiredText(3, 'Say where buyers collect it.', 200),
    description: text(2000).default(''),
  })
  .refine((offer) => offer.quantity === 0 || offer.minimumOrder <= offer.quantity, {
    path: ['minimumOrder'],
    message: 'Cannot be more than the quantity available.',
  })
  .refine((offer) => !offer.availableUntil || offer.availableUntil >= offer.availableFrom, {
    path: ['availableUntil'],
    message: 'Must be after the start date.',
  })
  .meta({ id: 'SaveProductOffer' });
export type SaveProductOfferDto = z.infer<typeof SaveProductOfferDto>;

// ── Buyers ─────────────────────────────────────────────────────────────

export const BuyerDto = z
  .object({
    id: z.string(),
    name: z.string(),
    email: z.string(),
    phone: z.string(),
    kind: z.enum(BUYER_KINDS),
    organisation: z.string(),
    district: z.string(),
    createdAt: z.string(),
  })
  .meta({ id: 'Buyer' });
export type BuyerDto = z.infer<typeof BuyerDto>;

export const BuyerSignUpDto = z
  .object({
    name: requiredText(3, 'Enter your full name.', 120),
    email,
    phone,
    kind: z.enum(BUYER_KINDS, 'Choose who is buying.'),
    organisation: text(160).default(''),
    district: requiredText(2, 'Enter your district.', 60),
    password: z
      .string()
      .max(200)
      .refine((value) => value.length >= 8 && /\d/.test(value) && /[A-Za-z]/.test(value), 'At least 8 characters, with letters and a number.'),
  })
  .refine((buyer) => buyer.kind === 'Individual' || buyer.organisation.length >= 2, {
    path: ['organisation'],
    message: 'Enter the name of the business or institution.',
  })
  .meta({ id: 'BuyerSignUp' });
export type BuyerSignUpDto = z.infer<typeof BuyerSignUpDto>;

export const BuyerCodeSentDto = z
  .object({ challenge: z.string(), sentTo: z.string().describe('The masked address'), expiresAt: z.string() })
  .meta({ id: 'BuyerCodeSent' });

export const BuyerCodeDto = z
  .object({ challenge: z.string().trim().min(1).max(64), code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code from the email.') })
  .meta({ id: 'BuyerCode' });
export type BuyerCodeDto = z.infer<typeof BuyerCodeDto>;

export const BuyerSignInDto = z
  .object({ email: z.string().trim().toLowerCase().min(1).max(254), password: z.string().min(1).max(200) })
  .meta({ id: 'BuyerSignIn' });
export type BuyerSignInDto = z.infer<typeof BuyerSignInDto>;

export const BuyerTokensDto = z
  .object({ accessToken: z.string(), expiresIn: z.number().describe('Seconds'), buyer: BuyerDto })
  .meta({ id: 'BuyerTokens' });
export type BuyerTokensDto = z.infer<typeof BuyerTokensDto>;

// ── Requests to buy ────────────────────────────────────────────────────

export const PurchaseRequestDto = z
  .object({
    id: z.string(),
    reference: z.string(),
    offerId: z.string(),
    cooperativeId: z.string(),
    cooperative: z.string(),
    product: z.string(),
    unit: z.string(),
    quantity: z.number(),
    price: z.number().nullable().describe('RWF per unit when it was sent; null when to be agreed'),
    wantedBy: z.string(),
    delivery: z.enum(DELIVERIES),
    deliveryPlace: z.string(),
    message: z.string(),
    buyer: BuyerDto.omit({ createdAt: true }),
    status: z.enum(REQUEST_STATUSES),
    sentAt: z.string(),
    answeredAt: z.string(),
    answeredBy: z.string(),
    answer: z.string(),
    contactPhone: z.string().describe('Given once the request is accepted'),
  })
  .meta({ id: 'PurchaseRequest' });
export type PurchaseRequestDto = z.infer<typeof PurchaseRequestDto>;

export const SendPurchaseRequestDto = z
  .object({
    offerId: z.string().trim().min(1).max(64),
    quantity: amount('Enter the quantity.'),
    wantedBy: isoDay,
    delivery: z.enum(DELIVERIES, 'Choose how you get the product.'),
    deliveryPlace: text(200).default(''),
    message: text(1000).default(''),
  })
  .refine((request) => request.delivery !== 'Deliver to me' || request.deliveryPlace.length >= 3, {
    path: ['deliveryPlace'],
    message: 'Say where to deliver.',
  })
  .meta({ id: 'SendPurchaseRequest' });
export type SendPurchaseRequestDto = z.infer<typeof SendPurchaseRequestDto>;

export const AnswerPurchaseRequestDto = z
  .discriminatedUnion('decision', [
    z.object({ decision: z.literal('accept'), message: text(1000).default(''), contactPhone: phone }),
    z.object({ decision: z.literal('decline'), message: requiredText(5, 'Give the reason (at least 5 characters).', 1000) }),
  ])
  .meta({ id: 'AnswerPurchaseRequest' });
export type AnswerPurchaseRequestDto = z.infer<typeof AnswerPurchaseRequestDto>;
