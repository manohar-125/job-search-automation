import "dotenv/config";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { scoreAndDraftJobs } from "./ai.js";
import { deduplicateJobs, hardFilterJobs } from "./filters.js";
import { lookupRecruiter } from "./recruiter.js";
import { fetchAtsJobs } from "./sources/ats.js";
import { fetchSearchJobs } from "./sources/search.js";
import type { Config, JobPayload, ScoredJob } from "./types.js";
import { getExistingLinks, pushJobsAndDrafts } from "./webhook.js";

function formatDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function addDays(date: Date, days: number): Date {
  const result = new Date(date.getTime());
  result.setUTCDate(result.getUTCDate() + days);
  return result;
}

async function loadConfig(): Promise<Config> {
  const configPath = path.resolve(process.cwd(), "config.json");
  const raw = await readFile(configPath, "utf8");
  return JSON.parse(raw) as Config;
}

function toJobPayload(
  job: ScoredJob,
  recruiter: {
    recruiterName: string;
    recruiterProfile: string;
    recruiterEmail: string;
  },
  dateFound: string,
  followUpDate: string
): JobPayload {
  const skillsMatch =
    job.matchedSkills.length > 0
      ? job.matchedSkills.join(", ")
      : "None detected";

  const notesParts = [
    `Score: ${job.score}/100`,
    `Source: ${job.source}`,
    `Salary: ${job.salaryDetected}`,
    job.visaSponsorship ? "Visa sponsorship / relocation mentioned" : "",
    job.missingSkills.length > 0
      ? `Missing: ${job.missingSkills.join(", ")}`
      : "",
    `Reason: ${job.reason}`,
  ].filter(Boolean);

  return {
    dateFound,
    company: job.company,
    role: job.role,
    description: job.description.slice(0, 1_500),
    jobLink: job.jobLink,
    location: job.location,
    experienceRequired: job.experienceRequired,
    skillsMatch,
    recruiterName: recruiter.recruiterName,
    recruiterProfile: recruiter.recruiterProfile,
    recruiterEmail: recruiter.recruiterEmail,
    followUpDate,
    notes: notesParts.join(" | "),
    draftSubject: job.draftSubject,
    draftBody: job.draftBody,
  };
}

async function main(): Promise<void> {
  const isDryRun = process.argv.includes("--dry-run");
  const startedAt = new Date();
  const dateFound = formatDate(startedAt);

  console.log(
    `=== Job Search Automation (${isDryRun ? "DRY RUN" : "LIVE"}) — ${startedAt.toISOString()} ===`
  );

  const config = await loadConfig();
  const followUpDate = formatDate(
    addDays(startedAt, config.outreach.follow_up_after_days)
  );

  // 1. Fetch existing links from Google Sheet webhook
  let existingLinks: string[] = [];
  const hasWebhookEnv =
    Boolean(process.env.WEBHOOK_URL?.trim()) &&
    Boolean(process.env.WEBHOOK_SECRET?.trim());

  if (hasWebhookEnv) {
    try {
      existingLinks = await getExistingLinks();
      console.log(
        `[Webhook] Loaded ${existingLinks.length} existing job links from Sheet.`
      );
    } catch (err) {
      if (isDryRun) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(
          `[Webhook] Could not fetch existing links in dry-run (${msg}); continuing with empty set.`
        );
      } else {
        throw err;
      }
    }
  } else if (isDryRun) {
    console.warn(
      "[Webhook] WEBHOOK_URL or WEBHOOK_SECRET not set — dry-run will proceed with 0 existing links."
    );
  } else {
    throw new Error(
      "WEBHOOK_URL and WEBHOOK_SECRET are required for live runs (use --dry-run to test locally without them)."
    );
  }

  // 2. Fetch raw jobs from all free sources
  const [atsJobs, searchJobs] = await Promise.all([
    fetchAtsJobs(config),
    fetchSearchJobs(config),
  ]);
  const rawJobs = [...atsJobs, ...searchJobs];
  console.log(
    `[Fetch] Total raw jobs: ${rawJobs.length} (ATS: ${atsJobs.length}, Search: ${searchJobs.length})`
  );

  // 3. Normalize, deduplicate, and apply hard zero-cost filters
  const deduped = deduplicateJobs(rawJobs, existingLinks);
  console.log(
    `[Dedup] Unique: ${deduped.unique.length} (skipped existing: ${deduped.skippedExisting}, intra-run duplicates: ${deduped.skippedIntraRun})`
  );

  const filtered = hardFilterJobs(deduped.unique, config);
  console.log(
    `[Filter] Kept: ${filtered.kept.length} (dropped exclude: ${filtered.droppedExclude}, location: ${filtered.droppedLocation}, skills: ${filtered.droppedSkills})`
  );

  for (const [bucket, items] of Object.entries(filtered.samples)) {
    if (items.length === 0) continue;
    console.log(`[Filter] Sample dropped (${bucket}):`);
    for (const s of items) {
      console.log(`  - ${s.company} | ${s.role} (${s.location}) — ${s.reason}`);
    }
  }

  if (filtered.kept.length === 0) {
    console.log("[Summary] No new matching jobs found today. Done.");
    return;
  }

  // 4. AI score & draft outreach emails
  const qualified = await scoreAndDraftJobs(filtered.kept, config);
  console.log(
    `[AI] Qualified jobs ready for tracker: ${qualified.length}`
  );

  if (qualified.length === 0) {
    console.log(
      "[Summary] No jobs met min_match_score after scoring. Done."
    );
    return;
  }

  // 5. Recruiter lookup (explicit email from JD + optional LinkedIn CSE)
  const payloads: JobPayload[] = [];
  for (const job of qualified) {
    const recruiter = await lookupRecruiter(job.company, job.description);
    payloads.push(toJobPayload(job, recruiter, dateFound, followUpDate));
  }

  // 6. Push to Google Sheet + Gmail Drafts (or print in dry-run)
  if (isDryRun) {
    console.log("\n[DRY RUN] Would push the following jobs:\n");
    for (const item of payloads) {
      console.log(
        `- ${item.company} | ${item.role} | ${item.location}\n  Link: ${item.jobLink}\n  Skills: ${item.skillsMatch}\n  Recruiter: ${item.recruiterName} (${item.recruiterProfile}) | Email: ${item.recruiterEmail}\n  Subject: ${item.draftSubject}\n  Notes: ${item.notes}\n`
      );
    }
    console.log(
      `[Summary] DRY RUN complete. ${payloads.length} job(s) prepared, 0 pushed.`
    );
    return;
  }

  const pushResult = await pushJobsAndDrafts(payloads);
  console.log(
    `[Webhook] Pushed ${payloads.length} job(s) -> added: ${
      pushResult.added ?? "ok"
    }, draftsCreated: ${pushResult.draftsCreated ?? "ok"}`
  );
  console.log("[Summary] Pipeline run complete.");
}

main().catch((err) => {
  console.error("[Fatal]", err instanceof Error ? err.message : err);
  process.exit(1);
});
