import type { Config, JobSource, RawJob } from "../types.js";

const FETCH_TIMEOUT_MS = 15_000;

interface GoogleCseItem {
  title?: string;
  link?: string;
  snippet?: string;
  displayLink?: string;
}

interface GoogleCseResponse {
  items?: GoogleCseItem[];
  error?: {
    code?: number;
    message?: string;
  };
}

function parseTitleAndCompany(
  title: string,
  link: string
): { role: string; company: string } {
  // Strip trailing site suffixes like " | LinkedIn" or " - Lever"
  const cleaned = title
    .replace(/\s*[|\-–—]\s*(LinkedIn|Greenhouse|Lever|Ashby|Wellfound).*$/i, "")
    .trim();

  // LinkedIn pattern: "Company hiring Role in Location"
  const hiringMatch = cleaned.match(/^(.+?)\s+hiring\s+(.+?)(?:\s+in\s+.+)?$/i);
  if (hiringMatch) {
    return {
      company: hiringMatch[1].trim(),
      role: hiringMatch[2].trim(),
    };
  }

  // ATS pattern: "Role at Company" or "Role @ Company"
  const atMatch = cleaned.match(/^(.+?)\s+(?:at|@)\s+(.+)$/i);
  if (atMatch) {
    return {
      role: atMatch[1].trim(),
      company: atMatch[2].trim(),
    };
  }

  // "Role - Company"
  const dashParts = cleaned.split(/\s+[|\-–—]\s+/);
  if (dashParts.length >= 2) {
    return {
      role: dashParts[0].trim(),
      company: dashParts[1].trim(),
    };
  }

  // Fallback company extraction from ATS URL slug
  try {
    const parsed = new URL(link);
    const segments = parsed.pathname.split("/").filter(Boolean);
    if (
      (parsed.hostname.includes("greenhouse.io") ||
        parsed.hostname.includes("lever.co") ||
        parsed.hostname.includes("ashbyhq.com")) &&
      segments.length > 0
    ) {
      return { role: cleaned, company: segments[0] };
    }
  } catch {
    // ignore invalid URL
  }

  return { role: cleaned, company: "Unknown" };
}

function inferLocation(text: string, configuredLocations: string[]): string {
  const lower = text.toLowerCase();
  const matched = configuredLocations.find((loc) =>
    lower.includes(loc.toLowerCase())
  );
  if (matched) return matched;
  if (lower.includes("remote")) return "Remote";
  return "India / Remote";
}

async function runCseQuery(
  query: string,
  source: JobSource,
  apiKey: string,
  cx: string,
  configuredLocations: string[]
): Promise<RawJob[]> {
  const params = new URLSearchParams({
    key: apiKey,
    cx,
    q: query,
    dateRestrict: "d2",
    num: "10",
  });

  const url = `https://www.googleapis.com/customsearch/v1?${params.toString()}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  const data = (await res.json()) as GoogleCseResponse;

  if (!res.ok || data.error) {
    throw new Error(
      data.error?.message ?? `Google CSE HTTP ${res.status}`
    );
  }

  return (data.items ?? [])
    .filter((item) => item.link && item.title)
    .map((item) => {
      const link = item.link!.trim();
      const title = item.title!.trim();
      const snippet = (item.snippet ?? "").trim();
      const { role, company } = parseTitleAndCompany(title, link);
      return {
        company,
        role,
        description: snippet,
        jobLink: link,
        location: inferLocation(`${title} ${snippet}`, configuredLocations),
        source,
      };
    });
}

export async function fetchSearchJobs(config: Config): Promise<RawJob[]> {
  const apiKey = process.env.GOOGLE_CSE_API_KEY?.trim();
  const cx = process.env.GOOGLE_CSE_CX?.trim();

  if (!apiKey || !cx) {
    console.warn(
      "[Search] GOOGLE_CSE_API_KEY or GOOGLE_CSE_CX not set — skipping Google Custom Search job queries."
    );
    return [];
  }

  const roleClause = config.preferences.roles
    .map((r) => `"${r}"`)
    .join(" OR ");
  const locationClause = config.preferences.locations
    .map((l) => `"${l}"`)
    .join(" OR ");

  const queries: Array<{ label: string; source: JobSource; q: string }> = [
    {
      label: "LinkedIn",
      source: "google_cse_linkedin",
      q: `site:linkedin.com/jobs/view (${roleClause}) (${locationClause})`,
    },
    {
      label: "Public ATS",
      source: "google_cse_ats",
      q: `(site:boards.greenhouse.io OR site:jobs.lever.co OR site:jobs.ashbyhq.com OR site:wellfound.com/jobs) (${roleClause}) (${locationClause})`,
    },
  ];

  const allJobs: RawJob[] = [];

  for (const entry of queries) {
    try {
      const jobs = await runCseQuery(
        entry.q,
        entry.source,
        apiKey,
        cx,
        config.preferences.locations
      );
      console.log(`[Search] ${entry.label}: fetched ${jobs.length} results`);
      allJobs.push(...jobs);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (
        msg.includes(
          "This project does not have the access to Custom Search JSON API"
        )
      ) {
        console.log(
          "[Search] Google Custom Search JSON API is unavailable for this project — skipping remaining CSE job queries."
        );
        return allJobs;
      }
      console.warn(`[Search] ${entry.label}: failed (${msg})`);
    }
  }

  return allJobs;
}
