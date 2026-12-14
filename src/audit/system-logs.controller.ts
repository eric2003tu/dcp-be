import { Controller, Get, Header, Query } from '@nestjs/common';
import { ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Permission, SignedIn } from '../access/permission.decorator.js';
import { ActorService } from '../access/actor.service.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { auditEventSchema } from '../common/schemas.js';
import { toCsv } from '../common/csv.js';
import { AuditService } from './audit.service.js';
import { SystemLogsService } from './system-logs.service.js';
import { electionEventVisible, isElectionEvent } from '../governance/election-rules.js';
import {
  HistoryQueryDto,
  LogExportQueryDto,
  LogPageDto,
  LogQueryDto,
} from './dto/system-logs.dto.js';

/** Roles that prepare, plan or review elections see every step of their history. */
const ELECTION_PREPARERS = [
  'governance.candidates.view',
  'governance.candidates.prepare',
  'governance.candidates.review',
  'governance.candidates.submit',
  'governance.election.plan',
  'governance.election.update',
];

@ApiTags('System logs')
@ApiErrors()
@Controller()
export class SystemLogsController {
  constructor(
    private readonly logs: SystemLogsService,
    private readonly actors: ActorService,
    private readonly audit: AuditService,
  ) {}

  @Get('system-logs')
  @Permission('system-logs.view')
  @ApiOperation({ summary: 'View system logs (filtered, newest first)' })
  @ApiResult(LogPageDto)
  list(@Query({ schema: LogQueryDto }) query: LogQueryDto) {
    return this.logs.page(query);
  }

  @Get('system-logs/export')
  @Permission('system-logs.download')
  @ApiOperation({
    summary: 'Download system logs as CSV (up to 10 000 entries)',
    description: 'The web page prints the same entries to PDF.',
  })
  @ApiProduces('text/csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="dcs-system-logs.csv"')
  async export(@Query({ schema: LogExportQueryDto }) query: LogExportQueryDto) {
    const items = await this.logs.all(query);
    await this.audit.log(await this.actors.current(), {
      action: `Downloaded ${items.length} system log entries`,
      module: 'System logs',
    });
    return toCsv(items, ['at', 'user', 'role', 'module', 'action', 'detail', 'result', 'kind', 'recordId', 'cooperative']);
  }

  @Get('audit/history')
  @SignedIn()
  @ApiOperation({
    summary: 'History of records (who changed what, when)',
    description: 'Only events of cooperatives in your scope.',
  })
  @ApiResult(z.record(z.string(), z.array(auditEventSchema)))
  async history(@Query({ schema: HistoryQueryDto }) query: HistoryQueryDto) {
    const actor = await this.actors.current();
    const ids = query.ids
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean)
      .slice(0, 200);
    // Elections: members never see who voted or confirmed participation, nor
    // the preparation steps and notes (only the turnout and public steps).
    const can = (key: string) => this.actors.can(key);
    const [seesVoters, ...preparing] = await Promise.all([
      can('system-logs.view'),
      ...ELECTION_PREPARERS.map(can),
    ]);
    const viewer = { id: actor.id, seesVoters, prepares: preparing.some(Boolean) };
    return this.audit.historyFor(ids, actor.scope, (row) => !isElectionEvent(row) || electionEventVisible(row, viewer));
  }
}
