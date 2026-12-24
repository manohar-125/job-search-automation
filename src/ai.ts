import type { Config, RawJob, ScoredJob } from "./types.js";

const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
const FALLBACK_GEMINI_MODEL = "gemini-2.0-flash";
const RETRY_DELAYS_MS = [2_000, 5_000, 10_000];
const FETCH_TIMEOUT_MS = 25_000;

interface ScoreResponseJson {
  score: number;
  experienceRequired: string;
  matchedSkills: string[];
  missingSkills: string[];
  salaryDetected: string;
  visaSponsorship: boolean;
  reason: string;
}

interface DraftResponseJson {
  draftSubject: string;
  draftBody: string;
}

function getGeminiConfig(): { apiKey: string; model: string } | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  const model = process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
  return { apiKey, model };
}

function extractJsonObject<T>(rawText: string): T {
  const cleaned = rawText
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  return JSON.parse(cleaned) as T;
}

async function callGeminiJson<T>(
  prompt: string,
  apiKey: string,
  model: string,
  attempt = 1,
  allowFallback = true
): Promise<T> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        responseMimeType: "application/json",
        temperature: 0.25,
      },
    }),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });

  if (res.status === 429 || res.status === 503) {
    if (attempt <= RETRY_DELAYS_MS.length) {
      const delayMs = RETRY_DELAYS_MS[attempt - 1];
      console.warn(
        `[AI] Model "${model}" returned HTTP ${res.status} (attempt ${attempt}/${RETRY_DELAYS_MS.length}), retrying in ${delayMs / 1_000}s...`
      );
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      return callGeminiJson<T>(prompt, apiKey, model, attempt + 1, allowFallback);
    }

    if (
      res.status === 503 &&
      allowFallback &&
      model !== FALLBACK_GEMINI_MODEL
    ) {
      console.warn(
        `[AI] Model "${model}" still returning HTTP 503 after ${RETRY_DELAYS_MS.length} retries — falling back to "${FALLBACK_GEMINI_MODEL}".`
      );
      return callGeminiJson<T>(
        prompt,
        apiKey,
        FALLBACK_GEMINI_MODEL,
        1,
        false
      );
    }
  }

  if (!res.ok) {
    const errBody = await res.text();
    throw new Error(`Gemini HTTP ${res.status}: ${errBody.slice(0, 300)}`);
  }

  const data = (await res.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
    }>;
  };

  const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) {
    throw new Error("Gemini returned an empty response.");
  }

  return extractJsonObject<T>(text);
}

function buildMockScoredJob(job: RawJob, config: Config): ScoredJob {
  const fullText = `${job.role}\n${job.description}`.toLowerCase();
  const allTargetSkills = [
    ...config.preferences.must_have_any,
    ...config.preferences.nice_to_have,
  ];
  const matchedSkills = allTargetSkills.filter((s) =>
    fullText.includes(s.toLowerCase())
  );
  const missingSkills = config.preferences.must_have_any.filter(
    (s) => !fullText.includes(s.toLowerCase())
  );

  const sponsorKeywords = config.preferences.relocation_sponsorship?.keywords ?? [];
  const visaSponsorship = sponsorKeywords.some((kw) =>
    fullText.includes(kw.toLowerCase())
  );

  // Heuristic mock score so dry-runs can still inspect ranking without GEMINI_API_KEY
  const score = Math.min(
    95,
    50 + matchedSkills.length * 10 + (visaSponsorship ? 5 : 0)
  );

  return {
    ...job,
    score,
    experienceRequired: "Unknown (mock)",
    matchedSkills,
    missingSkills: missingSkills.slice(0, 5),
    salaryDetected: "Not listed",
    visaSponsorship,
    reason:
      "[MOCK - GEMINI_API_KEY not set] Matched keywords locally for pipeline testing.",
    draftSubject: `[MOCK DRAFT] ${job.role} at ${job.company} — ${config.candidate.name}`,
    draftBody: `[MOCK DRAFT - add GEMINI_API_KEY to generate real personalized outreach]\n\nHi team,\n\nInterested in the ${job.role} role at ${job.company}. Portfolio: ${config.candidate.portfolio}\n\nBest,\n${config.candidate.name}`,
    isMockScore: true,
  };
}

async function scoreSingleJob(
  job: RawJob,
  config: Config,
  apiKey: string,
  model: string
): Promise<ScoreResponseJson> {
  const prompt = `You are a strict technical recruiting evaluator. Score how well this job matches the candidate.

Candidate profile:
- Experience: ${config.candidate.experience_years.min}-${config.candidate.experience_years.max} years
- Target roles: ${config.preferences.roles.join(", ")}
- Must-have (any): ${config.preferences.must_have_any.join(", ")}
- Nice-to-have: ${config.preferences.nice_to_have.join(", ")}
- Preferred locations: ${config.preferences.locations.join(", ")}
- Location scoring bonus: Give bonus points (+5 to +10) if the role explicitly supports remote work from India/worldwide OR mentions visa sponsorship / relocation support.
- Projects:
${config.candidate.projects.map((p) => `  * ${p}`).join("\n")}

Job posting:
- Company: ${job.company}
- Role: ${job.role}
- Location: ${job.location}
- Source: ${job.source}
- Description:
${job.description.slice(0, 3_000)}

Return ONLY valid JSON with this exact schema:
{
  "score": <integer 0-100>,
  "experienceRequired": "<concise string, e.g. '0-2 years' or 'Not specified'>",
  "matchedSkills": ["skill1", "skill2"],
  "missingSkills": ["skill1", "skill2"],
  "salaryDetected": "<salary string if mentioned, otherwise 'Not listed'>",
  "visaSponsorship": <true if visa sponsorship or relocation support is explicitly mentioned, otherwise false>,
  "reason": "<1 concise sentence explaining the fit score>"
}`;

  const parsed = await callGeminiJson<ScoreResponseJson>(prompt, apiKey, model);
  return {
    score: Math.max(0, Math.min(100, Math.round(Number(parsed.score) || 0))),
    experienceRequired: String(parsed.experienceRequired || "Not specified"),
    matchedSkills: Array.isArray(parsed.matchedSkills)
      ? parsed.matchedSkills.map(String)
      : [],
    missingSkills: Array.isArray(parsed.missingSkills)
      ? parsed.missingSkills.map(String)
      : [],
    salaryDetected: String(parsed.salaryDetected || "Not listed"),
    visaSponsorship: Boolean(parsed.visaSponsorship),
    reason: String(parsed.reason || "No reason provided."),
  };
}

async function draftOutreach(
  job: ScoredJob,
  config: Config,
  apiKey: string,
  model: string
): Promise<DraftResponseJson> {
  const salaryRule = config.preferences.salary_expectation_inr.show_in_email
    ? `You may mention expected minimum compensation of ${config.preferences.salary_expectation_inr.min_lpa} LPA ${config.preferences.salary_expectation_inr.currency}.`
    : "Do NOT mention salary expectations.";

  const prompt = `Write a short, personalized cold outreach email applying for this role.

Tone: ${config.outreach.tone}
Rules:
- Keep body under 110 words.
- Reference ONE concrete technical detail from the job description.
- Reference ONE concrete project from the candidate's list (and optionally include portfolio link).
- No generic buzzwords ("passionate", "rockstar", "dynamic", "I hope this finds you well").
- ${salaryRule}
- Sign off with "${config.candidate.name}".

Candidate:
- Name: ${config.candidate.name}
- Portfolio: ${config.candidate.portfolio}
- Projects:
${config.candidate.projects.map((p) => `  * ${p}`).join("\n")}

Job:
- Company: ${job.company}
- Role: ${job.role}
- Location: ${job.location}
- Description excerpt:
${job.description.slice(0, 2_000)}

Return ONLY valid JSON with this exact schema:
{
  "draftSubject": "<concise subject line>",
  "draftBody": "<plain text email body>"
}`;

  const parsed = await callGeminiJson<DraftResponseJson>(prompt, apiKey, model);
  return {
    draftSubject: String(parsed.draftSubject || `${job.role} — ${config.candidate.name}`),
    draftBody: String(parsed.draftBody || ""),
  };
}

export async function scoreAndDraftJobs(
  jobs: RawJob[],
  config: Config,
  maxJobsToScore = 25
): Promise<ScoredJob[]> {
  const gemini = getGeminiConfig();
  const candidates = jobs.slice(0, maxJobsToScore);

  if (jobs.length > maxJobsToScore) {
    console.log(
      `[AI] Capping AI scoring to first ${maxJobsToScore} of ${jobs.length} filtered jobs to preserve free-tier quota.`
    );
  }

  if (!gemini) {
    console.warn(
      "[AI] GEMINI_API_KEY not set — using mock/dry-run scoring & placeholder drafts."
    );
    const mocked = candidates
      .map((job) => buildMockScoredJob(job, config))
      .sort((a, b) => b.score - a.score);

    const qualifying = mocked.filter(
      (j) => j.score >= config.preferences.min_match_score
    );
    return qualifying.slice(0, config.outreach.max_drafts_per_day);
  }

  const scored: ScoredJob[] = [];

  for (const job of candidates) {
    try {
      const result = await scoreSingleJob(job, config, gemini.apiKey, gemini.model);
      console.log(
        `[AI] Scored ${job.company} — ${job.role}: ${result.score}/100`
      );
      scored.push({
        ...job,
        ...result,
        draftSubject: "",
        draftBody: "",
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[AI] Failed to score ${job.company} — ${job.role}: ${msg}`);
    }
  }

  const qualifying = scored
    .filter((j) => j.score >= config.preferences.min_match_score)
    .sort((a, b) => b.score - a.score)
    .slice(0, config.outreach.max_drafts_per_day);

  console.log(
    `[AI] ${qualifying.length} job(s) met min_match_score (${config.preferences.min_match_score}), capped at ${config.outreach.max_drafts_per_day}.`
  );

  for (const job of qualifying) {
    try {
      const draft = await draftOutreach(job, config, gemini.apiKey, gemini.model);
      job.draftSubject = draft.draftSubject;
      job.draftBody = draft.draftBody;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[AI] Failed to draft email for ${job.company}: ${msg}`);
      job.draftSubject = `${job.role} application — ${config.candidate.name}`;
      job.draftBody = "";
    }
  }

  return qualifying;
}
