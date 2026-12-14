/**
 * The 18 user roles of the published DCS user matrix, in its column order. The
 * order matters: `permissions.ts` encodes each matrix row as 18 codes that
 * follow this list. The System Administrator can create more roles in DCS
 * (`CustomRoleId`); `AccessService` lists every role as it applies now.
 */
export const ROLE_IDS = [
  "member",
  "bod-chairperson",
  "bod-vice-chairperson",
  "bod-secretary",
  "bod-advisor",
  "sc-chairperson",
  "sc-vice-chairperson",
  "sc-secretary",
  "dbe",
  "dco",
  "rca-staff",
  "system-admin",
  "manager",
  "accountant",
  "cashier",
  "veterinary",
  "agronomist",
  "logistics",
] as const;

/** A role of the published matrix. */
export type BuiltInRoleId = (typeof ROLE_IDS)[number];

/** Created roles have ids of this form, so they never collide with the published ones. */
export const CUSTOM_ROLE_PREFIX = "custom-";

/** A role the System Administrator created in DCS. */
export type CustomRoleId = `${typeof CUSTOM_ROLE_PREFIX}${string}`;

export type RoleId = BuiltInRoleId | CustomRoleId;

/** A role id as the API accepts it (lowercase words joined by hyphens); whether it exists is checked against the roles as they apply now. */
export const ROLE_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const ROLE_GROUPS = [
  "Members",
  "Board of Directors",
  "Supervisory Committee",
  "Cooperative staff",
  "Oversight",
  "Administration",
] as const;

export type RoleGroup = (typeof ROLE_GROUPS)[number];

/** Where the role's data comes from: one cooperative, or many cooperatives in an area. */
export const ROLE_SCOPES = ["cooperative", "sector", "district", "national"] as const;

export type RoleScope = (typeof ROLE_SCOPES)[number];

export type Role = {
  id: RoleId;
  name: string;
  shortName: string;
  group: RoleGroup;
  scope: RoleScope;
  /** What the role is for, written by the System Administrator. */
  description?: string;
  /** False when the System Administrator deactivated the role. */
  active?: boolean;
  /** Why the role is deactivated; shown to its users at sign-in. */
  inactiveReason?: string;
  /** Created by the System Administrator in DCS, not part of the published matrix. */
  custom?: boolean;
};

export const roles: Record<BuiltInRoleId, Role> = {
  member: {
    id: "member",
    name: "Ordinary Member",
    shortName: "Member",
    group: "Members",
    scope: "cooperative",
  },
  "bod-chairperson": {
    id: "bod-chairperson",
    name: "Chairperson of the Board of Directors",
    shortName: "BOD Chairperson",
    group: "Board of Directors",
    scope: "cooperative",
  },
  "bod-vice-chairperson": {
    id: "bod-vice-chairperson",
    name: "Vice-Chairperson of the Board of Directors",
    shortName: "BOD Vice-Chair",
    group: "Board of Directors",
    scope: "cooperative",
  },
  "bod-secretary": {
    id: "bod-secretary",
    name: "Secretary of the Board of Directors",
    shortName: "BOD Secretary",
    group: "Board of Directors",
    scope: "cooperative",
  },
  "bod-advisor": {
    id: "bod-advisor",
    name: "Advisor of the Board of Directors",
    shortName: "BOD Advisor",
    group: "Board of Directors",
    scope: "cooperative",
  },
  "sc-chairperson": {
    id: "sc-chairperson",
    name: "Chairperson of the Supervisory Committee",
    shortName: "SC Chairperson",
    group: "Supervisory Committee",
    scope: "cooperative",
  },
  "sc-vice-chairperson": {
    id: "sc-vice-chairperson",
    name: "Vice-Chairperson of the Supervisory Committee",
    shortName: "SC Vice-Chair",
    group: "Supervisory Committee",
    scope: "cooperative",
  },
  "sc-secretary": {
    id: "sc-secretary",
    name: "Secretary of the Supervisory Committee",
    shortName: "SC Secretary",
    group: "Supervisory Committee",
    scope: "cooperative",
  },
  dbe: {
    id: "dbe",
    name: "Business Development Employee (BDE)",
    shortName: "BDE",
    group: "Oversight",
    scope: "sector",
  },
  dco: {
    id: "dco",
    name: "District Cooperative Officer",
    shortName: "DCO",
    group: "Oversight",
    scope: "district",
  },
  "rca-staff": {
    id: "rca-staff",
    name: "RCA Staff",
    shortName: "RCA Staff",
    group: "Oversight",
    scope: "national",
  },
  "system-admin": {
    id: "system-admin",
    name: "System Administrator",
    shortName: "System Admin",
    group: "Administration",
    scope: "national",
  },
  manager: {
    id: "manager",
    name: "Cooperative Manager",
    shortName: "Manager",
    group: "Cooperative staff",
    scope: "cooperative",
  },
  accountant: {
    id: "accountant",
    name: "Cooperative Accountant",
    shortName: "Accountant",
    group: "Cooperative staff",
    scope: "cooperative",
  },
  cashier: {
    id: "cashier",
    name: "Cashier",
    shortName: "Cashier",
    group: "Cooperative staff",
    scope: "cooperative",
  },
  veterinary: {
    id: "veterinary",
    name: "Cooperative Veterinary",
    shortName: "Veterinary",
    group: "Cooperative staff",
    scope: "cooperative",
  },
  agronomist: {
    id: "agronomist",
    name: "Agronomist",
    shortName: "Agronomy",
    group: "Cooperative staff",
    scope: "cooperative",
  },
  logistics: {
    id: "logistics",
    name: "Logistics Officer",
    shortName: "Logistics",
    group: "Cooperative staff",
    scope: "cooperative",
  },
};

export const ROLE_GROUP_ORDER: RoleGroup[] = [...ROLE_GROUPS];

export const SCOPE_LABEL: Record<RoleScope, string> = {
  cooperative: "Own cooperative",
  sector: "Cooperatives in the sector",
  district: "Cooperatives in the district",
  national: "All cooperatives nationwide",
};

/** A role of the published matrix (not one created in DCS). */
export function isBuiltInRole(value: unknown): value is BuiltInRoleId {
  return typeof value === "string" && (ROLE_IDS as readonly string[]).includes(value);
}

/** Has the form of a created role's id; whether it exists is for `AccessService.hasRole`. */
export function isCustomRoleId(value: unknown): value is CustomRoleId {
  return typeof value === "string" && value.startsWith(CUSTOM_ROLE_PREFIX) && ROLE_ID_PATTERN.test(value);
}

/** The System Administrator role keeps the system manageable: it cannot be deactivated. */
export const LOCKED_ROLES = new Set<RoleId>(["system-admin"]);

/** Roles that work for one cooperative (they have a cooperativeId). */
export const COOPERATIVE_ROLES = ROLE_IDS.filter((id) => roles[id].scope === "cooperative");

export const STAFF_ROLES: BuiltInRoleId[] = [
  "manager",
  "accountant",
  "cashier",
  "veterinary",
  "agronomist",
  "logistics",
];

/**
 * The access chain. Each step names the permission that unlocks it and the roles
 * a holder of that permission may give access to.
 *
 *   System Administrator → RCA staff, DCO, BDE
 *   RCA staff            → Board of Directors of a cooperative
 *   Board of Directors   → members, Supervisory Committee and cooperative staff
 */
export const ACCESS_CHAIN: { permission: string; title: string; roles: RoleId[] }[] = [
  {
    permission: "users.access.grant-oversight",
    title: "RCA and local government",
    roles: ["rca-staff", "dco", "dbe"],
  },
  {
    permission: "users.access.grant-board",
    title: "Board of Directors",
    roles: ["bod-chairperson", "bod-vice-chairperson", "bod-secretary", "bod-advisor"],
  },
  {
    permission: "users.access.grant-cooperative",
    title: "Members, committee and staff",
    roles: [
      "member",
      "sc-chairperson",
      "sc-vice-chairperson",
      "sc-secretary",
      ...STAFF_ROLES,
    ],
  },
];
