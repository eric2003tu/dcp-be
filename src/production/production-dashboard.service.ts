import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import { ActorService } from '../access/actor.service.js';
import { scopeWhere } from '../common/actor.js';
import { num, round2 } from '../common/money.js';
import { planStatus } from './plan-state.js';
import { RecordsService } from './records.service.js';

/** Matrix: "View production dashboard (planned vs overall or individual harvest, individual plans, total sales)". */
@Injectable()
export class ProductionDashboardService {
  constructor(
    private readonly db: PrismaService,
    private readonly actors: ActorService,
    private readonly records: RecordsService,
  ) {}

  async overview() {
    const actor = await this.actors.authorize('production.dashboard.view', 'production.plan.view');
    const where = scopeWhere(actor.scope);
    const reach = await this.records.reportReach('plan', actor);
    const [plans, harvests, sales] = await Promise.all([
      this.db.plan.findMany({ where: { ...where, status: { not: 'Cancelled' } } }),
      this.db.harvest.findMany({ where: { ...where, status: { not: 'Cancelled' } } }),
      this.db.sale.findMany({ where: { ...where, status: { not: 'Cancelled' } } }),
    ]);
    const validated = harvests.filter((h) => h.status === 'Validated');
    const harvestedByPlan = new Map<string, number>();
    for (const h of validated) harvestedByPlan.set(h.planId, (harvestedByPlan.get(h.planId) ?? 0) + h.net);

    const group = <K extends string>(key: (plan: (typeof plans)[number]) => K) => {
      const map = new Map<K, { planned: number; harvested: number }>();
      for (const plan of plans) {
        const entry = map.get(key(plan)) ?? { planned: 0, harvested: 0 };
        entry.planned = round2(entry.planned + plan.planned);
        entry.harvested = round2(entry.harvested + (harvestedByPlan.get(plan.id) ?? 0));
        map.set(key(plan), entry);
      }
      return map;
    };
    const soldBy = new Map<string, number>();
    for (const sale of sales) soldBy.set(sale.member, round2((soldBy.get(sale.member) ?? 0) + sale.quantity));

    return {
      planned: round2(plans.reduce((sum, p) => sum + p.planned, 0)),
      harvested: round2(validated.reduce((sum, h) => sum + h.net, 0)),
      loss: round2(validated.reduce((sum, h) => sum + h.loss, 0)),
      sold: round2(sales.reduce((sum, s) => sum + s.quantity, 0)),
      salesValue: round2(sales.reduce((sum, s) => sum + num(s.amount), 0)),
      pendingValidation: {
        plans: plans.filter((p) => planStatus(p) === 'Open').length,
        harvests: harvests.filter((h) => h.status === 'Pending validation').length,
        sales: sales.filter((s) => s.status === 'Pending validation').length,
      },
      byValueChain: [...group((p) => p.valueChain).entries()].map(([name, entry]) => ({ name, ...entry })),
      bySeason: [...group((p) => p.season).entries()].map(([season, entry]) => ({ season, ...entry })),
      byMember: [...group((p) => p.member).entries()]
        .filter(([member]) => reach === 'all' || (reach === 'own' && member === actor.name))
        .map(([member, entry]) => ({ member, ...entry, sold: soldBy.get(member) ?? 0 }))
        .sort((a, b) => b.planned - a.planned),
    };
  }
}
