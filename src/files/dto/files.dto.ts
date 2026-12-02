import { z } from 'zod';

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_FILES = 10;

/** Accepted documents: PDF, Word, Excel, CSV and images. */
export const ACCEPTED: Record<string, string[]> = {
  'application/pdf': ['.pdf'],
  'application/msword': ['.doc'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['.docx'],
  'application/vnd.ms-excel': ['.xls', '.csv'],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'],
  'text/csv': ['.csv'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/png': ['.png'],
};
export const EXTENSIONS = [...new Set(Object.values(ACCEPTED).flat())];

/** Document types offered for each kind of record. */
export const DOC_TYPES = {
  minutes: ['Signed minutes', 'Attendance sheet', 'Agenda', 'Resolution', 'Supporting document'],
  announcement: ['Notice', 'Agenda', 'Price list', 'Form', 'Supporting document'],
  transaction: ['Receipt', 'Invoice', 'Bank slip', 'Supporting document'],
  loan: ['Proof of payment', 'Bank statement', 'Supporting document'],
} as const;

/** The text fields sent with the files: one document type per file, in order. */
export const UploadFieldsDto = z.object({
  types: z.union([z.string(), z.array(z.string())]).transform((value) => (Array.isArray(value) ? value : [value])),
});
export type UploadFieldsDto = z.infer<typeof UploadFieldsDto>;

/** Multipart body, for the OpenAPI document. */
export const UPLOAD_BODY = {
  schema: {
    type: 'object',
    required: ['files', 'types'],
    properties: {
      files: { type: 'array', items: { type: 'string', format: 'binary' }, maxItems: MAX_FILES },
      types: {
        type: 'array',
        items: { type: 'string' },
        description: 'Document type of each file, in the same order, e.g. "Signed minutes"',
      },
    },
  },
};
