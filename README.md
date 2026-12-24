# Job Search Automation (₹0 Stack)

Automated daily job discovery, deduplication, AI fit scoring, recruiter lookup, and Gmail draft preparation using Node.js + TypeScript, GitHub Actions, Gemini free tier, and a Google Apps Script webhook.

## Architecture

- **Schedule:** Daily at `30 6 * * *` UTC (**12:00 PM IST**) via GitHub Actions, plus manual `workflow_dispatch`.
- **Sources (Free):**
  - Remotive public JSON API
  - Arbeitnow public JSON API
  - We Work Remotely RSS feed
  - Optional Greenhouse / Lever / Ashby company slugs in `config.json`
  - Optional Google Custom Search JSON API (`site:linkedin.com/jobs/view` and public ATS pages) when `GOOGLE_CSE_API_KEY` + `GOOGLE_CSE_CX` are set
- **Persistence & Gmail Drafts:** HTTP POST JSON to your deployed Google Apps Script Web App (`WEBHOOK_URL` + `WEBHOOK_SECRET`). No direct Gmail OAuth needed.
- **AI Scoring & Outreach:** Google Gemini REST API (`gemini-3.5-flash-lite` free tier) with strict JSON output. Falls back to mock scoring/drafts if `GEMINI_API_KEY` is missing.
- **Recruiter Lookup:** Finds 1 public LinkedIn profile via Google CSE when keys are set. **Never guesses emails** — only extracts explicit emails found in the job text.

## Local Setup

1. Install dependencies:
   ```bash
   npm install
   ```
2. Copy `.env.example` to `.env` and fill in your values:
   ```bash
   cp .env.example .env
   ```
3. Customize search criteria, candidate projects, and ATS board slugs in `config.json`.

## Running

- **Dry run (safe local test — never pushes to Sheet or creates Gmail drafts):**

  ```bash
  npm run dry-run
  ```

  Works even before `WEBHOOK_URL`, `GEMINI_API_KEY`, or `GOOGLE_CSE_*` are configured.

- **Live run:**

  ```bash
  npm run run
  ```

- **Type-check & build:**
  ```bash
  npm run typecheck
  npm run build
  ```

## GitHub Actions Secrets

In your repository (`Settings -> Secrets and variables -> Actions`), add:

| Secret               | Required    | Description                                                   |
| -------------------- | ----------- | ------------------------------------------------------------- |
| `WEBHOOK_URL`        | Yes         | Deployed Google Apps Script Web App `/exec` URL               |
| `WEBHOOK_SECRET`     | Yes         | Shared secret verified by your Apps Script                    |
| `GEMINI_API_KEY`     | Recommended | Free API key from Google AI Studio (mock fallback if omitted) |
| `GOOGLE_CSE_API_KEY` | Optional    | Google Custom Search JSON API key (100 free queries/day)      |
| `GOOGLE_CSE_CX`      | Optional    | Programmable Search Engine ID (`cx`)                          |

Once added, you can trigger a manual run from the **Actions** tab (`Daily Job Search Automation` -> `Run workflow`).
