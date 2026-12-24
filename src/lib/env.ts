import { validateAndGetEnv } from "./env-validation";

let envValidated = false;

function ensureValidated() {
  if (!envValidated) {
    validateAndGetEnv();
    envValidated = true;
  }
}

/**
 * Get a required environment variable value.
 * Validates all env vars on first call.
 */
export function getRequiredEnv(name: string): string {
  ensureValidated();
  const value = process.env[name];
  if (!value || value.trim() === "") {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

/**
 * Validate all environment variables (Zod-based).
 * Throws with detailed error message if validation fails.
 */
export function validateServerEnv() {
  ensureValidated();
}
