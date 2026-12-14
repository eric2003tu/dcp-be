import { ROLE_IDS, type RoleId } from "./roles.js";

/**
 * The DCS user matrix, encoded as data.
 *
 * Each activity lists which matrix columns may perform it. Column numbers are
 * 1-based and follow the matrix (and `ROLE_IDS`):
 *
 *   1 Ordinary Member      7 SC Vice-Chair    13 Manager
 *   2 BOD Chairperson      8 SC Secretary     14 Accountant
 *   3 BOD Vice-Chair       9 BDE              15 Cashier
 *   4 BOD Secretary       10 DCO              16 Veterinary
 *   5 BOD Advisor         11 RCA Staff        17 Agronomy
 *   6 SC Chairperson      12 System Admin     18 Logistics
 *
 * Access levels:
 *   yes         – allowed ("Yes")
 *   own         – only the user's own records ("Yes/Own")
 *   all         – every record in the user's scope ("Yes/All")
 *   deputy      – only when the responsible leader is absent or deactivated
 *                 ("Yes in absence of others")
 *   conditional – allowed under the condition in `note`
 *
 * A column that is not listed is "N/A" in the matrix.
 */
export type AccessLevel = "yes" | "own" | "all" | "deputy" | "conditional";

export type ModuleId =
  | "users"
  | "cooperatives"
  | "compliance"
  | "governance"
  | "membership"
  | "production"
  | "finance"
  | "assets"
  | "general"
  | "reports"
  | "system-logs";

export type Activity = {
  key: string;
  module: ModuleId;
  label: string;
  /** Condition from the matrix that applies to every role that has the activity. */
  note?: string;
  access: Partial<Record<RoleId, AccessLevel>>;
  /** Per-role conditions that differ from `note`. */
  roleNotes?: Partial<Record<RoleId, string>>;
  /** False when the System Administrator deactivated it: then no role holds it. */
  active?: boolean;
  /** Created by the System Administrator in DCS, not part of the published matrix. */
  custom?: boolean;
};

type Grant = Partial<Record<AccessLevel, number[]>>;

const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);

const COOP_PEOPLE = range(1, 8); // member, board and supervisory committee
const BOARD_AND_SC = range(2, 8); // board and supervisory committee, without the ordinary member
const STAFF = range(13, 18); // manager to logistics
const ADMIN = [12];

function grant(spec: Grant): Partial<Record<RoleId, AccessLevel>> {
  const access: Partial<Record<RoleId, AccessLevel>> = {};
  for (const [level, columns] of Object.entries(spec) as [AccessLevel, number[]][]) {
    for (const column of columns) {
      const role = ROLE_IDS[column - 1];
      if (!role) throw new Error(`Matrix column ${column} does not exist`);
      access[role] = level;
    }
  }
  return access;
}

function activity(
  module: ModuleId,
  key: string,
  label: string,
  spec: Grant,
  extra: Pick<Activity, "note" | "roleNotes"> = {},
): Activity {
  return { key, module, label, access: grant(spec), ...extra };
}

const IN_ABSENCE = "Only when the responsible leader is absent or deactivated.";

export const activities: Activity[] = [
  // ── User management ────────────────────────────────────────────────
  activity("users", "users.privilege.create", "Create privilege", { yes: ADMIN }),
  activity("users", "users.privilege.update", "Update privilege", { yes: ADMIN }),
  activity("users", "users.privilege.activate", "Activate privilege", { yes: ADMIN }),
  activity("users", "users.privilege.deactivate", "Deactivate privilege", { yes: ADMIN }),
  activity("users", "users.privilege.assign", "Assign privilege", { yes: ADMIN }),
  activity("users", "users.role.create", "Create role", { yes: ADMIN }),
  activity("users", "users.role.update", "Update role", { yes: ADMIN }),
  activity("users", "users.role.activate", "Activate role", { yes: ADMIN }),
  activity("users", "users.role.deactivate", "Deactivate role", { yes: ADMIN }),
  activity("users", "users.role.assign", "Assign role", { yes: ADMIN }),
  activity("users", "users.account.create", "Create user account", { yes: ADMIN }),
  activity("users", "users.account.activate", "Activate user account", { yes: ADMIN }),
  activity("users", "users.account.deactivate", "Deactivate user account", { yes: ADMIN }),
  // Added by the project owner (2026-12-01): full account management on the
  // Users & access page. The access chain also lets RCA and the Board edit and
  // reset accounts they opened (see src/features/access/rules.ts).
  activity(
    "users",
    "users.account.update",
    "Edit user account details",
    { yes: ADMIN },
    {
      note: "The username never changes. Through the access chain, whoever opened an account can also edit it.",
    },
  ),
  activity(
    "users",
    "users.account.reset-password",
    "Reset another user's password (temporary password)",
    { yes: ADMIN },
    { note: "Through the access chain, whoever opened an account can also reset it." },
  ),
  activity(
    "users",
    "users.account.delete",
    "Delete a user account",
    { yes: ADMIN },
    {
      note: "Any account except your own, no reason needed (project owner, 2026-12-01). Past records keep the person's name; the deletion is logged.",
    },
  ),
  // Access chain set by the project owner (not in the PDF matrix):
  // System Administrator → RCA staff (and DCO, BDE) → Board of Directors → everyone else.
  // Whoever gives access to a role can also activate and deactivate those accounts.
  activity(
    "users",
    "users.access.grant-oversight",
    "Give access to RCA staff, DCO and BDE",
    { yes: ADMIN },
    { note: "Access chain: the System Administrator opens RCA and district accounts." },
  ),
  activity(
    "users",
    "users.access.grant-board",
    "Give access to a cooperative's Board of Directors",
    { yes: [11] },
    { note: "Access chain: RCA staff open the board accounts of a cooperative." },
  ),
  activity(
    "users",
    "users.access.grant-cooperative",
    "Give access to members, Supervisory Committee and staff",
    { yes: [2], deputy: [3] },
    {
      note: "Access chain: the board opens every other account of its own cooperative.",
      roleNotes: { "bod-vice-chairperson": IN_ABSENCE },
    },
  ),
  activity(
    "users",
    "users.profile.update",
    "Change, update or edit user profile",
    { own: range(1, 12) },
    {
      note: "Own profile only. The username cannot be changed.",
    },
  ),
  activity("users", "users.profile.view", "View profile", { own: range(1, 11), all: ADMIN }),
  activity(
    "users",
    "users.credentials.change",
    "Change credentials",
    { own: range(1, 12) },
    {
      note: "Own account, password only.",
    },
  ),
  activity("users", "users.password.reset", "Reset forgotten password", { own: range(1, 12) }),
  activity("users", "users.notify.new-credentials", "Receive new credential notification", {
    own: range(1, 12),
  }),
  activity("users", "users.notify.password", "Receive password reset or change notification", {
    own: range(1, 12),
  }),
  activity(
    "users",
    "users.notify.account-status",
    "Receive account activation or deactivation notification (with reason)",
    { own: range(1, 12) },
  ),
  activity("users", "users.recent-logins.view", "View recent users logged in", {
    all: range(1, 12),
  }),
  activity(
    "users",
    "users.dashboard.view",
    "View user dashboard (total, active and inactive users, recent logins)",
    { yes: range(1, 9) },
  ),
  // Not in the PDF matrix (multi-factor, 2026-12-05): which roles sign in
  // with an emailed code, and whether decisions need an approval code.
  activity(
    "users",
    "users.security.set",
    "Set sign-in codes and approval codes",
    { yes: ADMIN },
    { note: "Codes are sent by email; accounts on demonstration addresses cannot receive them." },
  ),

  // ── Cooperative registry ───────────────────────────────────────────
  // Not in the PDF matrix: cooperatives are registered by RCA in CMIS, and DCS
  // takes them from there. RCA staff and the System Administrator retrieve,
  // verify and register them.
  activity(
    "cooperatives",
    "cooperatives.cmis.retrieve",
    "Retrieve a cooperative's data from CMIS",
    { yes: [11, 12] },
    { note: "Looked up by Application Ref. No. or TIN." },
  ),
  activity(
    "cooperatives",
    "cooperatives.cmis.register",
    "Verify CMIS data and register the cooperative in DCS",
    { yes: [11, 12] },
    {
      note: "Only records that pass every check; warnings must be confirmed by the reviewer.",
    },
  ),
  activity("cooperatives", "cooperatives.registry.view", "View cooperatives registered in DCS", {
    all: [11, 12],
  }),
  // Added by the project owner (not in the PDF matrix): deleting a cooperative
  // archives it. It leaves every list and its accounts are closed; its records
  // and audit history are kept.
  activity(
    "cooperatives",
    "cooperatives.registry.archive",
    "Delete (archive) a registered cooperative",
    { yes: ADMIN },
    { note: "A reason is required. The cooperative's records are kept; its user accounts are closed." },
  ),
  activity(
    "cooperatives",
    "cooperatives.portfolio.view",
    "Follow every cooperative: health, activity and issues to follow up",
    { all: [11] },
    { note: "Added by the project owner: RCA oversees the activities of all cooperatives." },
  ),

  // ── Compliance: audit, inspection, arbitration ─────────────────────
  // From the "Audit • Inspection • Arbitration" mockup (draft for business
  // validation), not the PDF matrix. Columns: 1 member, 2-5 board, 6-8
  // Supervisory Committee, 11 RCA staff, 13-18 cooperative staff.
  activity(
    "compliance",
    "compliance.request.create",
    "Submit an audit or inspection request, or a dispute",
    // Project owner, 2026-12-02: the ordinary member only has the matrix modules (no Compliance).
    { yes: [...BOARD_AND_SC, ...STAFF] },
    { note: "Evidence can be attached. An allegation is not a proven finding." },
  ),
  activity(
    "compliance",
    "compliance.case.view",
    "View audit, inspection and arbitration cases",
    { own: [14, 15, 16, 17, 18], all: [2, 3, 4, 5, 6, 7, 8, 11, 13] },
    {
      roleNotes: {
        "rca-staff": "All cooperatives (oversight).",
      },
    },
  ),
  activity(
    "compliance",
    "compliance.case.manage",
    "Plan, assign, run checklists, record findings and draft reports",
    { yes: [6, 8], deputy: [7] },
    {
      note: "Supervisory Committee. A member who is a party, witness or conflicted must recuse.",
      roleNotes: { "sc-vice-chairperson": IN_ABSENCE },
    },
  ),
  // Added by the project owner (not in the mockup): the committee's report is
  // written in DCS by the SC Secretary, reviewed by another committee member,
  // then signed by the committee before it goes to the General Assembly.
  activity(
    "compliance",
    "compliance.report.prepare",
    "Prepare the audit or inspection report in DCS and send it for review",
    { yes: [8], deputy: [6, 7] },
    { note: "SC Secretary; the SC Chair or Vice-Chair only when the Secretary is absent." },
  ),
  activity(
    "compliance",
    "compliance.report.review",
    "Review the committee's report: accept its conclusion or request changes",
    { yes: [6, 7, 8] },
    { note: "A committee member other than the one who prepared the report." },
  ),
  activity(
    "compliance",
    "compliance.report.sign",
    "Sign the accepted report for the committee",
    { yes: [6, 7, 8] },
    { note: "Two committee signatures are needed before the report goes to the GA." },
  ),
  activity(
    "compliance",
    "compliance.case.respond",
    "Respond to findings and give records or evidence",
    { yes: [2, 3, 4, 5, ...STAFF] },
    { note: "Cannot edit the committee's findings." },
  ),
  activity(
    "compliance",
    "compliance.external-review.request",
    "Request an external RCA review of an audit or inspection report",
    { yes: [2, 3, 4, 5, ...STAFF] },
    {
      // Project owner, 2026-12-02: ordinary members do not deal with RCA reviews.
      note: "The original report is kept; the RCA report is linked to it.",
    },
  ),
  activity(
    "compliance",
    "compliance.external-review.handle",
    "Screen and conduct an external review; issue the RCA report",
    { yes: [11] },
  ),
  activity(
    "compliance",
    "compliance.arbitration.decide",
    "Handle arbitration as the independent channel: hearing and decision",
    { yes: [11] },
    { note: "Parties and conflicted officials cannot direct or edit the decision." },
  ),
  activity(
    "compliance",
    "compliance.ga.record",
    "Record the General Assembly decision on a report",
    { yes: [4, 8] },
    { note: "Meeting date, quorum, resolution number and signed minutes." },
  ),
  activity("compliance", "compliance.action.view", "View corrective actions", {
    all: [...BOARD_AND_SC, 11, ...STAFF],
  }),
  activity(
    "compliance",
    "compliance.action.update",
    "Report progress and upload evidence on an assigned corrective action",
    { yes: [2, 3, 4, 5, ...STAFF] },
  ),
  activity(
    "compliance",
    "compliance.action.verify",
    "Verify a corrective action and close it",
    { yes: [6, 8], deputy: [7] },
    { roleNotes: { "sc-vice-chairperson": IN_ABSENCE } },
  ),

  // ── Governance ─────────────────────────────────────────────────────
  activity("governance", "governance.dashboard.view", "View governance dashboard", {
    all: range(1, 12),
  }),
  activity("governance", "governance.vote.cast", "Vote (eligible members)", { yes: range(1, 12) }),
  activity("governance", "governance.vote.results.view", "View vote results", {
    yes: range(1, 12),
  }),
  activity("governance", "governance.term-limit.set", "Set vote term limit", { yes: ADMIN }),
  activity("governance", "governance.leader-criteria.set", "Set criteria for leaders to be voted", {
    yes: ADMIN,
  }),
  activity(
    "governance",
    "governance.election.plan",
    "Plan and schedule an election",
    { yes: [2, 3], deputy: range(4, 9) },
    {
      note: IN_ABSENCE,
      roleNotes: {
        "sc-chairperson": "Only when the board members are absent or deactivated.",
        "sc-vice-chairperson":
          "Only when the board members and the SC Chairperson are absent or deactivated.",
      },
    },
  ),
  activity(
    "governance",
    "governance.election.update",
    "Update an election plan or schedule",
    { yes: [2, 3], deputy: range(4, 11) },
    { note: IN_ABSENCE },
  ),
  activity("governance", "governance.election.view", "View election plan or schedule", {
    yes: range(1, 11),
  }),
  activity(
    "governance",
    "governance.election.close",
    "Close an election plan or schedule",
    { yes: [2, 3], deputy: range(4, 8) },
    { note: IN_ABSENCE },
  ),
  activity(
    "governance",
    "governance.election.invite",
    "Invite members to an election",
    { yes: [2, 3], deputy: range(4, 11) },
    { note: IN_ABSENCE },
  ),
  activity("governance", "governance.election.announce", "Consolidate and announce results", {
    yes: [9],
  }),
  activity("governance", "governance.leaders.approve", "Approve and validate the list of leaders", {
    yes: [11],
  }),
  // Added by the project owner (not in the PDF matrix): the candidate list.
  // The BOD Secretary sets the candidates, the Board reviews them, the BOD
  // Chairperson sends the list to RCA, RCA approves each candidate or raises
  // a claim (the Secretary then replaces that candidate), and the BOD
  // Chairperson publishes the approved list to all members before the vote.
  activity(
    "governance",
    "governance.candidates.prepare",
    "Set election candidates and replace a candidate RCA raised a claim on",
    { yes: [4] },
    { note: "BOD Secretary." },
  ),
  // Owner's rule: a member proposes a candidate (themself or another member)
  // for a position while the election is being planned; a member proposed
  // must accept, then the BOD Secretary accepts the proposal onto the list
  // or declines it with a reason.
  activity(
    "governance",
    "governance.candidates.nominate",
    "Propose a candidate for a position",
    { yes: range(1, 8) },
    { note: "Members of the cooperative, while the election is being planned." },
  ),
  activity(
    "governance",
    "governance.candidates.view",
    "View the candidate list before it is published",
    { yes: [2, 3, 4, 5], all: [11] },
  ),
  activity(
    "governance",
    "governance.candidates.submit",
    "Return the candidate list, send it to RCA and publish it to members",
    { yes: [2], deputy: [3] },
    { note: IN_ABSENCE },
  ),
  activity(
    "governance",
    "governance.candidates.review",
    "Review candidates: approve each one or raise a claim",
    { yes: [11] },
  ),
  activity("governance", "governance.term-countdown.view", "View term limit countdown", {
    yes: range(1, 12),
  }),
  activity(
    "governance",
    "governance.meeting.schedule",
    "Schedule a general assembly meeting",
    { yes: [2], deputy: range(3, 11) },
    { note: IN_ABSENCE },
  ),
  activity(
    "governance",
    "governance.meeting.update",
    "Update a general assembly meeting schedule",
    { yes: [2], deputy: range(3, 11) },
    { note: IN_ABSENCE },
  ),
  activity("governance", "governance.meeting.view", "View general assembly meeting schedule", {
    yes: range(1, 11),
  }),
  activity(
    "governance",
    "governance.meeting.invite",
    "Send meeting invitations",
    { yes: [2], deputy: range(3, 11) },
    { note: IN_ABSENCE },
  ),
  activity("governance", "governance.invitation.view", "View meeting invitation", {
    yes: range(1, 11),
  }),
  activity(
    "governance",
    "governance.meeting.postpone",
    "Postpone a meeting",
    { yes: [2], deputy: range(3, 11) },
    { note: IN_ABSENCE },
  ),
  activity(
    "governance",
    "governance.meeting.resume",
    "Resume a meeting",
    { yes: [2, 12], deputy: range(3, 11) },
    { note: IN_ABSENCE },
  ),
  activity(
    "governance",
    "governance.invitation.accept",
    "Accept a meeting invitation",
    { yes: [1], conditional: range(2, 8) },
    {
      note: "Leaders can respond only to invitations they did not send.",
    },
  ),
  activity(
    "governance",
    "governance.invitation.decline",
    "Decline a meeting invitation (with reason)",
    { yes: [1], conditional: range(2, 8) },
    {
      note: "Leaders can respond only to invitations they did not send.",
    },
  ),
  activity("governance", "governance.attendee.verify", "Verify attendees", { yes: [6, 7, 8] }),
  activity(
    "governance",
    "governance.quorum.validate",
    "Validate attendance quorum (2/3 or 3/4)",
    { yes: [2], deputy: range(3, 8) },
    { note: IN_ABSENCE },
  ),
  activity(
    "governance",
    "governance.minutes.take",
    "Take minutes (resolutions)",
    // Changed by the project owner: every Board member may take minutes (the
    // PDF matrix had the BOD Secretary only); the SC Secretary when the Board is absent.
    { yes: [2, 3, 4, 5], deputy: [8] },
    {
      note: "Any Board member; the SC Secretary only when the Board is absent.",
      roleNotes: { "sc-secretary": IN_ABSENCE },
    },
  ),
  activity("governance", "governance.minutes.review", "Review minutes", { yes: [2, 3, 5, 6, 7] }),
  activity("governance", "governance.minutes.update", "Update minutes", { yes: [2, 3, 5, 6, 7] }),
  activity(
    "governance",
    "governance.minutes.validate",
    "Validate minutes",
    { yes: [2], deputy: [6] },
    { note: IN_ABSENCE },
  ),
  activity("governance", "governance.minutes.view", "View validated minutes", {
    yes: range(1, 11),
  }),
  activity(
    "governance",
    "governance.announcement.create",
    "Create announcements",
    { yes: [2], deputy: [3] },
    { note: IN_ABSENCE },
  ),
  activity(
    "governance",
    "governance.announcement.update",
    "Update announcements",
    { yes: [2], deputy: [3] },
    { note: IN_ABSENCE },
  ),
  activity("governance", "governance.announcement.view", "View announcements", {
    yes: COOP_PEOPLE,
  }),
  activity("governance", "governance.announcement.close", "Close and hide expired announcements", {
    yes: [2, 3],
  }),

  // ── Membership and shares ──────────────────────────────────────────
  activity("membership", "membership.dashboard.view", "View membership and shares dashboard", {
    yes: COOP_PEOPLE,
    all: [9, 10, 11, 12],
  }),
  activity(
    "membership",
    "membership.member.create",
    "Register a new member",
    { yes: [2], deputy: range(3, 8) },
    { note: IN_ABSENCE },
  ),
  activity(
    "membership",
    "membership.member.verify",
    "Validate membership and verify with NIDA",
    { yes: [2], deputy: range(3, 8) },
    { note: IN_ABSENCE },
  ),
  activity("membership", "membership.member.list", "View list of members", { all: COOP_PEOPLE }),
  activity(
    "membership",
    "membership.member.update",
    "Edit a member",
    { yes: COOP_PEOPLE },
    { note: "National ID and names cannot be changed." },
  ),
  activity(
    "membership",
    "membership.member.activate",
    "Activate members",
    { yes: [2], deputy: range(3, 8) },
    { note: IN_ABSENCE },
  ),
  activity(
    "membership",
    "membership.member.deactivate",
    "Deactivate members",
    { yes: [2], deputy: range(3, 8) },
    { note: IN_ABSENCE },
  ),
  activity(
    "membership",
    "membership.share-value.set",
    "Set share value",
    { yes: [2], deputy: [3] },
    { note: IN_ABSENCE },
  ),
  // Added by the project owner (not in the PDF matrix): the Board publishes
  // share offers and verifies that each payment was received.
  activity(
    "membership",
    "membership.offer.publish",
    "Publish a share offer to members (value, limits, closing date)",
    { yes: [2, 4], deputy: [3] },
    { roleNotes: { "bod-vice-chairperson": IN_ABSENCE } },
  ),
  activity(
    "membership",
    "membership.contribution.verify",
    "Verify that a share payment was received, or reject it",
    { yes: [2, 4], deputy: [3] },
    { roleNotes: { "bod-vice-chairperson": IN_ABSENCE } },
  ),
  activity("membership", "membership.contribution.full", "Contribute share capital at once", {
    yes: COOP_PEOPLE,
  }),
  activity(
    "membership",
    "membership.contribution.installment",
    "Contribute share capital in installments",
    { yes: COOP_PEOPLE },
    {
      note: "At most 5 installments of the share value.",
    },
  ),
  activity(
    "membership",
    "membership.contribution.view",
    "View share capital contribution details",
    { own: COOP_PEOPLE },
  ),
  activity(
    "membership",
    "membership.payout.calculate",
    "Return shares plus profit (auto-calculated)",
    { own: COOP_PEOPLE },
  ),
  activity("membership", "membership.payout.view", "View share capital returned to members", {
    yes: [2, 7],
  }),
  // Member features plan, M3 (not in the PDF matrix): the Board decides on a
  // member's request to return shares, like it verifies share payments.
  activity(
    "membership",
    "membership.payout.decide",
    "Approve (with the refund date and time) or reject a member's request to return shares",
    { yes: [2, 4], deputy: [3] },
    {
      note: "A reason is required to reject. The member is notified.",
      roleNotes: { "bod-vice-chairperson": IN_ABSENCE },
    },
  ),
  activity("membership", "membership.id.generate", "Generate membership ID", { own: COOP_PEOPLE }),
  activity("membership", "membership.id.view", "View membership ID", { own: COOP_PEOPLE }),
  activity("membership", "membership.id.update", "Update membership ID", { yes: [2] }),
  activity(
    "membership",
    "membership.certificate.generate",
    "Generate shareholder certificate",
    { own: COOP_PEOPLE },
    {
      note: "Only after all contributions are paid.",
    },
  ),
  activity("membership", "membership.certificate.view", "View shareholder certificate", {
    own: [1, 3, 4, 6, 7, 8],
    all: [2, 5],
  }),
  // Added by the project owner (not in the PDF matrix): the BOD Chairperson and
  // Secretary issue members' cards and certificates.
  activity(
    "membership",
    "membership.card.issue",
    "Issue a membership card to an active member",
    { yes: [2, 4] },
    { note: "Only when the member's share capital is fully paid." },
  ),
  activity(
    "membership",
    "membership.certificate.issue",
    "Issue a shareholder certificate to a member who has fully paid",
    { yes: [2, 4] },
    { note: "Only when the member's share capital is fully paid." },
  ),
  activity(
    "membership",
    "membership.recognition.issue",
    "Award a recognition certificate for a period",
    { yes: [2, 4] },
  ),

  // ── Production ─────────────────────────────────────────────────────
  activity(
    "production",
    "production.dashboard.view",
    "View production dashboard (planned vs harvested, sales)",
    { all: range(1, 18) },
  ),
  activity("production", "production.season.set", "Set seasons (A, B, C, continuous)", {
    yes: [2, ...range(12, 17)],
  }),
  activity("production", "production.plan.create", "Record a production plan", {
    yes: [...COOP_PEOPLE, ...STAFF],
  }),
  activity("production", "production.plan.update", "Update a production plan", {
    own: COOP_PEOPLE,
    all: STAFF,
  }),
  activity("production", "production.plan.view", "View production plans", {
    yes: COOP_PEOPLE,
    all: STAFF,
  }),
  activity(
    "production",
    "production.plan.cancel",
    "Cancel a production plan",
    { conditional: [...COOP_PEOPLE, ...STAFF] },
    {
      note: "Only plans that are not yet validated.",
    },
  ),
  // Changed by the project owner: the Vice-Chairperson validates when the
  // Chairperson is absent or the record is the Chairperson's own.
  activity(
    "production",
    "production.plan.validate",
    "Verify and validate production plans",
    { yes: [2], deputy: [3] },
    {
      roleNotes: {
        "bod-vice-chairperson":
          "When the Chairperson is absent or the plan is the Chairperson's own.",
      },
    },
  ),
  // Not in the PDF matrix: read-only list of harvests for RCA oversight.
  activity("production", "production.harvest.view", "View harvest records", {}, {}),
  activity("production", "production.harvest.record", "Record harvest at once", {
    own: [1, ...range(3, 8)],
    all: [2, ...STAFF],
  }),
  activity("production", "production.harvest.record-batch", "Record harvest in batches", {
    own: [1, ...range(3, 8)],
    all: [2, ...STAFF],
  }),
  activity("production", "production.harvest.update", "Update harvest", {
    own: [1, ...range(3, 8)],
    all: [2, ...STAFF],
  }),
  activity("production", "production.harvest.cancel", "Cancel recorded harvest", {
    own: [1, ...range(3, 8)],
    all: [2, ...STAFF],
  }),
  activity("production", "production.harvest.complete", "Mark harvest complete", {
    own: [1, ...range(3, 8)],
    all: [2, ...STAFF],
  }),
  activity(
    "production",
    "production.harvest.validate",
    "Verify and validate harvest",
    { all: [2], deputy: [3] },
    {
      roleNotes: {
        "bod-vice-chairperson":
          "When the Chairperson is absent or the harvest is the Chairperson's own.",
      },
    },
  ),
  activity("production", "production.cluster.set", "Set clusters", { yes: ADMIN }),
  // Added by the project owner (not in the PDF matrix): a cooperative works in
  // the clusters and value chains RCA registered for it. The Board may ask for
  // another value chain; RCA accepts or rejects the request.
  activity(
    "production",
    "production.value-chain.request",
    "Ask RCA to add a value chain to the cooperative",
    { yes: [2], deputy: [3] },
    { roleNotes: { "bod-vice-chairperson": IN_ABSENCE } },
  ),
  activity(
    "production",
    "production.value-chain.approve",
    "Accept or reject a cooperative's value chain request",
    { yes: [11] },
  ),
  activity("production", "production.value-chain.set", "Set value chains under clusters", {
    yes: ADMIN,
  }),
  activity(
    "production",
    "production.crop-category.create",
    "Register crop category under a value chain",
    { yes: [2, ...range(12, 18)] },
  ),
  activity("production", "production.crop.create", "Register crop under a crop category", {
    yes: [2, ...range(12, 18)],
  }),
  activity("production", "production.cluster.update", "Update clusters", { yes: ADMIN }),
  activity("production", "production.value-chain.update", "Update value chains", { yes: ADMIN }),
  activity("production", "production.crop-category.update", "Update crop categories", {
    yes: [2, ...range(12, 18)],
  }),
  activity("production", "production.crop.update", "Update crops", { yes: [2, ...range(12, 18)] }),
  activity("production", "production.cluster.view", "View clusters", {
    yes: [...COOP_PEOPLE, ...range(12, 18)],
  }),
  activity("production", "production.value-chain.view", "View value chains", {
    yes: [...COOP_PEOPLE, ...range(12, 18)],
  }),
  activity("production", "production.crop-category.view", "View crop categories", {
    yes: [...COOP_PEOPLE, ...range(12, 18)],
  }),
  activity("production", "production.crop.view", "View crops", {
    yes: [...COOP_PEOPLE, ...range(12, 18)],
  }),
  // Not in the PDF matrix: read-only list of sales for RCA oversight.
  // Project owner, 2026-12-02: the ordinary member does not record sales; they only view
  // the cooperative's sales data.
  activity("production", "production.sale.view", "View sales", { all: [1] }, {}),
  activity("production", "production.sale.record", "Record sales", {
    own: range(3, 8),
    all: [2],
    yes: [13],
  }),
  activity("production", "production.sale.update", "Update sales", {
    own: range(3, 8),
    all: [2],
    yes: [13],
  }),
  activity("production", "production.sale.cancel", "Cancel sales", {
    own: range(3, 8),
    all: [2],
    yes: [13],
  }),
  activity("production", "production.sale.validate", "Verify and validate sales", { all: [2, 13] }),
  // Added by the project owner (not in the PDF matrix): market linkage. Producers offer
  // the yield they have not sold; the cooperative and oversight staff link them with buyers.
  activity("production", "production.market.view", "View market offers of unsold yield", {
    yes: range(1, 11),
    all: STAFF,
  }),
  activity("production", "production.market.offer", "Offer unsold yield to buyers", {
    own: [1, ...range(3, 8)],
    all: [2, ...STAFF],
  }),

  // ── Finance ────────────────────────────────────────────────────────
  // Changed by the project owner: the Board (Chair; Vice-Chair when absent)
  // sets the cooperative's bank accounts and controls every money movement.
  activity(
    "finance",
    "finance.bank-account.set",
    "Set bank accounts",
    { yes: [2, 12, 13], deputy: [3] },
    { roleNotes: { "bod-vice-chairperson": IN_ABSENCE } },
  ),
  // Not in the PDF matrix: read-only bank accounts for RCA oversight.
  activity("finance", "finance.bank-account.view", "View bank accounts", {}, {}),
  activity("finance", "finance.income.record", "Record income transactions", { yes: [13] }),
  activity("finance", "finance.income.update", "Update income transactions", { yes: [13] }),
  activity("finance", "finance.income.validate", "Verify and validate income transactions", {
    yes: [2],
  }),
  activity("finance", "finance.income.view", "View income transactions", {
    yes: [...COOP_PEOPLE, ...STAFF],
  }),
  activity("finance", "finance.expense.record", "Record expense transactions", { yes: [13] }),
  activity("finance", "finance.expense.update", "Update expense transactions", { yes: [13] }),
  activity(
    "finance",
    "finance.transaction.validate",
    "Verify and validate transactions; reverse a validated one",
    { yes: [2], deputy: [3] },
    { roleNotes: { "bod-vice-chairperson": IN_ABSENCE } },
  ),
  // Added by the project owner: transfers between the cooperative's accounts.
  activity(
    "finance",
    "finance.transfer.initiate",
    "Request a transfer between the cooperative's accounts",
    { yes: [13, 14] },
  ),
  activity(
    "finance",
    "finance.transfer.approve",
    "Approve or reject a transfer",
    { yes: [2], deputy: [3] },
    { roleNotes: { "bod-vice-chairperson": IN_ABSENCE } },
  ),
  // Not in the PDF matrix: the project owner lets the System Administrator see
  // every cooperative's transactions (read only; recording and validating stay
  // with the cooperative).
  activity(
    "finance",
    "finance.transaction.view",
    "View transactions",
    { yes: [...COOP_PEOPLE, ...STAFF], all: ADMIN },
    { roleNotes: { "system-admin": "Read only, all cooperatives. Added by the project owner." } },
  ),
  activity("finance", "finance.profit.calculate", "Auto-calculate profits", { yes: [13, 14, 15] }),
  activity("finance", "finance.profit.validate", "Verify and validate profits", { yes: [2] }),
  activity("finance", "finance.profit.view", "View profits", { yes: [...COOP_PEOPLE, ...STAFF] }),
  activity("finance", "finance.balance-sheet.record", "Record balance sheet", { yes: [13, 14] }),
  activity("finance", "finance.balance-sheet.update", "Update balance sheet", { yes: [13, 14] }),
  activity("finance", "finance.balance-sheet.validate", "Verify and validate balance sheet", {
    yes: [2],
  }),
  activity("finance", "finance.balance-sheet.view", "View balance sheet", {
    yes: [...COOP_PEOPLE, ...STAFF],
  }),
  activity("finance", "finance.ledger.record", "Record ledger book", { yes: [13, 14, 15] }),
  activity("finance", "finance.ledger.update", "Update ledger book", { yes: [13, 14, 15] }),
  activity("finance", "finance.ledger.validate", "Verify and validate ledger book", {
    yes: [2, 13],
  }),
  activity("finance", "finance.ledger.view", "View ledger book", {
    yes: [...COOP_PEOPLE, 13, 14, 15],
  }),

  // ── Assets and liabilities ─────────────────────────────────────────
  activity("assets", "assets.asset.record", "Record assets", { yes: [2, ...STAFF] }),
  activity("assets", "assets.asset.update", "Update assets", { yes: [2, ...STAFF] }),
  activity("assets", "assets.asset.view", "View list of assets", {
    yes: [...COOP_PEOPLE, ...STAFF],
  }),
  activity("assets", "assets.depreciation.record", "Depreciate assets", { yes: [2, 13, 14, 15] }),
  activity("assets", "assets.depreciation.view", "View depreciation", {
    yes: [...COOP_PEOPLE, 13, 14, 15],
  }),
  activity("assets", "assets.liability.record-owed", "Record liabilities owed by the cooperative", {
    yes: [2, 13, 14, 15],
  }),
  activity(
    "assets",
    "assets.liability.record-receivable",
    "Record liabilities owed by other companies and members",
    { yes: [2, 13, 14, 15] },
  ),
  activity(
    "assets",
    "assets.loan-plan.manage",
    "Generate loan payment plan, mark paid installments, attach proof",
    { yes: [2, 13, 14, 15] },
  ),
  activity("assets", "assets.liability.view", "View liabilities and loan payment plans", {
    yes: [...COOP_PEOPLE, 13, 14, 15],
  }),

  // ── Features available across modules ──────────────────────────────
  activity("general", "general.search", "Search all modules", { yes: [...COOP_PEOPLE, ...STAFF] }),
  activity("general", "general.filter", "Filter all modules", { yes: [...COOP_PEOPLE, ...STAFF] }),
  activity("general", "general.upload", "Upload documents (Excel, CSV, PDF)", {
    yes: [...COOP_PEOPLE, ...STAFF],
  }),
  activity("general", "general.download", "Download documents (Excel, CSV, PDF)", {
    yes: [...COOP_PEOPLE, ...STAFF],
  }),

  // ── Reports ────────────────────────────────────────────────────────
  activity(
    "reports",
    "reports.generate",
    "Generate and download reports (CSV, Excel, PDF)",
    { yes: range(1, 18) },
    {
      note: "Each role gets the reports for the data it can see.",
    },
  ),

  // ── System logs ────────────────────────────────────────────────────
  activity("system-logs", "system-logs.view", "View system logs", { yes: ADMIN }),
  activity("system-logs", "system-logs.download", "Download system logs as PDF", { yes: ADMIN }),
];

/**
 * Added by the project owner (not in the PDF matrix): RCA Staff oversee the
 * activities of every cooperative. They may VIEW every module's records for
 * all cooperatives and use search, filter and download. Recording, updating
 * and validating stay with each cooperative.
 */
const RCA_OVERSIGHT: [key: string, level: AccessLevel][] = [
  ["governance.announcement.view", "all"],
  ["membership.member.list", "all"],
  ["membership.contribution.view", "all"],
  ["membership.payout.view", "all"],
  ["membership.certificate.view", "all"],
  ["production.cluster.view", "all"],
  ["production.value-chain.view", "all"],
  ["production.crop-category.view", "all"],
  ["production.crop.view", "all"],
  ["production.plan.view", "all"],
  ["production.harvest.view", "all"],
  ["production.sale.view", "all"],
  ["finance.bank-account.view", "all"],
  ["finance.income.view", "all"],
  ["finance.transaction.view", "all"],
  ["finance.profit.view", "all"],
  ["finance.balance-sheet.view", "all"],
  ["finance.ledger.view", "all"],
  ["assets.asset.view", "all"],
  ["assets.depreciation.view", "all"],
  ["assets.liability.view", "all"],
  ["general.search", "yes"],
  ["general.filter", "yes"],
  ["general.download", "yes"],
];
for (const [key, level] of RCA_OVERSIGHT) {
  const item = activities.find((activity) => activity.key === key);
  if (!item) throw new Error(`RCA oversight: unknown activity "${key}"`);
  if (item.access["rca-staff"]) continue;
  item.access["rca-staff"] = level;
  item.roleNotes = {
    ...item.roleNotes,
    "rca-staff": "Read only, all cooperatives. Added by the project owner.",
  };
}

/**
 * The published matrix (this file) is the baseline and is never changed at
 * run time: the System Administrator's changes live in the database and
 * `AccessService` applies them on top, in its own copy.
 */
export const BASELINE: readonly Readonly<Activity>[] = activities.map((item) =>
  Object.freeze(structuredClone(item)),
);

export const MODULE_IDS: ModuleId[] = [
  "users",
  "cooperatives",
  "compliance",
  "governance",
  "membership",
  "production",
  "finance",
  "assets",
  "general",
  "reports",
  "system-logs",
];

export const ACCESS_LEVELS: AccessLevel[] = ["yes", "own", "all", "deputy", "conditional"];

/**
 * Privileges that keep the System Administrator able to manage users and
 * privileges. They cannot be deactivated, and the administrator keeps them.
 */
export const LOCKED_PRIVILEGES = new Set([
  "users.privilege.create",
  "users.privilege.update",
  "users.privilege.activate",
  "users.privilege.deactivate",
  "users.privilege.assign",
  "users.account.create",
  "users.account.update",
  "users.account.activate",
  "users.account.deactivate",
  // Keeps the administrator able to turn codes off if email stops working.
  "users.security.set",
]);

/** Session timeout from the matrix: sign out after 3 hours without activity. */
export const SESSION_IDLE_TIMEOUT_MS = 3 * 60 * 60 * 1000;
