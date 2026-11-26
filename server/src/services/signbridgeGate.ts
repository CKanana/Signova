/**
 * Process-wide SignBridge rate-limit cooldown.
 *
 * The 2D pose route and the MP4 video queue call the same SignBridge host and
 * share its rate limit. When either one gets a 429, both must back off;
 * otherwise one keeps the limiter active while the other waits.
 */

let blockedUntil = 0;

/** Record a 429. Never shortens an existing cooldown. */
export function noteSignBridgeRateLimit(retryAfterMs: number): void {
  blockedUntil = Math.max(blockedUntil, Date.now() + Math.max(retryAfterMs, 250));
}

/** Milliseconds left on the cooldown, or undefined when calls are allowed. */
export function signBridgeCooldownMs(): number | undefined {
  const remaining = blockedUntil - Date.now();
  return remaining > 0 ? remaining : undefined;
}

/** A successful call proves the limiter has reset. */
export function clearSignBridgeRateLimit(): void {
  blockedUntil = 0;
}
