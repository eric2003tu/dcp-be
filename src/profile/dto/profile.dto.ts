import { z } from 'zod';
import { AccountDto } from '../../auth/dto/auth.dto.js';

export const PHONE = /^\+?[0-9 ]{9,15}$/;

/** Rules for a new password, shown as a checklist while typing (frontend: password-rules.ts). */
export const PASSWORD_RULES = [
  { id: 'length', label: 'At least 8 characters', test: (p: string) => p.length >= 8 },
  { id: 'letter', label: 'A letter', test: (p: string) => /[A-Za-z]/.test(p) },
  { id: 'number', label: 'A number', test: (p: string) => /\d/.test(p) },
] as const;

export const passwordProblem = (password: string) =>
  PASSWORD_RULES.find((rule) => !rule.test(password))?.label;

export const UpdateProfileDto = z
  .object({
    /** Ignored for members whose names come from the member register (only the Board changes them). */
    name: z.string().trim().min(3, 'Enter your full name.').max(120),
    email: z.email('Enter a valid email address.').trim().toLowerCase(),
    phone: z
      .string()
      .trim()
      .refine((value) => !value || PHONE.test(value), 'Enter a valid phone number, e.g. +250 788 123 456.')
      .default(''),
  })
  .meta({ id: 'UpdateProfile' });
export type UpdateProfileDto = z.infer<typeof UpdateProfileDto>;

export const ChangePasswordDto = z
  .object({
    current: z.string().min(1, 'Enter your current password.').max(1024),
    next: z
      .string()
      .max(1024)
      .superRefine((value, ctx) => {
        const problem = passwordProblem(value);
        if (problem) ctx.addIssue({ code: 'custom', message: `The new password needs: ${problem.toLowerCase()}.` });
      }),
    confirm: z.string().max(1024),
  })
  .refine((body) => body.next === body.confirm, {
    path: ['confirm'],
    message: 'The two new passwords are not the same.',
  })
  .meta({ id: 'ChangePassword' });
export type ChangePasswordDto = z.infer<typeof ChangePasswordDto>;

/** A profile photo: JPG, PNG or WebP, up to 2 MB. */
export const MAX_PHOTO_BYTES = 2 * 1024 * 1024;

export const ProfilePhotoResultDto = z
  .object({ message: z.string(), account: AccountDto })
  .meta({ id: 'ProfilePhotoResult' });
