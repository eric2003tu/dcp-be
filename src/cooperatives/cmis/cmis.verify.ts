import type { CmisCooperative } from "./cmis.parser.js";
import { clusterName, findCluster, findValueChains } from "../../reference/value-chains.js";

/**
 * Checks a CMIS record before it is registered in DCS.
 *
 *   fail    – the record cannot be registered until CMIS is corrected
 *   warning – the record can be registered once the reviewer confirms it
 *   pass    – nothing to do
 */
export type CheckStatus = "pass" | "warning" | "fail";
export type Check = {
  id: string;
  group: string;
  label: string;
  status: CheckStatus;
  detail: string;
};

/** Rwanda's provinces (Kinyarwanda names used by CMIS) and their 30 districts. */
const PROVINCES: Record<string, { name: string; aliases: string[]; districts: string[] }> = {
  kigali: {
    name: "Umujyi wa Kigali",
    aliases: ["umujyi wa kigali", "kigali", "kigali city"],
    districts: ["Gasabo", "Kicukiro", "Nyarugenge"],
  },
  north: {
    name: "Amajyaruguru",
    aliases: ["amajyaruguru", "northern", "north", "northern province"],
    districts: ["Burera", "Gakenke", "Gicumbi", "Musanze", "Rulindo"],
  },
  south: {
    name: "Amajyepfo",
    aliases: ["amajyepfo", "southern", "south", "southern province"],
    districts: [
      "Gisagara",
      "Huye",
      "Kamonyi",
      "Muhanga",
      "Nyamagabe",
      "Nyanza",
      "Nyaruguru",
      "Ruhango",
    ],
  },
  east: {
    name: "Iburasirazuba",
    aliases: ["iburasirazuba", "eastern", "east", "eastern province"],
    districts: ["Bugesera", "Gatsibo", "Kayonza", "Kirehe", "Ngoma", "Nyagatare", "Rwamagana"],
  },
  west: {
    name: "Iburengerazuba",
    aliases: ["iburengerazuba", "western", "west", "western province"],
    districts: ["Karongi", "Ngororero", "Nyabihu", "Nyamasheke", "Rubavu", "Rusizi", "Rutsiro"],
  },
};

const REGISTRATION_TYPES = ["financial", "non-financial"];

const rwf = (value: number) => `${value.toLocaleString("en-US")} RWF`;

export function verifyCmisRecord(
  record: CmisCooperative,
  registered: { applicationRefNo: string; tinNo: string | null; name: string }[],
): Check[] {
  const checks: Check[] = [];
  const add = (group: string, id: string, label: string, status: CheckStatus, detail: string) =>
    checks.push({ id, group, label, status, detail });

  // ── Identification ────────────────────────────────────────────────
  const G1 = "Identification";
  add(
    G1,
    "name",
    "Cooperative name",
    record.name ? "pass" : "fail",
    record.name ? "Present." : "CMIS has no name for this cooperative.",
  );
  if (!record.applicationRefNo) {
    add(G1, "ref", "Application Ref. No.", "fail", "CMIS has no application reference.");
  } else {
    const ok = /^RCA\/\d{4}\/\d{4}$/.test(record.applicationRefNo);
    add(
      G1,
      "ref",
      "Application Ref. No.",
      ok ? "pass" : "warning",
      ok
        ? "Format RCA/NNNN/YYYY."
        : `"${record.applicationRefNo}" is not in the format RCA/NNNN/YYYY.`,
    );
  }
  if (!record.tinNo) {
    add(G1, "tin", "TIN", "warning", "CMIS has no TIN for this cooperative.");
  } else {
    const ok = /^\d{9}$/.test(record.tinNo);
    add(
      G1,
      "tin",
      "TIN",
      ok ? "pass" : "fail",
      ok ? "9 digits." : `"${record.tinNo}" is not a TIN: a TIN has 9 digits.`,
    );
  }
  const duplicate = registered.find(
    (item) =>
      item.applicationRefNo === record.applicationRefNo ||
      (record.tinNo !== null && item.tinNo === record.tinNo),
  );
  add(
    G1,
    "duplicate",
    "Not yet in DCS",
    duplicate ? "fail" : "pass",
    duplicate
      ? `${duplicate.name} is already registered in DCS with this reference or TIN.`
      : "No cooperative in DCS has this reference or TIN.",
  );

  // ── Approval ──────────────────────────────────────────────────────
  const G2 = "Approval";
  if (record.unreadable.appliedDate || !record.appliedDate) {
    add(
      G2,
      "applied",
      "Applied date",
      "warning",
      record.unreadable.appliedDate
        ? `"${record.unreadable.appliedDate}" is not a date.`
        : "CMIS has no application date.",
    );
  } else {
    add(G2, "applied", "Applied date", "pass", "Present.");
  }
  if (!record.approvedDate) {
    add(
      G2,
      "approved",
      "Approved by RCA",
      "fail",
      record.unreadable.approvedDate
        ? `"${record.unreadable.approvedDate}" is not a date.`
        : "CMIS has no approval date. Only cooperatives approved by RCA can be registered in DCS.",
    );
  } else if (record.appliedDate && record.approvedDate < record.appliedDate) {
    add(
      G2,
      "approved",
      "Approved by RCA",
      "fail",
      `Approved on ${record.approvedDate}, before the application on ${record.appliedDate}.`,
    );
  } else {
    add(G2, "approved", "Approved by RCA", "pass", `Approved on ${record.approvedDate}.`);
  }

  // ── Location ──────────────────────────────────────────────────────
  const G3 = "Location";
  const levels = (["province", "district", "sector", "cell", "village"] as const).filter(
    (level) => !record[level],
  );
  add(
    G3,
    "address",
    "Full address",
    levels.length ? "fail" : "pass",
    levels.length ? `Missing: ${levels.join(", ")}.` : "Province to village are all present.",
  );
  const province = record.province
    ? Object.values(PROVINCES).find((item) => item.aliases.includes(record.province!.toLowerCase()))
    : undefined;
  if (record.province && !province) {
    add(G3, "province", "Province", "fail", `"${record.province}" is not a province of Rwanda.`);
  } else if (province && record.district) {
    const inProvince = province.districts.some(
      (district) => district.toLowerCase() === record.district!.toLowerCase(),
    );
    const actual = Object.values(PROVINCES).find((item) =>
      item.districts.some((district) => district.toLowerCase() === record.district!.toLowerCase()),
    );
    add(
      G3,
      "district",
      "District is in the province",
      inProvince ? "pass" : "fail",
      inProvince
        ? `${record.district} is in ${province.name}.`
        : actual
          ? `${record.district} is in ${actual.name}, not ${province.name}.`
          : `"${record.district}" is not a district of Rwanda.`,
    );
  }

  // ── Classification ────────────────────────────────────────────────
  const G4 = "Classification";
  if (!record.cluster || !record.valueChain) {
    add(
      G4,
      "value-chain",
      "Cluster and value chain",
      "warning",
      "CMIS has no cluster or value chain. Production plans need one.",
    );
  } else {
    const cluster = findCluster(record.cluster);
    const chains = findValueChains(record.valueChain);
    const chain = chains.find((item) => item.clusterId === cluster?.id) ?? chains[0];
    if (!cluster) {
      add(
        G4,
        "cluster",
        "Cluster",
        "fail",
        `"${record.cluster}" is not one of the 11 RCA clusters.`,
      );
    } else {
      add(G4, "cluster", "Cluster", "pass", `${cluster.name} (cluster ${cluster.id}).`);
    }
    if (!chain) {
      add(
        G4,
        "value-chain",
        "Value chain",
        "warning",
        `"${record.valueChain}" is not in the RCA value chain list (ISIC codes).`,
      );
    } else if (cluster && chain.clusterId !== cluster.id) {
      add(
        G4,
        "value-chain",
        "Value chain is in the cluster",
        "fail",
        `${chain.name} belongs to ${clusterName(chain.clusterId)}, not ${cluster.name}.`,
      );
    } else {
      add(
        G4,
        "value-chain",
        "Value chain",
        "pass",
        `${chain.name}, ISIC ${chain.isic} (value chain ${chain.id}).`,
      );
    }
  }
  const types = [record.registrationType, record.cooperativeType];
  const known = types.every((type) => type && REGISTRATION_TYPES.includes(type.toLowerCase()));
  add(
    G4,
    "type",
    "Registration and cooperative type",
    known ? "pass" : "warning",
    known
      ? `${record.registrationType}.`
      : `Expected Financial or Non-financial, got "${record.registrationType ?? "nothing"}" and "${record.cooperativeType ?? "nothing"}".`,
  );

  // ── Members ───────────────────────────────────────────────────────
  const G5 = "Members";
  const n = (value: number | null) => value ?? 0;
  const counts = [
    "male",
    "female",
    "totalMembers",
    "workingWithDisability",
    "diaspora",
    "adults",
    "youth",
  ] as const;
  const missing = counts.filter((field) => record[field] === null);
  if (missing.length) {
    add(G5, "counts", "Member counts", "fail", `Missing or unreadable: ${missing.join(", ")}.`);
  }
  const total = n(record.totalMembers);
  add(
    G5,
    "total",
    "At least one member",
    total > 0 ? "pass" : "fail",
    total > 0 ? `${total} members.` : "CMIS shows no members.",
  );
  const bySex = n(record.male) + n(record.female);
  add(
    G5,
    "sex",
    "Male + female = total",
    bySex === total ? "pass" : "fail",
    `${n(record.male)} + ${n(record.female)} = ${bySex}${bySex === total ? "." : `, but the total is ${total}.`}`,
  );
  const byAge = n(record.adults) + n(record.youth);
  add(
    G5,
    "age",
    "Adults + youth = total",
    byAge === total ? "pass" : "fail",
    `${n(record.adults)} + ${n(record.youth)} = ${byAge}${byAge === total ? "." : `, but the total is ${total}.`}`,
  );
  const over = (["workingWithDisability", "diaspora"] as const).filter(
    (field) => n(record[field]) > total,
  );
  add(
    G5,
    "subgroups",
    "Disability and diaspora within total",
    over.length ? "fail" : "pass",
    over.length ? `More ${over.join(" and ")} than members.` : "Both within the total.",
  );

  // ── Share capital ─────────────────────────────────────────────────
  const G6 = "Share capital";
  if (
    record.shareValue === null ||
    record.numberOfShares === null ||
    record.totalShareCapital === null
  ) {
    add(G6, "capital", "Share capital", "warning", "Share value, shares or total is missing.");
  } else {
    const expected = record.shareValue * record.numberOfShares;
    add(
      G6,
      "capital",
      "Share value × shares = total capital",
      expected === record.totalShareCapital ? "pass" : "warning",
      expected === record.totalShareCapital
        ? `${rwf(expected)}.`
        : `${rwf(record.shareValue)} × ${record.numberOfShares} = ${rwf(expected)}, but CMIS shows ${rwf(record.totalShareCapital)}.`,
    );
  }

  return checks;
}

export function summarize(checks: Check[]) {
  return {
    failures: checks.filter((check) => check.status === "fail").length,
    warnings: checks.filter((check) => check.status === "warning").length,
  };
}
