/** Examples of the election plan flow (plans, candidates, appeals, ballot and results). */
const COOP = 'abahuzamugambi';
const person = { id: 'ABK-0120', name: 'Jeanne Uwase', number: 'ABK-0120', role: 'Member' };
const other = { id: 'ABK-0131', name: 'Damascene Nsengiyumva', number: 'ABK-0131', role: 'Member' };
const cv = { id: '3f6c2a8e-2b0d-4f3a-9c1e-7d2b5a4e9f10', name: 'cv-uwase.pdf', mime: 'application/pdf', size: 120_331, docType: 'CV' };
const photo = { id: '7a1d4c5e-9b2f-4e8a-8d3c-1f6b0a2e4c88', name: 'photo.jpg', mime: 'image/jpeg', size: 80_120, docType: 'Passport photo' };
const position = { id: 'p-chair', title: 'Chairperson of the Board', seats: 1, maxCandidates: 4, requirementIds: ['r-id', 'r-cv', 'r-shares'] };

const input = {
  title: 'Board election 2027',
  description: 'Election of the Chairperson of the Board for the next term.',
  cooperativeId: COOP,
  venue: 'Cooperative hall, Maraba',
  zone: 'Africa/Kigali',
  positions: [position],
  dates: {
    invitation: '2027-01-05T07:00:00.000Z',
    applicationDeadline: '2027-01-12T15:00:00.000Z',
    verificationDeadline: '2027-01-18T15:00:00.000Z',
    electionDate: '2027-01-25',
    votingStart: '2027-01-25T06:00:00.000Z',
    votingEnd: '2027-01-25T15:00:00.000Z',
  },
  boardMemberIds: ['ABK-0003'],
  quorumRule: '2/3 of the members',
  snapshotDate: '2027-01-04',
  instructions: 'Bring your membership card.',
  allowAbstain: true,
  nominationsEnabled: false,
  requirementsVersion: 1,
};
const plan = {
  ...input,
  id: 'EP-2027-001',
  cooperativeName: 'Abahuzamugambi Coffee Cooperative',
  status: 'Applications Open',
  version: 1,
  createdBy: 'Eric Niyonzima',
  updatedAt: '2027-01-05T07:00:00.000Z',
  statusDates: { Planning: '2027-01-02T09:00:00.000Z', 'Applications Open': '2027-01-05T07:00:00.000Z' },
  audit: [{ at: '2027-01-02T09:00:00.000Z', actor: 'Eric Niyonzima', role: 'BOD Secretary', action: 'Created the plan' }],
  previous: null,
  invitationMessage: 'Dear members, please apply or suggest a candidate.',
};

const requirement = { id: 'r-cv', kind: 'cv', name: 'CV', enabled: true, mandatory: true, automatic: false, document: 'cv' };
const sets = [{ positionTitle: 'Chairperson of the Board', requirements: [requirement] }];
const version = { version: 2, savedAt: '2026-12-20T08:00:00.000Z', savedBy: 'Samuel Iradukunda', sets, usedBy: [{ planId: plan.id, title: plan.title }] };

const application = {
  id: 'APP-2027-0001',
  planId: plan.id,
  planTitle: plan.title,
  positionId: position.id,
  positionTitle: position.title,
  candidate: person,
  photo,
  documents: [cv],
  checks: [
    { requirementId: 'r-id', name: 'Verified ID (NIDA)', result: 'pass' },
    { requirementId: 'r-cv', name: 'CV', result: 'pending' },
  ],
  status: 'Submitted',
  submittedAt: '2027-01-06T10:00:00.000Z',
  outcome: null,
  suggestions: 3,
};
const decision = { applicationId: application.id, decision: 'Not qualified', failedRequirementIds: ['r-cv'], note: 'The CV is not complete.' };
const appeal = {
  id: 'APL-2027-0001',
  applicationId: application.id,
  planTitle: plan.title,
  positionTitle: position.title,
  candidate: person,
  reason: 'My CV was complete; I attach it again.',
  documents: [cv],
  status: 'Submitted',
  submittedAt: '2027-01-19T08:00:00.000Z',
  committeeReasons: ['The CV is not complete. Not met: CV.'],
  notified: [{ name: 'Grace Mutesi', role: 'RCA Staff', at: '2027-01-19T08:00:00.000Z' }],
};

export const ELECTION_PLAN_EXAMPLES: Record<string, unknown> = {
  PersonRef: person,
  ElectionPlanInput: input,
  ElectionPlan: plan,
  ElectionPlanSaved: { message: 'Plan saved.', plan },
  PlanReason: { reason: 'Use the sector hall: ours is too small.' },
  PublishElectionPlan: { message: 'Dear members, please apply or suggest a candidate.' },
  AnswerPlanInvitation: { answer: 'Accepted', reason: '' },
  MyPlanInvitation: { planId: plan.id, answer: 'Accepted', reference: 'INV-7K2Q9M4D', answeredAt: '2027-01-06T08:00:00.000Z' },
  PlanInvitationSummary: {
    planId: plan.id,
    invited: 186,
    accepted: 118,
    declined: 9,
    noAction: 59,
    reasons: [{ reason: 'Travelling on the election day', count: 9 }],
    quorum: { rule: input.quorumRule, required: 124, confirmed: 118 },
  },
  PlanRequirement: requirement,
  SavePlanRequirements: { sets },
  PlanRequirementVersion: version,
  PlanRequirementVersionSaved: { message: 'Saved as a new version.', version },
  PlanApplicationInput: { planId: plan.id, positionId: position.id, documents: { cv: cv.id }, photoFileId: photo.id },
  PlanApplication: application,
  PlanApplicationSaved: { message: 'Application submitted.', application },
  PlanSuggest: { positionId: position.id, personId: other.id },
  PlanSuggestion: { planId: plan.id, positionId: position.id, positionTitle: position.title, person: other, count: 3, mine: true, applied: false },
  PlanSuggested: { message: `You suggested ${other.name} for ${position.title}.`, positionTitle: position.title, person: other, count: 3 },
  PlanCommitteeDecision: decision,
  PlanCommitteeDecisionSaved: { message: 'Decision saved.', decision },
  PlanPositionReview: {
    planId: plan.id,
    positionId: position.id,
    positionTitle: `${position.title} · ${plan.title}`,
    locked: false,
    candidates: [application],
    decisions: [decision],
  },
  SubmitPlanReview: { planId: plan.id, positionId: position.id },
  PlanReviewLocked: { message: 'Decisions are final. Each member was told.', locked: true },
  ConfirmPlanCandidates: { planId: plan.id },
  PlanAppealInput: { applicationId: application.id, reason: appeal.reason, fileIds: [cv.id] },
  PlanAppeal: appeal,
  PlanAppealSaved: { message: 'Appeal submitted. The Board Chair, RCA and the district were told.', appeal },
  DecidePlanAppeal: { decision: 'Upheld', reason: 'The CV the member sent is complete.' },
  PlanBallot: {
    planId: plan.id,
    allowAbstain: true,
    votingEnd: input.dates.votingEnd,
    zone: input.zone,
    positions: [
      {
        positionId: position.id,
        title: position.title,
        candidates: [{ applicationId: application.id, name: person.name, photoUrl: `/api/files/${photo.id}` }],
        voted: false,
      },
    ],
  },
  CastPlanVote: { positionId: position.id, applicationId: application.id },
  PlanVoteReceipt: { reference: 'VR-3HX8PQ2R', positionId: position.id, recordedAt: '2027-01-25T07:12:00.000Z' },
  PlanVotingTally: {
    planId: plan.id,
    title: plan.title,
    status: 'Voting Closed',
    zone: input.zone,
    votingStart: input.dates.votingStart,
    votingEnd: input.dates.votingEnd,
    eligible: 2,
    voted: [person],
    notVoted: [other],
    positions: [{ positionId: position.id, title: position.title, seats: 1, abstain: 0, candidates: [{ applicationId: application.id, name: person.name, votes: 1 }] }],
  },
  PlanResults: {
    planId: plan.id,
    title: plan.title,
    electionDate: input.dates.electionDate,
    closedAt: input.dates.votingEnd,
    venue: input.venue,
    zone: input.zone,
    eligible: 186,
    participation: 156,
    positions: [
      {
        positionId: position.id,
        title: position.title,
        candidates: [{ applicationId: application.id, name: person.name, photoUrl: null, votes: 98, percent: 62.8, mark: 62.8, passed: true }],
      },
    ],
    officer: null,
  },
};
