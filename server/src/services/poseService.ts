import { config } from "../config/env.js";
import type { SignPoseSequence } from "../../../shared/types/signPose.js";

export class PoseServiceError extends Error {
  constructor(
    public status: number,
    message: string,
    public retryAfterMs?: number,
  ) {
    super(message);
    this.name = "PoseServiceError";
  }
}

const CACHE_LIMIT = 64;
/** Total attempts per request. Deliberately small: retrying more makes a
 * rate-limited upstream worse, not better. */
const MAX_ATTEMPTS = 2;
/** Do not hold an HTTP request open for longer than this waiting on a
 * Retry-After value; return 429/503 so the client can retry later instead. */
const MAX_INLINE_RETRY_MS = 8_000;
const BASE_BACKOFF_MS = 1_500;
/** Used when a 429 has no Retry-After header, so bursts cannot hammer it. */
const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 2_000;

const cache = new Map<string, SignPoseSequence>();
const inFlight = new Map<string, Promise<SignPoseSequence>>();

/** While SignBridge is rate-limiting us, fail fast with the same cooldown
 * instead of sending another request for every message/caller. */
let upstreamBlockedUntil = 0;

function rateLimitRemainingMs(): number | undefined {
  const remaining = upstreamBlockedUntil - Date.now();
  return remaining > 0 ? remaining : undefined;
}

function messageKey(messageId: string): string {
  return `message:${messageId}`;
}

function textKey(text: string): string {
  return `text:${text.trim().toLowerCase()}`;
}

function remember(key: string, pose: SignPoseSequence): void {
  if (cache.has(key)) cache.delete(key);
  if (cache.size >= CACHE_LIMIT) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey) cache.delete(oldestKey);
  }
  cache.set(key, pose);
}

function validatePose(data: unknown): SignPoseSequence {
  const pose = data as Partial<SignPoseSequence> | null;
  if (
    !pose ||
    pose.status !== "ok" ||
    !Array.isArray(pose.joints) ||
    pose.joints.length === 0 ||
    !Array.isArray(pose.frames) ||
    pose.frames.length === 0 ||
    typeof pose.fps !== "number" ||
    pose.fps <= 0
  ) {
    throw new PoseServiceError(
      502,
      "The signing service returned an invalid pose sequence.",
    );
  }
  return pose as SignPoseSequence;
}

/** Parse either form allowed by RFC 9110: delay-seconds or an HTTP-date. */
function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value.trim());
  if (Number.isFinite(seconds)) return Math.max(0, Math.round(seconds * 1000));
  const date = Date.parse(value);
  if (!Number.isNaN(date)) return Math.max(0, date - Date.now());
  return undefined;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function requestPose(text: string): Promise<SignPoseSequence> {
  const blockedFor = rateLimitRemainingMs();
  if (blockedFor !== undefined) {
    const seconds = Math.max(1, Math.ceil(blockedFor / 1000));
    throw new PoseServiceError(
      429,
      `The 2D signing service is rate-limiting requests. Please try again in about ${seconds}s.`,
      blockedFor,
    );
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.signbridgeTimeoutMs);

  try {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (config.signbridgeApiKey) headers["x-api-key"] = config.signbridgeApiKey;

    const baseUrl = config.signbridgeUrl.trim().replace(/\/+$/, "");
    const res = await fetch(`${baseUrl}/v1/animations/structured`, {
      method: "POST",
      headers,
      body: JSON.stringify({ text }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const retryAfterMs = parseRetryAfter(res.headers.get("retry-after"));
      const body = (await res.json().catch(() => null)) as {
        error?: string;
        detail?: string;
      } | null;
      const detail = body?.detail ?? body?.error ?? `SignBridge returned ${res.status}`;

      if (res.status === 429) {
        const effectiveRetryMs = retryAfterMs ?? DEFAULT_RATE_LIMIT_COOLDOWN_MS;
        upstreamBlockedUntil = Date.now() + effectiveRetryMs;
        const seconds = Math.max(1, Math.ceil(effectiveRetryMs / 1000));
        throw new PoseServiceError(
          429,
          `The 2D signing service is rate-limiting requests. Please try again in about ${seconds}s.`,
          effectiveRetryMs,
        );
      }
      if (res.status === 422) {
        throw new PoseServiceError(
          422,
          `No 2D sign is available for some of this message. ${detail}`,
        );
      }
      if (res.status === 503) {
        throw new PoseServiceError(
          503,
          "The 2D signing service is temporarily unavailable.",
          retryAfterMs,
        );
      }
      throw new PoseServiceError(502, `The 2D signing service failed: ${detail}`);
    }

    upstreamBlockedUntil = 0;
    return validatePose(await res.json());
  } catch (err) {
    if (err instanceof PoseServiceError) throw err;
    if ((err as Error).name === "AbortError") {
      throw new PoseServiceError(504, "The 2D signing service timed out.");
    }
    throw new PoseServiceError(
      502,
      "Could not reach the 2D signing service.",
    );
  } finally {
    clearTimeout(timer);
  }
}

async function generatePose(text: string): Promise<SignPoseSequence> {
  if (!config.signbridgeEnabled) {
    throw new PoseServiceError(
      503,
      "2D signing is not enabled on this server.",
    );
  }

  let lastError: PoseServiceError | null = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      return await requestPose(text);
    } catch (err) {
      if (!(err instanceof PoseServiceError)) throw err;
      lastError = err;

      const retryable = err.status === 429 || err.status === 503;
      if (!retryable || attempt >= MAX_ATTEMPTS) throw err;

      const waitMs =
        err.retryAfterMs ?? BASE_BACKOFF_MS * 2 ** (attempt - 1);
      // If the upstream asks for a long pause, stop holding the request and
      // let the client show a pending/retry state with Retry-After.
      if (waitMs > MAX_INLINE_RETRY_MS) throw err;

      // Small jitter prevents a burst of clients retrying in lockstep.
      await sleep(waitMs + Math.floor(Math.random() * 250));
    }
  }

  throw lastError ?? new PoseServiceError(502, "The 2D signing service failed.");
}

export async function getMessagePose(
  messageId: string,
  text: string,
): Promise<SignPoseSequence> {
  const idKey = messageKey(messageId);
  const txtKey = textKey(text);

  const cached = cache.get(idKey) ?? cache.get(txtKey);
  if (cached) {
    remember(idKey, cached);
    remember(txtKey, cached);
    return cached;
  }

  // Single-flight: concurrent requests for the same message (or identical
  // text) share one SignBridge call instead of generating in parallel.
  const pending = inFlight.get(idKey) ?? inFlight.get(txtKey);
  if (pending) return pending;

  let job: Promise<SignPoseSequence>;
  job = generatePose(text)
    .then((pose) => {
      remember(idKey, pose);
      remember(txtKey, pose);
      return pose;
    })
    .finally(() => {
      if (inFlight.get(idKey) === job) inFlight.delete(idKey);
      if (inFlight.get(txtKey) === job) inFlight.delete(txtKey);
    });

  inFlight.set(idKey, job);
  inFlight.set(txtKey, job);
  return job;
}

export function clearPoseCache(): void {
  cache.clear();
  inFlight.clear();
}
