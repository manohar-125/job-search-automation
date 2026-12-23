import type { RecruiterInfo } from "./types.js";

const FETCH_TIMEOUT_MS = 12_000;

const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const IGNORED_EMAIL_PREFIXES = [
  "noreply",
  "no-reply",
  "donotreply",
  "do-not-reply",
  "notifications",
  "privacy",
  "legal",
  "support",
  "abuse",
];

/**
 * Extracts an email ONLY if it explicitly appears in the job text.
 * Never guesses or synthesizes email addresses.
 */
export function extractExplicitEmail(text: string): string {
  const matches = text.match(EMAIL_REGEX);
  if (!matches) return "Not found";

  for (const raw of matches) {
    const email = raw.toLowerCase();
    const localPart = email.split("@")[0] ?? "";
    const domain = email.split("@")[1] ?? "";

    if (
      IGNORED_EMAIL_PREFIXES.some((prefix) => localPart.startsWith(prefix)) ||
      domain === "example.com" ||
      domain.endsWith(".png") ||
      domain.endsWith(".jpg") ||
      domain.endsWith(".svg")
    ) {
      continue;
    }

    return raw;
  }

  return "Not found";
}

function parseLinkedInName(title: string): string {
  const cleaned = title
    .replace(/\s*[|\-–—]\s*LinkedIn.*$/i, "")
    .trim();
  const namePart = cleaned.split(/\s+-\s+/)[0]?.trim();
  return namePart || "Not found";
}

const recruiterCache = new Map<string, { name: string; profile: string }>();

export async function lookupRecruiter(
  company: string,
  jobDescription: string
): Promise<RecruiterInfo> {
  const explicitEmail = extractExplicitEmail(jobDescription);
  const apiKey = process.env.GOOGLE_CSE_API_KEY?.trim();
  const cx = process.env.GOOGLE_CSE_CX?.trim();

  if (
    !apiKey ||
    !cx ||
    !company ||
    company.toLowerCase() === "unknown"
  ) {
    return {
      recruiterName: "Not found",
      recruiterProfile: "Not found",
      recruiterEmail: explicitEmail,
    };
  }

  const cacheKey = company.trim().toLowerCase();
  const cached = recruiterCache.get(cacheKey);
  if (cached) {
    return {
      recruiterName: cached.name,
      recruiterProfile: cached.profile,
      recruiterEmail: explicitEmail,
    };
  }

  try {
    const query = `site:linkedin.com/in "${company}" ("Recruiter" OR "Talent Acquisition" OR "Engineering Manager")`;
    const params = new URLSearchParams({
      key: apiKey,
      cx,
      q: query,
      num: "3",
    });

    const url = `https://www.googleapis.com/customsearch/v1?${params.toString()}`;
    const res = await fetch(url, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });

    const data = (await res.json()) as {
      items?: Array<{ title?: string; link?: string }>;
      error?: { message?: string };
    };

    if (!res.ok || data.error) {
      throw new Error(data.error?.message ?? `CSE HTTP ${res.status}`);
    }

    const firstProfile = (data.items ?? []).find(
      (item) =>
        item.link && item.link.toLowerCase().includes("linkedin.com/in/")
    );

    if (firstProfile?.link) {
      const result = {
        name: parseLinkedInName(firstProfile.title ?? ""),
        profile: firstProfile.link.trim(),
      };
      recruiterCache.set(cacheKey, result);
      return {
        recruiterName: result.name,
        recruiterProfile: result.profile,
        recruiterEmail: explicitEmail,
      };
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[Recruiter] Lookup failed for "${company}": ${msg}`);
  }

  const miss = { name: "Not found", profile: "Not found" };
  recruiterCache.set(cacheKey, miss);
  return {
    recruiterName: miss.name,
    recruiterProfile: miss.profile,
    recruiterEmail: explicitEmail,
  };
}
