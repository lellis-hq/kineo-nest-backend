/**
 * Parsers shared by every place that reads the environment.
 *
 * The configuration factory, the standalone auth environment and the Prisma
 * pool all read the same variables, and each had its own copy of these rules.
 * The copies drifted - `NodeEnvEnum` refused a value `isHardenedEnv()` treats as
 * production - so the definitions live here once.
 */

/**
 * A positive integer, or `fallback` when the variable is absent.
 *
 * A blank value counts as absent, the convention the environment schema
 * already uses for optional variables (`blankAsUnset`): a `.env` template that
 * ships `SOME_KNOB=` means "unset", not "zero".
 */
export function positiveInteger(
  value: string | undefined,
  fallback: number,
  name: string,
): number {
  if (value === undefined || value === "") {
    return fallback;
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer, got: ${value}`);
  }
  return parsed;
}

/** A positive integer, or `undefined` when the variable is absent or blank. */
export function optionalPositiveInteger(
  value: string | undefined,
  name: string,
): number | undefined {
  if (value === undefined || value === "") {
    return undefined;
  }
  return positiveInteger(value, 0, name);
}

/**
 * Parses a duration expressed either as plain seconds ("604800") or with a
 * suffix like "15m", "1h", "7d". Returns seconds.
 * Throws on invalid format instead of silently falling back, so a typo in
 * SESSION_EXPIRES_IN / SESSION_UPDATE_AGE fails fast at boot.
 */
export function durationSeconds(
  raw: string | undefined,
  fallback: number,
): number {
  if (raw === undefined || raw === "") return fallback;
  const trimmed = raw.trim();
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isSafeInteger(seconds) || seconds <= 0) {
      throw new Error(
        `Invalid duration (must be a positive integer in seconds or a suffixed duration like "15m"): ${raw}`,
      );
    }
    return seconds;
  }
  const match = /^(\d+)\s*(ms|s|m|h|d|w)$/i.exec(trimmed);
  if (!match) {
    throw new Error(
      `Invalid duration "${raw}": expected seconds ("604800") or a suffixed duration ("15m", "1h", "7d")`,
    );
  }
  const value = Number(match[1]);
  const unit = match[2].toLowerCase();
  const multipliers: Record<string, number> = {
    ms: 1 / 1000,
    s: 1,
    m: 60,
    h: 3600,
    d: 86400,
    w: 604800,
  };
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`Invalid duration "${raw}": value must be positive`);
  }
  const seconds = value * multipliers[unit];
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new Error(`Invalid duration "${raw}": value must be positive`);
  }
  return seconds;
}
