import type { Config, RawJob } from "./types.js";

const TRACKING_PARAMS = new Set([
  "ref",
  "source",
  "src",
  "trk",
  "trkinfo",
  "fbclid",
  "gclid",
  "mc_cid",
  "mc_eid",
  "gh_src",
  "lever-source",
]);

/**
 * Normalizes a job URL deterministically for deduplication:
 * - lowercases protocol & host
 * - strips utm_* and common tracking query parameters
 * - strips hash fragment
 * - sorts remaining query parameters
 * - removes trailing slashes from pathname
 */
export function normalizeUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";

  try {
    const parsed = new URL(trimmed);
    parsed.hash = "";

    const keysToDelete: string[] = [];
    parsed.searchParams.forEach((_, key) => {
      const lowerKey = key.toLowerCase();
      if (lowerKey.startsWith("utm_") || TRACKING_PARAMS.has(lowerKey)) {
        keysToDelete.push(key);
      }
    });
    for (const key of keysToDelete) {
      parsed.searchParams.delete(key);
    }

    parsed.searchParams.sort();
    parsed.pathname = parsed.pathname.replace(/\/+$/, "") || "/";

    const normalized = parsed.toString();
    return normalized.endsWith("/") && parsed.pathname === "/" && !parsed.search
      ? normalized.slice(0, -1)
      : normalized;
  } catch {
    return trimmed.replace(/\/+$/, "").toLowerCase();
  }
}

export interface DedupResult {
  unique: RawJob[];
  skippedExisting: number;
  skippedIntraRun: number;
}

export function deduplicateJobs(
  jobs: RawJob[],
  existingLinks: string[]
): DedupResult {
  const existingSet = new Set(
    existingLinks.map(normalizeUrl).filter(Boolean)
  );
  const seenInRun = new Set<string>();
  const unique: RawJob[] = [];

  let skippedExisting = 0;
  let skippedIntraRun = 0;

  for (const job of jobs) {
    const key = normalizeUrl(job.jobLink);
    if (!key) continue;

    if (existingSet.has(key)) {
      skippedExisting += 1;
      continue;
    }
    if (seenInRun.has(key)) {
      skippedIntraRun += 1;
      continue;
    }

    seenInRun.add(key);
    unique.push({ ...job, jobLink: key });
  }

  return { unique, skippedExisting, skippedIntraRun };
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function containsKeyword(text: string, keyword: string): boolean {
  const trimmed = keyword.trim();
  if (!trimmed) return false;
  const escaped = escapeRegex(trimmed);
  // Use word boundaries when the keyword starts/ends with word characters
  const prefix = /^\w/.test(trimmed) ? "\\b" : "";
  const suffix = /\w$/.test(trimmed) ? "\\b" : "";
  return new RegExp(`${prefix}${escaped}${suffix}`, "i").test(text);
}

const REMOTE_DESCRIPTION_PHRASES = [
  "remote",
  "work from anywhere",
  "distributed team",
];

const MAX_DROPPED_SAMPLES = 5;

export interface DroppedSample {
  company: string;
  role: string;
  location: string;
  reason: string;
}

export interface FilterResult {
  kept: RawJob[];
  droppedExclude: number;
  droppedLocation: number;
  droppedSkills: number;
  samples: {
    exclude: DroppedSample[];
    location: DroppedSample[];
    skills: DroppedSample[];
  };
}

export function hardFilterJobs(jobs: RawJob[], config: Config): FilterResult {
  const {
    exclude_keywords,
    locations,
    must_have_any,
    relocation_sponsorship,
  } = config.preferences;
  const kept: RawJob[] = [];

  let droppedExclude = 0;
  let droppedLocation = 0;
  let droppedSkills = 0;

  const samples = {
    exclude: [] as DroppedSample[],
    location: [] as DroppedSample[],
    skills: [] as DroppedSample[],
  };

  const sponsorKeywords =
    relocation_sponsorship?.accept_onsite_with_sponsorship
      ? relocation_sponsorship.keywords
      : [];

  for (const job of jobs) {
    const roleLower = job.role.toLowerCase();
    const descriptionLower = job.description.toLowerCase();
    const fullText = `${job.role}\n${job.description}`;

    // 1. Exclude keywords: check title-level words against role, and phrase/year/unpaid checks against full text
    const matchedExclude = exclude_keywords.find((kw) => {
      const kwLower = kw.trim().toLowerCase();
      const checkFullText =
        kwLower.includes(" ") ||
        kwLower.includes("+") ||
        kwLower === "unpaid";
      return checkFullText
        ? containsKeyword(fullText, kw)
        : containsKeyword(roleLower, kw);
    });

    if (matchedExclude) {
      droppedExclude += 1;
      if (samples.exclude.length < MAX_DROPPED_SAMPLES) {
        samples.exclude.push({
          company: job.company,
          role: job.role,
          location: job.location,
          reason: `matched "${matchedExclude}"`,
        });
      }
      continue;
    }

    // 2. Location / remote / sponsorship check
    const locationText = `${job.location} ${job.role}`.toLowerCase();
    const matchesLocation = locations.some((loc) =>
      locationText.includes(loc.toLowerCase())
    );
    const mentionsRemoteInDesc = REMOTE_DESCRIPTION_PHRASES.some((phrase) =>
      descriptionLower.includes(phrase)
    );
    const mentionsSponsorship = sponsorKeywords.some((kw) =>
      descriptionLower.includes(kw.toLowerCase())
    );

    if (!matchesLocation && !mentionsRemoteInDesc && !mentionsSponsorship) {
      droppedLocation += 1;
      if (samples.location.length < MAX_DROPPED_SAMPLES) {
        samples.location.push({
          company: job.company,
          role: job.role,
          location: job.location,
          reason: "no location/remote/sponsorship match",
        });
      }
      continue;
    }

    // 3. Zero-cost pre-screen: must mention at least one must_have_any skill
    if (must_have_any.length > 0) {
      const matchesSkill = must_have_any.some((skill) =>
        containsKeyword(fullText, skill)
      );
      if (!matchesSkill) {
        droppedSkills += 1;
        if (samples.skills.length < MAX_DROPPED_SAMPLES) {
          samples.skills.push({
            company: job.company,
            role: job.role,
            location: job.location,
            reason: "no must_have_any skill match",
          });
        }
        continue;
      }
    }

    kept.push(job);
  }

  return { kept, droppedExclude, droppedLocation, droppedSkills, samples };
}
