/**
 * Process-wide SignBridge rate-limit cooldown.
 *
 * The 2D pose route and the MP4 video queue call the same SignBridge host and
 * share its rate limit. When either one gets a 429, both must back off;
 * otherwise one keeps the limiter active while the other waits.
 *
 * The cooldown escalates on consecutive 429s. SignBridge's host can answer
 * with a ~1s Retry-After while counting every request (rejected ones too)
 * against a longer window; obeying the short hint verbatim keeps the limiter
 * tripped forever.
 */

const BASE_COOLDOWN_MS = 2_000;
const MAX_COOLDOWN_MS = 60_000;

let blockedUntil = 0;
let consecutiveRateLimits = 0;

/** Record a 429 and return the cooldown actually applied. Never shortens an
 * existing cooldown. */
export function noteSignBridgeRateLimit(retryAfterMs?: number): number {
  consecutiveRateLimits += 1;
  const escalated = Math.min(
    BASE_COOLDOWN_MS * 2 ** (consecutiveRateLimits - 1),
    MAX_COOLDOWN_MS,
  );
  const cooldownMs = Math.max(retryAfterMs ?? 0, escalated, 250);
  blockedUntil = Math.max(blockedUntil, Date.now() + cooldownMs);
  return blockedUntil - Date.now();
}

/** Milliseconds left on the cooldown, or undefined when calls are allowed. */
export function signBridgeCooldownMs(): number | undefined {
  const remaining = blockedUntil - Date.now();
  return remaining > 0 ? remaining : undefined;
}

/** A successful call proves the limiter has reset. */
export function clearSignBridgeRateLimit(): void {
  blockedUntil = 0;
  consecutiveRateLimits = 0;
}
