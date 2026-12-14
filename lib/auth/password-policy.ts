import bcrypt from "bcryptjs";

/**
 * One rule for passwords people choose (owner decision 2026-12-14): at least
 * 10 characters. Existing shorter passwords keep working; the rule applies
 * when a password is set or changed. New hashes use bcrypt cost 12, and an
 * older cost-10 hash is replaced the next time that person signs in.
 */
export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MIN_MESSAGE = `Password must be at least ${PASSWORD_MIN_LENGTH} characters.`;
export const PASSWORD_HASH_ROUNDS = 12;

export function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, PASSWORD_HASH_ROUNDS);
}

/** True for a hash made with a lower cost than the current one. */
export function passwordNeedsRehash(hash: string): boolean {
  try {
    return bcrypt.getRounds(hash) < PASSWORD_HASH_ROUNDS;
  } catch {
    return false;
  }
}
