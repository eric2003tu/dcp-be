import type { Source } from '../waiting.js';
import { COMPLIANCE_SOURCES } from './compliance.js';
import { FINANCE_SOURCES } from './finance.js';
import { GOVERNANCE_SOURCES } from './governance.js';
import { MEMBERSHIP_SOURCES } from './membership.js';
import { PRODUCTION_SOURCES } from './production.js';

/** Every kind of work DCS gives to people. A new step of a workflow is added here once. */
export const SOURCES: readonly Source[] = [...GOVERNANCE_SOURCES, ...COMPLIANCE_SOURCES, ...MEMBERSHIP_SOURCES, ...PRODUCTION_SOURCES, ...FINANCE_SOURCES];
