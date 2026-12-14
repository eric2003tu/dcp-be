import { Injectable } from '@nestjs/common';
import { ActorService } from '../access/actor.service.js';
import { AuditService } from '../audit/audit.service.js';
import { MembersService } from '../membership/members.service.js';
import { ShareCapitalService } from '../membership/share-capital.service.js';
import { AnnouncementsService } from '../governance/announcements.service.js';
import { ElectionsService } from '../governance/elections.service.js';
import { MeetingsService } from '../governance/meetings.service.js';
import { RecordsService } from '../production/records.service.js';
import { FinanceService } from '../finance/finance.service.js';
import { AssetsService } from '../assets/assets.service.js';
import { ComplianceService } from '../compliance/compliance.service.js';
import { toCsv } from '../common/csv.js';
import type { ReportFamily, ReportQueryDto } from './dto/reports.dto.js';

type Cell = string | number | boolean | null;
type Row = Record<string, Cell>;
type Family = {
  title: string;
  module: string;
  /** The row field used by the from/to filter. */
  date?: string;
  columns: [key: string, label: string][];
  load: () => Promise<Row[]>;
};

/**
 * Reports on governance, membership, production, finance, assets and
 * compliance. Each report is the data of the module's own list, so every
 * role gets the reports for the data it can see: the same permission and
 * scope checks apply.
 */
@Injectable()
export class ReportsService {
  constructor(
    private readonly actors: ActorService,
    private readonly audit: AuditService,
    private readonly members: MembersService,
    private readonly shares: ShareCapitalService,
    private readonly announcements: AnnouncementsService,
    private readonly meetings: MeetingsService,
    private readonly elections: ElectionsService,
    private readonly production: RecordsService,
    private readonly finance: FinanceService,
    private readonly assets: AssetsService,
    private readonly compliance: ComplianceService,
  ) {}

  private families(): Record<ReportFamily, Family> {
    return {
      members: {
        title: 'Member register',
        module: 'Membership',
        date: 'joined',
        columns: [['number', 'Number'], ['name', 'Name'], ['gender', 'Sex'], ['age', 'Age group'], ['joined', 'Joined'], ['shares', 'Shares'], ['nida', 'NIDA'], ['status', 'Status'], ['cooperativeId', 'Cooperative']],
        load: async () => (await this.members.list()) as unknown as Row[],
      },
      'share-payments': {
        title: 'Share capital contributions',
        module: 'Membership',
        date: 'date',
        columns: [['reference', 'Reference'], ['member', 'Member'], ['date', 'Date'], ['type', 'Type'], ['method', 'Method'], ['amount', 'Amount (RWF)'], ['status', 'Status'], ['verifiedBy', 'Verified by']],
        load: async () => (await this.shares.payments()) as unknown as Row[],
      },
      announcements: {
        title: 'Announcements',
        module: 'Governance',
        date: 'publishOn',
        columns: [['id', 'Reference'], ['title', 'Title'], ['audience', 'Audience'], ['publishOn', 'Published'], ['expiresOn', 'Expires'], ['state', 'Status'], ['publishedBy', 'Published by']],
        load: async () => (await this.announcements.list()) as unknown as Row[],
      },
      meetings: {
        title: 'Meetings',
        module: 'Governance',
        date: 'date',
        columns: [['id', 'Reference'], ['title', 'Title'], ['type', 'Type'], ['date', 'Date'], ['venue', 'Venue'], ['status', 'Status'], ['invited', 'Invited'], ['accepted', 'Confirmed'], ['attended', 'Attended'], ['quorum', 'Quorum']],
        load: async () =>
          (await this.meetings.list()).map((m) => ({
            ...m,
            invited: m.invitees.length,
            accepted: m.invitees.filter((i) => i.response === 'Accepted').length,
            attended: m.present.length,
          })) as unknown as Row[],
      },
      elections: {
        title: 'Elections and results',
        module: 'Governance',
        date: 'votingDay',
        columns: [['id', 'Reference'], ['title', 'Election'], ['type', 'Type'], ['votingDay', 'Voting day'], ['status', 'Status'], ['eligible', 'Eligible'], ['turnout', 'Voted'], ['results', 'Results']],
        load: async () =>
          (await this.elections.list()).map((e) => ({
            ...e,
            // Counts only once the results are published.
            results: e.candidates
              .filter((c) => ['Proposed', 'Approved', 'Claim'].includes(c.status))
              .map((c) => (e.status === 'Results published' ? `${c.position}: ${c.name} (${c.votes})` : `${c.position}: ${c.name}`))
              .join('; '),
          })) as unknown as Row[],
      },
      plans: {
        title: 'Production plans',
        module: 'Production',
        columns: [['id', 'Reference'], ['member', 'Producer'], ['season', 'Season'], ['product', 'Product'], ['valueChain', 'Value chain'], ['area', 'Area (ha)'], ['planned', 'Planned (kg)'], ['harvested', 'Harvested (kg)'], ['status', 'Status']],
        load: async () => (await this.production.plans()) as unknown as Row[],
      },
      harvests: {
        title: 'Harvests',
        module: 'Production',
        date: 'date',
        columns: [['id', 'Reference'], ['member', 'Producer'], ['date', 'Date'], ['product', 'Product'], ['batch', 'Batch'], ['grade', 'Grade'], ['quantity', 'Weighed (kg)'], ['loss', 'Rejected (kg)'], ['net', 'Net (kg)'], ['status', 'Status']],
        load: async () => (await this.production.harvests()) as unknown as Row[],
      },
      sales: {
        title: 'Sales',
        module: 'Production',
        date: 'date',
        columns: [['id', 'Reference'], ['member', 'Producer'], ['date', 'Date'], ['product', 'Product'], ['buyer', 'Buyer'], ['quantity', 'Quantity (kg)'], ['price', 'Price (RWF)'], ['amount', 'Amount (RWF)'], ['payment', 'Payment'], ['status', 'Status']],
        load: async () => (await this.production.sales()) as unknown as Row[],
      },
      transactions: {
        title: 'Financial transactions',
        module: 'Finance',
        date: 'date',
        columns: [['reference', 'Reference'], ['date', 'Date'], ['accountId', 'Account'], ['type', 'Type'], ['category', 'Category'], ['description', 'Description'], ['party', 'Payer / receiver'], ['amount', 'Amount (RWF)'], ['status', 'Status'], ['recordedBy', 'Recorded by'], ['validatedBy', 'Validated by']],
        load: async () => (await this.finance.transactions({})) as unknown as Row[],
      },
      assets: {
        title: 'Asset register',
        module: 'Assets and liabilities',
        date: 'acquired',
        columns: [['tag', 'Tag'], ['asset', 'Asset'], ['category', 'Category'], ['acquired', 'Acquired'], ['custodian', 'Custodian'], ['cost', 'Cost (RWF)'], ['bookValue', 'Book value (RWF)'], ['status', 'Status']],
        load: async () => (await this.assets.assets()) as unknown as Row[],
      },
      liabilities: {
        title: 'Liabilities and loans',
        module: 'Assets and liabilities',
        date: 'startDate',
        columns: [['reference', 'Reference'], ['party', 'Party'], ['direction', 'Direction'], ['principal', 'Principal (RWF)'], ['rate', 'Interest (%)'], ['maturity', 'Maturity'], ['outstanding', 'Outstanding (RWF)'], ['status', 'Status']],
        load: async () => (await this.assets.liabilities()) as unknown as Row[],
      },
      'compliance-cases': {
        title: 'Audits, inspections and arbitration',
        module: 'Compliance',
        date: 'requestedOn',
        columns: [['ref', 'Reference'], ['kind', 'Kind'], ['title', 'Title'], ['requester', 'Requester'], ['requestedOn', 'Requested'], ['stageName', 'Step'], ['status', 'Status']],
        load: async () => (await this.compliance.cases()) as unknown as Row[],
      },
      'corrective-actions': {
        title: 'Corrective actions',
        module: 'Compliance',
        date: 'due',
        columns: [['ref', 'Reference'], ['caseRef', 'Case'], ['action', 'Action'], ['owner', 'Responsible'], ['due', 'Due'], ['status', 'Status'], ['verification', 'Verification']],
        load: async () => (await this.compliance.actions()) as unknown as Row[],
      },
    };
  }

  catalogue() {
    return Object.entries(this.families()).map(([family, item]) => ({
      family: family as ReportFamily,
      title: item.title,
      module: item.module,
    }));
  }

  async generate(family: ReportFamily, query: ReportQueryDto) {
    const actor = await this.actors.authorize('reports.generate');
    const item = this.families()[family];
    let rows = await item.load();
    if (item.date && (query.from || query.to)) {
      const key = item.date;
      rows = rows.filter((row) => {
        const value = String(row[key] ?? '');
        return (!query.from || value >= query.from) && (!query.to || value <= query.to);
      });
    }
    const keys = item.columns.map(([key]) => key);
    const picked = rows.map((row) => Object.fromEntries(keys.map((key) => [key, (row[key] ?? null) as Cell])));
    await this.audit.log(actor, {
      action: `Generated report "${item.title}"`,
      module: 'Reports',
      detail: `${picked.length} rows · ${query.format.toUpperCase()}${query.from || query.to ? ` · ${query.from ?? '…'} to ${query.to ?? '…'}` : ''}`,
    });
    const report = {
      family,
      title: item.title,
      module: item.module,
      generatedAt: new Date().toISOString(),
      columns: item.columns.map(([key, label]) => ({ key, label })),
      rows: picked,
    };
    if (query.format === 'json') return { report };
    // CSV with the column labels as the header row.
    const labelled = picked.map((row) => Object.fromEntries(item.columns.map(([key, label]) => [label, row[key]])));
    return { csv: toCsv(labelled, item.columns.map(([, label]) => label)), filename: `dcs-${family}-${report.generatedAt.slice(0, 10)}.csv` };
  }
}
