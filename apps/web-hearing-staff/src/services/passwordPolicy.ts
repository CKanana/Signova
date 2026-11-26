/**
 * Client copy of the server password policy (server/src/utils/passwordPolicy.ts).
 * Keep the two in sync: the server is the authority, this only gives users
 * the real rules before they submit.
 */
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_ALLOWED_SPECIAL = "!@#$%&";

export const PASSWORD_HINT =
  `At least ${PASSWORD_MIN_LENGTH} characters, with an uppercase letter, a lowercase letter, ` +
  `a number and one of ${PASSWORD_ALLOWED_SPECIAL.split("").join(" ")}`;

/** Returns a message describing what is missing, or null if the password is valid. */
export function passwordPolicyError(password: string): string | null {
  const missing: string[] = [];
  if (password.length < PASSWORD_MIN_LENGTH) missing.push(`at least ${PASSWORD_MIN_LENGTH} characters`);
  if (!/[A-Z]/.test(password)) missing.push("an uppercase letter");
  if (!/[a-z]/.test(password)) missing.push("a lowercase letter");
  if (!/[0-9]/.test(password)) missing.push("a number");
  if (![...password].some((ch) => PASSWORD_ALLOWED_SPECIAL.includes(ch))) {
    missing.push(`one of ${PASSWORD_ALLOWED_SPECIAL.split("").join(" ")}`);
  }
  if (password !== password.trim()) missing.push("no spaces at the start or end");
  return missing.length ? `Your password needs ${missing.join(", ")}.` : null;
}
