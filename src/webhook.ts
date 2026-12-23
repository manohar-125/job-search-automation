import type {
  AddJobsResponse,
  GetExistingLinksResponse,
  JobPayload,
} from "./types.js";

const FETCH_TIMEOUT_MS = 30_000;

function getWebhookConfig(): { url: string; secret: string } {
  const url = process.env.WEBHOOK_URL?.trim();
  const secret = process.env.WEBHOOK_SECRET?.trim();

  if (!url || !secret) {
    throw new Error(
      "WEBHOOK_URL and WEBHOOK_SECRET must be set in environment variables."
    );
  }

  return { url, secret };
}

/**
 * Sends a POST JSON payload to the Google Apps Script Web App webhook.
 * Apps Script returns HTTP 302 redirecting to script.googleusercontent.com,
 * which Node's fetch follows cleanly with `redirect: "follow"`.
 */
async function postToWebhook<T>(payload: Record<string, unknown>): Promise<T> {
  const { url, secret } = getWebhookConfig();

  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({ secret, ...payload }),
    redirect: "follow",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });

  const text = await res.text();

  if (!res.ok) {
    throw new Error(
      `Webhook HTTP ${res.status}: ${text.slice(0, 300)}`
    );
  }

  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(
      `Webhook returned non-JSON response (check Apps Script deployment access = "Anyone"): ${text.slice(
        0,
        200
      )}`
    );
  }
}

export async function getExistingLinks(): Promise<string[]> {
  const response = await postToWebhook<GetExistingLinksResponse>({
    action: "get_existing_links",
  });

  if (!response.ok) {
    throw new Error(
      `get_existing_links failed: ${response.error ?? "unknown error"}`
    );
  }

  return Array.isArray(response.links) ? response.links : [];
}

export async function pushJobsAndDrafts(
  jobs: JobPayload[]
): Promise<AddJobsResponse> {
  const response = await postToWebhook<AddJobsResponse>({
    action: "add_jobs_and_drafts",
    jobs,
  });

  if (!response.ok) {
    throw new Error(
      `add_jobs_and_drafts failed: ${response.error ?? "unknown error"}`
    );
  }

  return response;
}
