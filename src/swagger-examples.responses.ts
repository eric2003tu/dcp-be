/**
 * Examples of the aggregate responses, captured from the API on the seeded
 * demonstration data (lists trimmed to two items). Regenerate them after
 * changing these responses.
 */
export const RESPONSE_EXAMPLES: Record<string, unknown> = {
  "LogPage": {
    "items": [
      {
        "id": "21",
        "at": "2026-12-02T13:26:56.285Z",
        "user": "Grace Mutesi",
        "role": "RCA Staff",
        "action": "Retrieved RCA/0000/2018 from CMIS",
        "detail": "",
        "module": "Cooperative registry",
        "result": "Completed",
        "kind": "Viewed",
        "recordId": "",
        "cooperative": ""
      },
      {
        "id": "20",
        "at": "2026-12-02T13:26:53.053Z",
        "user": "Jeanne Uwase",
        "role": "Member",
        "action": "Signed in",
        "detail": "",
        "module": "User management",
        "result": "Completed",
        "kind": "Sign-in",
        "recordId": "member",
        "cooperative": "Abahuzamugambi Coffee Cooperative"
      }
    ],
    "total": 21,
    "page": 1,
    "pageSize": 2,
    "modules": [
      "Cooperative registry",
      "Reports"
    ]
  },
  "CmisLookupResult": {
    "query": "RCA/0000/2018",
    "cooperative": {
      "unreadable": {},
      "name": "ABAVUMVU",
      "applicationRefNo": "RCA/0000/2018",
      "tinNo": null,
      "province": "Iburasirazuba",
      "district": "Nyagatare",
      "sector": "KARANGAZI",
      "cell": "mbare",
      "village": "Kajumo",
      "cluster": "Ubukorikori n ubugeni",
      "valueChain": "Gutaka (amasaro )",
      "registrationType": "Non-financial",
      "cooperativeType": "Non-financial",
      "specialGroup": null,
      "appliedDate": "2018-09-05",
      "approvedDate": null,
      "male": 1,
      "female": 0,
      "totalMembers": 1,
      "workingWithDisability": 0,
      "diaspora": 0,
      "adults": 1,
      "youth": 0,
      "shareValue": 20000,
      "numberOfShares": 100,
      "totalShareCapital": 20000
    },
    "checks": [
      {
        "id": "name",
        "group": "Identification",
        "label": "Cooperative name",
        "status": "pass",
        "detail": "Present."
      },
      {
        "id": "ref",
        "group": "Identification",
        "label": "Application Ref. No.",
        "status": "pass",
        "detail": "Format RCA/NNNN/YYYY."
      }
    ],
    "failures": 1,
    "warnings": 2,
    "demo": true
  },
  "CmisRecord": {
    "unreadable": {},
    "name": "ABAVUMVU",
    "applicationRefNo": "RCA/0000/2018",
    "tinNo": null,
    "province": "Iburasirazuba",
    "district": "Nyagatare",
    "sector": "KARANGAZI",
    "cell": "mbare",
    "village": "Kajumo",
    "cluster": "Ubukorikori n ubugeni",
    "valueChain": "Gutaka (amasaro )",
    "registrationType": "Non-financial",
    "cooperativeType": "Non-financial",
    "specialGroup": null,
    "appliedDate": "2018-09-05",
    "approvedDate": null,
    "male": 1,
    "female": 0,
    "totalMembers": 1,
    "workingWithDisability": 0,
    "diaspora": 0,
    "adults": 1,
    "youth": 0,
    "shareValue": 20000,
    "numberOfShares": 100,
    "totalShareCapital": 20000
  },
  "RegisteredCooperative": {
    "id": "abahuzamugambi",
    "name": "Abahuzamugambi Coffee Cooperative",
    "sector": "Maraba",
    "district": "Huye",
    "province": "Amajyepfo",
    "ref": "RCA/0127/2012",
    "tinNo": "102345678",
    "shareValue": 5000,
    "registeredAt": "",
    "source": "Sample data",
    "cmis": null,
    "registeredBy": "",
    "acceptedWarnings": []
  },
  "Portfolio": {
    "items": [
      {
        "id": "abahuzamugambi",
        "name": "Abahuzamugambi Coffee Cooperative",
        "sector": "Maraba",
        "district": "Huye",
        "province": "Amajyepfo",
        "cluster": "Ubuhinzi",
        "valueChain": "Ikawa",
        "members": 10,
        "female": 5,
        "youth": 3,
        "shareCapital": 220000,
        "production": 24,
        "lastAssembly": "2026-09-14",
        "boardTermEnds": "2028-12-09",
        "reportsMissing": 0,
        "openCases": 6,
        "overdueActions": 3,
        "pendingValidations": 11,
        "lastActivity": "2026-12-02",
        "users": 14,
        "issues": [
          {
            "text": "3 corrective actions overdue",
            "level": "risk"
          },
          {
            "text": "Production at 24% of plan",
            "level": "watch"
          }
        ],
        "health": "At risk"
      },
      {
        "id": "abakorerabushake-kivu",
        "name": "Abakorerabushake Kivu Fishers",
        "sector": "Gihundwe",
        "district": "Rusizi",
        "province": "Iburengerazuba",
        "cluster": "",
        "valueChain": "",
        "members": 0,
        "female": 0,
        "youth": 0,
        "shareCapital": 0,
        "production": null,
        "lastAssembly": "",
        "boardTermEnds": "",
        "reportsMissing": 0,
        "openCases": 0,
        "overdueActions": 0,
        "pendingValidations": 0,
        "lastActivity": "",
        "users": 0,
        "issues": [
          {
            "text": "No general assembly recorded in DCS",
            "level": "watch"
          },
          {
            "text": "No activity in DCS yet",
            "level": "watch"
          }
        ],
        "health": "Follow up"
      }
    ],
    "totals": {
      "cooperatives": 5,
      "members": 10,
      "female": 5,
      "youth": 3,
      "shareCapital": 220000,
      "health": {
        "At risk": 1,
        "Follow up": 4,
        "Good": 0
      },
      "openCases": 6,
      "overdueActions": 3,
      "reportsMissing": 0
    }
  },
  "PortfolioItem": {
    "id": "abahuzamugambi",
    "name": "Abahuzamugambi Coffee Cooperative",
    "sector": "Maraba",
    "district": "Huye",
    "province": "Amajyepfo",
    "cluster": "Ubuhinzi",
    "valueChain": "Ikawa",
    "members": 10,
    "female": 5,
    "youth": 3,
    "shareCapital": 220000,
    "production": 24,
    "lastAssembly": "2026-09-14",
    "boardTermEnds": "2028-12-09",
    "reportsMissing": 0,
    "openCases": 6,
    "overdueActions": 3,
    "pendingValidations": 11,
    "lastActivity": "2026-12-02",
    "users": 14,
    "issues": [
      {
        "text": "3 corrective actions overdue",
        "level": "risk"
      },
      {
        "text": "Production at 24% of plan",
        "level": "watch"
      }
    ],
    "health": "At risk"
  },
  "GovernanceDashboard": {
    "cooperativeId": "abahuzamugambi",
    "members": 412,
    "election": {
      "electionId": "EL-2026-01",
      "title": "Supervisory Committee by-election",
      "votingDay": "2026-06-20",
      "status": "Closed",
      "eligible": 401,
      "voted": 354,
      "turnoutPercent": 88,
      "byGender": { "female": 198, "male": 151, "notRecorded": 5 }
    },
    "elections": {
      "count": 3,
      "held": 2,
      "upcoming": 1,
      "eligible": 749,
      "voted": {
        "total": 354,
        "male": 0,
        "female": 0,
        "unknown": 354
      },
      "results": [
        {
          "election": "Supervisory Committee by-election",
          "electionId": "EL-2026-01",
          "cooperative": "Abahuzamugambi Coffee Cooperative",
          "votingDay": "2026-06-20",
          "position": "Secretary",
          "total": 354,
          "winner": "EL-2026-01-C1",
          "candidates": [
            {
              "id": "EL-2026-01-C1",
              "name": "Patrick Nshimiyimana",
              "votes": 241
            },
            {
              "id": "EL-2026-01-C2",
              "name": "Damascene Nsengiyumva",
              "votes": 113
            }
          ]
        }
      ]
    },
    "meetings": {
      "total": 6,
      "held": 4,
      "upcoming": 1,
      "pendingInvitations": 0,
      "postponed": 1,
      "cancelled": 0,
      "averageAttendancePercent": 88,
      "quorumMet": 4,
      "byStatus": {
        "total": 6,
        "completed": 4,
        "pending": 1,
        "postponed": 1,
        "cancelled": 0
      },
      "byType": [
        {
          "type": "General Assembly",
          "count": 4
        },
        {
          "type": "Extraordinary General Assembly",
          "count": 0
        }
      ],
      "invitations": {
        "meetings": 6,
        "sent": 56,
        "confirmed": 33,
        "declined": 0,
        "pending": 23
      },
      "attendance": {
        "invited": 32,
        "attended": 28
      },
      "quorum": {
        "held": 4,
        "met": 4,
        "notMet": 1
      },
      "postponedList": [
        {
          "id": "GA-2026-02",
          "title": "Mid-year review",
          "cooperative": "Abahuzamugambi Coffee Cooperative",
          "date": "2026-07-11",
          "reason": "Quorum could not be reached."
        }
      ],
      "nextMeetings": [
        {
          "id": "GA-2026-04",
          "title": "Annual general assembly",
          "type": "General Assembly",
          "cooperative": "Abahuzamugambi Coffee Cooperative",
          "date": "2026-12-05",
          "confirmed": 9,
          "invited": 12
        }
      ]
    },
    "terms": [
      {
        "id": "abahuzamugambi",
        "cooperative": "Abahuzamugambi Coffee Cooperative",
        "district": "Huye",
        "ends": "2028-12-09",
        "daysLeft": 738
      }
    ],
    "minutesPending": 1,
    "announcementsLive": 2,
    "actionItems": {
      "total": 1,
      "done": 1,
      "overdue": 0
    }
  },
  "MembershipDashboard": {
    "members": {
      "total": 12,
      "active": 10,
      "pending": 1,
      "inactive": 1,
      "male": 5,
      "female": 5,
      "youth": 3,
      "pendingNida": 1
    },
    "shareCapital": {
      "total": 220000,
      "awaitingVerification": 30000,
      "thisYear": 220000,
      "perMonth": [
        {
          "period": "2026-03",
          "amount": 80000,
          "payments": 8
        },
        {
          "period": "2026-09",
          "amount": 50000,
          "payments": 5
        }
      ],
      "perQuarter": [
        {
          "period": "2026 Q1",
          "amount": 80000,
          "payments": 8
        },
        {
          "period": "2026 Q3",
          "amount": 50000,
          "payments": 5
        }
      ],
      "perYear": [
        {
          "period": "2026",
          "amount": 220000,
          "payments": 17
        }
      ],
      "individual": [
        {
          "member": "Claudine Mukamana",
          "number": "ABK-0134",
          "shares": 11,
          "paid": 55000,
          "due": 55000
        },
        {
          "member": "Jean Bosco Twizeyimana",
          "number": "ABK-0155",
          "shares": 9,
          "paid": 45000,
          "due": 45000
        }
      ]
    },
    "certificates": {
      "cards": 0,
      "shareCertificates": 5,
      "recognitions": 0
    }
  },
  "MyMembership": {
    "member": {
      "id": "ABK-0120",
      "cooperativeId": "abahuzamugambi",
      "createdBy": "Emmanuel Habimana",
      "createdAt": "2012-01-15T08:00:00.000Z",
      "updatedBy": "Emmanuel Habimana",
      "updatedAt": "2026-12-02T13:07:47.460Z",
      "source": "Sample data",
      "number": "ABK-0120",
      "name": "Jeanne Uwase",
      "nationalId": "1196074810025530",
      "gender": "Female",
      "age": "Adult",
      "birthYear": 1960,
      "phone": "",
      "joined": "2012-01-15",
      "shares": 5,
      "nida": "Verified",
      "status": "Active",
      "statusReason": "",
      "dateOfBirth": "1960-03-08",
      "email": "jeanne.uwase@example.com",
      "category": ["Adult"],
      "location": { "province": "Southern Province", "district": "Huye", "sector": "Maraba", "cell": "Shanga", "village": "Kabuye" },
      "stage": "Approved",
      "stageReason": "",
      "resolution": [],
      "history": [],
      "overdueSince": "",
      "cmisSentAt": ""
    },
    "balance": {
      "shareValue": 5000,
      "shares": 5,
      "due": 25000,
      "paid": 10000,
      "awaitingAmount": 10000,
      "awaitingShares": 0,
      "outstanding": 15000,
      "openOffer": null,
      "plan": null,
      "overdueSince": "",
      "deactivationOn": "",
      "warnedAt": ""
    },
    "payments": [
      {
        "id": "SC-2401",
        "cooperativeId": "abahuzamugambi",
        "createdBy": "Jeanne Uwase",
        "createdAt": "2026-09-10T08:00:00.000Z",
        "updatedBy": "Jeanne Uwase",
        "updatedAt": "2026-12-02T13:07:48.135Z",
        "source": "Sample data",
        "reference": "SC-2401",
        "member": "Jeanne Uwase",
        "offerId": "",
        "shares": 0,
        "amount": 10000,
        "type": "Installment 2 of 5",
        "method": "Mobile money",
        "transactionId": "",
        "date": "2026-09-10",
        "status": "Awaiting verification",
        "committeeBy": "",
        "committeeOn": "",
        "commitmentId": "",
        "verifiedBy": "",
        "verifiedOn": "",
        "rejectReason": "",
        "proof": []
      },
      {
        "id": "SC-2400",
        "cooperativeId": "abahuzamugambi",
        "createdBy": "Jeanne Uwase",
        "createdAt": "2026-03-10T08:00:00.000Z",
        "updatedBy": "Jeanne Uwase",
        "updatedAt": "2026-12-02T13:07:48.135Z",
        "source": "Sample data",
        "reference": "SC-2400",
        "member": "Jeanne Uwase",
        "offerId": "",
        "shares": 0,
        "amount": 10000,
        "type": "Installment 1 of 5",
        "method": "Mobile money",
        "transactionId": "",
        "date": "2026-03-10",
        "status": "Paid",
        "committeeBy": "",
        "committeeOn": "",
        "commitmentId": "",
        "verifiedBy": "Emmanuel Habimana",
        "verifiedOn": "2026-03-10",
        "rejectReason": "",
        "proof": []
      }
    ],
    "documents": []
  },
  "Catalogue": {
    "clusters": [
      {
        "id": 1,
        "name": "Ubuhinzi",
        "english": "Agriculture",
        "updatedBy": "RCA list",
        "updatedAt": "2025-01-10T08:00:00.000Z"
      },
      {
        "id": 2,
        "name": "Ubworozi",
        "english": "Livestock",
        "updatedBy": "RCA list",
        "updatedAt": "2025-01-10T08:00:00.000Z"
      }
    ],
    "valueChains": [
      {
        "id": 1,
        "name": "Ibigori",
        "clusterId": 1,
        "isic": "A011101",
        "updatedBy": "RCA list",
        "updatedAt": "2025-01-10T08:00:00.000Z"
      },
      {
        "id": 2,
        "name": "Ibihumyo / ibyobo",
        "clusterId": 1,
        "isic": "A011304",
        "updatedBy": "RCA list",
        "updatedAt": "2025-01-10T08:00:00.000Z"
      }
    ],
    "categories": [
      {
        "id": "5b7bee37-d568-4490-acc3-19b12d2322a4",
        "valueChainId": 11,
        "name": "Cherries",
        "updatedBy": "RCA list",
        "updatedAt": "2025-01-10T08:00:00.000Z"
      },
      {
        "id": "c032edb0-2249-4236-a699-e86518592067",
        "valueChainId": 6,
        "name": "Intercrop",
        "updatedBy": "RCA list",
        "updatedAt": "2025-01-10T08:00:00.000Z"
      }
    ],
    "crops": [
      {
        "id": "32a9c82b-e47b-46a6-abf4-b8e460451c18",
        "categoryId": "5b7bee37-d568-4490-acc3-19b12d2322a4",
        "name": "Arabica red cherries",
        "variety": "Bourbon",
        "unit": "kg",
        "updatedBy": "RCA list",
        "updatedAt": "2025-01-10T08:00:00.000Z"
      },
      {
        "id": "7090d0d8-c7fc-4b72-8d02-941e214777a5",
        "categoryId": "c032edb0-2249-4236-a699-e86518592067",
        "name": "Climbing beans (ibishyimbo)",
        "variety": "RWV 1129",
        "unit": "kg",
        "updatedBy": "RCA list",
        "updatedAt": "2025-01-10T08:00:00.000Z"
      }
    ]
  },
  "ProductionDashboard": {
    "planned": 14400,
    "harvested": 3492,
    "loss": 108,
    "sold": 3100,
    "salesValue": 1271000,
    "pendingValidation": {
      "plans": 2,
      "harvests": 4,
      "sales": 2
    },
    "byValueChain": [
      {
        "name": "Ikawa",
        "planned": 14400,
        "harvested": 2289
      }
    ],
    "bySeason": [
      {
        "season": "2027 A",
        "planned": 14400,
        "harvested": 2289
      }
    ],
    "byMember": [
      {
        "member": "Chantal Uwera",
        "planned": 2400,
        "harvested": 466,
        "sold": 475
      },
      {
        "member": "Innocent Hakizimana",
        "planned": 2250,
        "harvested": 0,
        "sold": 450
      }
    ]
  },
  "ActivitySummary": {
    "period": {
      "from": "2026-01-01",
      "to": "2026-12-02",
      "label": "1 Jan – 2 Dec 2026"
    },
    "activities": [
      {
        "key": "audits",
        "label": "Audits",
        "planned": 3,
        "completed": 0,
        "rule": "Audits requested this period (declined excluded); completed when closed after all steps.",
        "rate": 0
      },
      {
        "key": "inspections",
        "label": "Inspections",
        "planned": 3,
        "completed": 0,
        "rule": "Inspections requested this period (declined excluded); completed when closed after all steps.",
        "rate": 0
      }
    ],
    "planned": 20,
    "completed": 7,
    "rate": 35
  },
  "DashboardFigures": {
    "cooperatives": 1,
    "members": 12,
    "activeMembers": 10,
    "male": 5,
    "female": 5,
    "youth": 3,
    "shareCapital": 220000,
    "contributedThisYear": 220000,
    "production": {
      "planned": 14400,
      "harvested": 3492,
      "sold": 3100,
      "salesValue": 1271000
    },
    "finance": {
      "balances": 28070000,
      "income": 10540000,
      "expenses": 12025000,
      "pendingValidation": 3
    },
    "valueChains": [
      {
        "name": "Ikawa",
        "isic": "A012701",
        "planned": 14400,
        "harvested": 2289
      }
    ],
    "attention": [
      {
        "key": "minutes",
        "label": "Minutes to validate",
        "detail": "Meeting minutes waiting for validation",
        "href": "/governance/minutes",
        "count": 2
      },
      {
        "key": "harvests",
        "label": "Harvests to validate",
        "detail": "Harvest batches recorded by members",
        "href": "/production/harvests",
        "count": 3
      }
    ]
  },
  "Report": {
    "family": "members",
    "title": "Member register",
    "module": "Membership",
    "generatedAt": "2026-12-02T13:27:18.703Z",
    "columns": [
      {
        "key": "number",
        "label": "Number"
      },
      {
        "key": "name",
        "label": "Name"
      }
    ],
    "rows": [
      {
        "number": "ABK-0120",
        "name": "Jeanne Uwase",
        "gender": "Female",
        "age": "Adult",
        "joined": "2012-01-15",
        "shares": 5,
        "nida": "Verified",
        "status": "Active",
        "cooperativeId": "abahuzamugambi"
      },
      {
        "number": "ABK-0127",
        "name": "Emmanuel Habimana",
        "gender": "Male",
        "age": "Youth",
        "joined": "2013-02-15",
        "shares": 8,
        "nida": "Verified",
        "status": "Active",
        "cooperativeId": "abahuzamugambi"
      }
    ]
  }
};
