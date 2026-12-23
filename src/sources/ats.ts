import type { Config, RawJob } from "../types.js";

const FETCH_TIMEOUT_MS = 15_000;
const MAX_DESCRIPTION_LENGTH = 4_000;

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) =>
      String.fromCharCode(Number.parseInt(code, 10))
    )
    .replace(/&nbsp;/g, " ");
}

export function stripHtml(input: string | undefined | null): string {
  if (!input) return "";
  const decoded = decodeHtmlEntities(input);
  return decoded
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<\/(p|div|li|br|h[1-6]|tr)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, MAX_DESCRIPTION_LENGTH);
}

async function fetchWithTimeout(url: string): Promise<Response> {
  return fetch(url, {
    headers: {
      "User-Agent": "job-search-automation/1.0 (+https://github.com/manohar-125/job-search-automation)",
      Accept: "application/json, application/rss+xml, application/xml, text/xml, */*",
    },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
}

function extractXmlTag(block: string, tagName: string): string {
  const regex = new RegExp(`<${tagName}[^>]*>([\\s\\S]*?)<\\/${tagName}>`, "i");
  const match = block.match(regex);
  return match ? decodeHtmlEntities(match[1]).trim() : "";
}

async function fetchRemotive(): Promise<RawJob[]> {
  const url = "https://remotive.com/api/remote-jobs?category=software-dev";
  const res = await fetchWithTimeout(url);
  if (!res.ok) {
    throw new Error(`Remotive HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    jobs?: Array<{
      title?: string;
      company_name?: string;
      candidate_required_location?: string;
      url?: string;
      description?: string;
      publication_date?: string;
    }>;
  };

  return (data.jobs ?? [])
    .filter((j) => j.url && j.title)
    .map((j) => ({
      company: (j.company_name ?? "Unknown").trim(),
      role: (j.title ?? "").trim(),
      description: stripHtml(j.description),
      jobLink: (j.url ?? "").trim(),
      location: (j.candidate_required_location ?? "Remote").trim() || "Remote",
      source: "remotive" as const,
      postedAt: j.publication_date,
    }));
}

async function fetchArbeitnow(): Promise<RawJob[]> {
  const url = "https://www.arbeitnow.com/api/job-board-api";
  const res = await fetchWithTimeout(url);
  if (!res.ok) {
    throw new Error(`Arbeitnow HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    data?: Array<{
      title?: string;
      company_name?: string;
      location?: string;
      remote?: boolean;
      url?: string;
      description?: string;
      created_at?: number;
    }>;
  };

  return (data.data ?? [])
    .filter((j) => j.url && j.title)
    .map((j) => {
      const baseLocation = (j.location ?? "").trim();
      const location = j.remote
        ? baseLocation
          ? `${baseLocation} (Remote)`
          : "Remote"
        : baseLocation || "Unspecified";
      return {
        company: (j.company_name ?? "Unknown").trim(),
        role: (j.title ?? "").trim(),
        description: stripHtml(j.description),
        jobLink: (j.url ?? "").trim(),
        location,
        source: "arbeitnow" as const,
        postedAt: j.created_at
          ? new Date(j.created_at * 1000).toISOString()
          : undefined,
      };
    });
}

async function fetchWeWorkRemotely(): Promise<RawJob[]> {
  const url = "https://weworkremotely.com/categories/remote-programming-jobs.rss";
  const res = await fetchWithTimeout(url);
  if (!res.ok) {
    throw new Error(`We Work Remotely HTTP ${res.status}`);
  }
  const xml = await res.text();
  const items = xml.match(/<item>[\s\S]*?<\/item>/gi) ?? [];

  return items
    .map((item): RawJob | null => {
      const rawTitle = extractXmlTag(item, "title");
      const link = extractXmlTag(item, "link");
      const description = stripHtml(extractXmlTag(item, "description"));
      const region = extractXmlTag(item, "region") || "Remote";
      const pubDate = extractXmlTag(item, "pubDate");

      if (!link || !rawTitle) return null;

      // WWR titles are usually "Company: Role Title"
      const separatorIdx = rawTitle.indexOf(":");
      const company =
        separatorIdx > 0 ? rawTitle.slice(0, separatorIdx).trim() : "Unknown";
      const role =
        separatorIdx > 0 ? rawTitle.slice(separatorIdx + 1).trim() : rawTitle;

      return {
        company,
        role,
        description,
        jobLink: link,
        location: region,
        source: "weworkremotely",
        postedAt: pubDate || undefined,
      };
    })
    .filter((j): j is RawJob => j !== null);
}

async function fetchGreenhouseBoard(slug: string): Promise<RawJob[]> {
  const url = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs?content=true`;
  const res = await fetchWithTimeout(url);
  if (!res.ok) {
    throw new Error(`Greenhouse (${slug}) HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    jobs?: Array<{
      title?: string;
      absolute_url?: string;
      location?: { name?: string };
      content?: string;
      updated_at?: string;
    }>;
  };

  return (data.jobs ?? [])
    .filter((j) => j.absolute_url && j.title)
    .map((j) => ({
      company: slug,
      role: (j.title ?? "").trim(),
      description: stripHtml(j.content),
      jobLink: (j.absolute_url ?? "").trim(),
      location: (j.location?.name ?? "Unspecified").trim(),
      source: "greenhouse" as const,
      postedAt: j.updated_at,
    }));
}

async function fetchLeverBoard(slug: string): Promise<RawJob[]> {
  const url = `https://api.lever.co/v0/postings/${encodeURIComponent(slug)}?mode=json`;
  const res = await fetchWithTimeout(url);
  if (!res.ok) {
    throw new Error(`Lever (${slug}) HTTP ${res.status}`);
  }
  const jobs = (await res.json()) as Array<{
    text?: string;
    hostedUrl?: string;
    descriptionPlain?: string;
    description?: string;
    categories?: { location?: string };
    createdAt?: number;
  }>;

  if (!Array.isArray(jobs)) return [];

  return jobs
    .filter((j) => j.hostedUrl && j.text)
    .map((j) => ({
      company: slug,
      role: (j.text ?? "").trim(),
      description: (j.descriptionPlain ?? stripHtml(j.description))
        .trim()
        .slice(0, MAX_DESCRIPTION_LENGTH),
      jobLink: (j.hostedUrl ?? "").trim(),
      location: (j.categories?.location ?? "Unspecified").trim(),
      source: "lever" as const,
      postedAt: j.createdAt ? new Date(j.createdAt).toISOString() : undefined,
    }));
}

async function fetchAshbyBoard(slug: string): Promise<RawJob[]> {
  const url = `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}`;
  const res = await fetchWithTimeout(url);
  if (!res.ok) {
    throw new Error(`Ashby (${slug}) HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    jobs?: Array<{
      title?: string;
      jobUrl?: string;
      location?: string;
      isRemote?: boolean;
      descriptionPlain?: string;
      descriptionHtml?: string;
      publishedAt?: string;
    }>;
  };

  return (data.jobs ?? [])
    .filter((j) => j.jobUrl && j.title)
    .map((j) => ({
      company: slug,
      role: (j.title ?? "").trim(),
      description: (j.descriptionPlain ?? stripHtml(j.descriptionHtml))
        .trim()
        .slice(0, MAX_DESCRIPTION_LENGTH),
      jobLink: (j.jobUrl ?? "").trim(),
      location: j.isRemote
        ? j.location
          ? `${j.location} (Remote)`
          : "Remote"
        : (j.location ?? "Unspecified").trim(),
      source: "ashby" as const,
      postedAt: j.publishedAt,
    }));
}

export async function fetchAtsJobs(config: Config): Promise<RawJob[]> {
  const tasks: Array<{ name: string; run: () => Promise<RawJob[]> }> = [
    { name: "Remotive", run: fetchRemotive },
    { name: "Arbeitnow", run: fetchArbeitnow },
    { name: "WeWorkRemotely", run: fetchWeWorkRemotely },
    ...config.ats_boards.greenhouse.map((slug) => ({
      name: `Greenhouse:${slug}`,
      run: () => fetchGreenhouseBoard(slug),
    })),
    ...config.ats_boards.lever.map((slug) => ({
      name: `Lever:${slug}`,
      run: () => fetchLeverBoard(slug),
    })),
    ...config.ats_boards.ashby.map((slug) => ({
      name: `Ashby:${slug}`,
      run: () => fetchAshbyBoard(slug),
    })),
  ];

  const results = await Promise.allSettled(tasks.map((t) => t.run()));
  const allJobs: RawJob[] = [];

  results.forEach((result, idx) => {
    const label = tasks[idx].name;
    if (result.status === "fulfilled") {
      console.log(`[ATS] ${label}: fetched ${result.value.length} jobs`);
      allJobs.push(...result.value);
    } else {
      const msg =
        result.reason instanceof Error
          ? result.reason.message
          : String(result.reason);
      console.warn(`[ATS] ${label}: failed (${msg})`);
    }
  });

  return allJobs;
}
