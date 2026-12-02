/**
 * CMIS (RCA's Cooperative Management Information System) is where
 * cooperatives are registered. DCS never creates a cooperative: it retrieves
 * the CMIS record, verifies it, and registers it.
 *
 * CMIS rows use the column labels of the CMIS cooperative export. Missing
 * values come as "-NA-" and are read as `null`.
 */
export const CMIS_COLUMNS = {
  slNo: 'Sl No',
  name: 'Name of the Cooperative',
  applicationRefNo: 'Application Ref. No.',
  tinNo: 'Tin No.',
  province: 'Province',
  district: 'District',
  sector: 'Sector',
  cell: 'Cell',
  village: 'Village',
  cluster: 'Cluster',
  valueChain: 'Value Chain',
  registrationType: 'Registration Type',
  cooperativeType: 'Cooperative Type',
  specialGroup: 'Special Group',
  appliedDate: 'Applied Date',
  approvedDate: 'Approved Date',
  male: 'Male',
  female: 'Female',
  totalMembers: 'Total Members',
  workingWithDisability: 'Working With Disability',
  diaspora: 'Diaspora',
  adults: 'Adults',
  youth: 'Youth',
  shareValue: 'Share Value',
  numberOfShares: 'Number of Shares',
  totalShareCapital: 'Total Share Capital',
} as const;

export type CmisRow = Partial<Record<(typeof CMIS_COLUMNS)[keyof typeof CMIS_COLUMNS], unknown>>;

export const TEXT_FIELDS = [
  'name',
  'applicationRefNo',
  'tinNo',
  'province',
  'district',
  'sector',
  'cell',
  'village',
  'cluster',
  'valueChain',
  'registrationType',
  'cooperativeType',
  'specialGroup',
] as const;
export const DATE_FIELDS = ['appliedDate', 'approvedDate'] as const;
export const NUMBER_FIELDS = [
  'male',
  'female',
  'totalMembers',
  'workingWithDisability',
  'diaspora',
  'adults',
  'youth',
  'shareValue',
  'numberOfShares',
  'totalShareCapital',
] as const;

type TextField = (typeof TEXT_FIELDS)[number];
type DateField = (typeof DATE_FIELDS)[number];
type NumberField = (typeof NUMBER_FIELDS)[number];

/** A CMIS cooperative record. `null` means CMIS has no value ("-NA-" or empty). */
export type CmisCooperative = Record<TextField, string | null> &
  /** ISO date (yyyy-mm-dd), or null when missing or unreadable. */
  Record<DateField, string | null> &
  Record<NumberField, number | null> & {
    /** Values as CMIS sent them, for the fields that could not be read. */
    unreadable: Partial<Record<DateField | NumberField, string>>;
  };

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function text(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const clean = String(value).replace(/\s+/g, ' ').trim();
  return clean === '' || /^-?NA-?$/i.test(clean) ? null : clean;
}

/** "05-Sep-2018" or "2018-09-05" to "2018-09-05". */
function isoDate(value: string): string | null {
  const dmy = /^(\d{1,2})[-/ ]([A-Za-z]{3})[A-Za-z]*[-/ ](\d{4})$/.exec(value);
  let year: number, month: number, day: number;
  if (dmy) {
    month = MONTHS.indexOf(dmy[2]!.toLowerCase()) + 1;
    day = Number(dmy[1]);
    year = Number(dmy[3]);
  } else {
    const ymd = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
    if (!ymd) return null;
    [year, month, day] = [Number(ymd[1]), Number(ymd[2]), Number(ymd[3])];
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  if (month < 1 || date.getUTCDate() !== day) return null;
  return date.toISOString().slice(0, 10);
}

/** Reads one CMIS row into a typed record. */
export function parseCmisRow(row: CmisRow): CmisCooperative {
  const record = { unreadable: {} } as CmisCooperative;
  for (const field of TEXT_FIELDS) record[field] = text(row[CMIS_COLUMNS[field]]);
  for (const field of DATE_FIELDS) {
    const raw = text(row[CMIS_COLUMNS[field]]);
    record[field] = raw ? isoDate(raw) : null;
    if (raw && !record[field]) record.unreadable[field] = raw;
  }
  for (const field of NUMBER_FIELDS) {
    const raw = text(row[CMIS_COLUMNS[field]]);
    const value = raw === null ? null : Number(raw.replace(/[, ]/g, ''));
    record[field] = value !== null && Number.isFinite(value) ? value : null;
    if (raw && record[field] === null) record.unreadable[field] = raw;
  }
  return record;
}
