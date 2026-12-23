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

export interface FilterResult {
  kept: RawJob[];
  droppedExclude: number;
  droppedLocation: number;
  droppedSkills: number;
}

export function hardFilterJobs(jobs: RawJob[], config: Config): FilterResult {
  const { exclude_keywords, locations, must_have_any } = config.preferences;
  const kept: RawJob[] = [];

  let droppedExclude = 0;
  let droppedLocation = 0;
  let droppedSkills = 0;

  for (const job of jobs) {
    const roleLower = job.role.toLowerCase();
    const fullText = `${job.role}\n${job.description}`;

    // 1. Exclude keywords: check title-level words against role, and phrase/year/unpaid checks against full text
    const isExcluded = exclude_keywords.some((kw) => {
      const kwLower = kw.trim().toLowerCase();
      const checkFullText =
        kwLower.includes(" ") ||
        kwLower.includes("+") ||
        kwLower === "unpaid";
      return checkFullText
        ? containsKeyword(fullText, kw)
        : containsKeyword(roleLower, kw);
    });

    if (isExcluded) {
      droppedExclude += 1;
      continue;
    }

    // 2. Location check (must match at least one configured location keyword)
    const locationText = `${job.location} ${job.role}`.toLowerCase();
    const matchesLocation = locations.some((loc) =>
      locationText.includes(loc.toLowerCase())
    );
    if (!matchesLocation) {
      droppedLocation += 1;
      continue;
    }

    // 3. Zero-cost pre-screen: must mention at least one must_have_any skill
    if (must_have_any.length > 0) {
      const matchesSkill = must_have_any.some((skill) =>
        containsKeyword(fullText, skill)
      );
      if (!matchesSkill) {
        droppedSkills += 1;
        continue;
      }
    }

    kept.push(job);
  }

  return { kept, droppedExclude, droppedLocation, droppedSkills };
}
