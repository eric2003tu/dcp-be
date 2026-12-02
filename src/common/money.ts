import type { Prisma } from '../generated/prisma/client.js';

type DecimalLike = Prisma.Decimal | number | string | null | undefined;

/** A Decimal column as a number of RWF (amounts stay far below 2^53). */
export const num = (value: DecimalLike) => (value === null || value === undefined ? 0 : Number(value));

/** Rounds to cents, so sums of decimal amounts stay exact. */
export const round2 = (value: number) => Math.round(value * 100) / 100;

export const rwf = (value: number) => `RWF ${value.toLocaleString('en-US')}`;
