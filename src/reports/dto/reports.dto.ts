import { z } from 'zod';

export const REPORT_FAMILIES = [
  'members',
  'share-payments',
  'announcements',
  'meetings',
  'elections',
  'plans',
  'harvests',
  'sales',
  'transactions',
  'assets',
  'liabilities',
  'compliance-cases',
  'corrective-actions',
] as const;
export type ReportFamily = (typeof REPORT_FAMILIES)[number];

export const ReportQueryDto = z.object({
  /** json for the page, csv to download (opens in Excel). */
  format: z.enum(['json', 'csv']).default('json'),
  /** Optional date range on the report's main date. */
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
});
export type ReportQueryDto = z.infer<typeof ReportQueryDto>;

export const ReportDto = z
  .object({
    family: z.enum(REPORT_FAMILIES),
    title: z.string(),
    module: z.string(),
    generatedAt: z.string(),
    columns: z.array(z.object({ key: z.string(), label: z.string() })),
    rows: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))),
  })
  .meta({ id: 'Report' });

export const ReportCatalogueDto = z.array(
  z.object({ family: z.enum(REPORT_FAMILIES), title: z.string(), module: z.string() }),
);

export const SearchQueryDto = z.object({ q: z.string().trim().min(2, 'Type at least 2 characters.').max(100) });
export type SearchQueryDto = z.infer<typeof SearchQueryDto>;

export const SearchResultDto = z
  .object({
    module: z.string(),
    kind: z.string(),
    id: z.string(),
    title: z.string(),
    subtitle: z.string(),
    /** The frontend page that shows the record. */
    href: z.string(),
  })
  .meta({ id: 'SearchResult' });
