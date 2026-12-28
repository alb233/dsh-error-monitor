/**
 * Rate limiting for automatic session-rule reminders. Kept pure so the budget
 * and backoff arithmetic can be tested without booting the UI.
 */
export const INJECTION_MAX_PER_SESSION = 3;
export const INJECTION_WINDOW_MS = 60000;
export const INJECTION_COOLDOWN_MS = 30000;
export const INJECTION_MAX_BACKOFF_MS = 240000;
export const INJECTION_MAX_FAILURES = 3;

export function injectionBudgetOf(map, sessionId) {
  let budget = map.get(sessionId);
  if (budget === undefined) {
    budget = { times: [], cooldownUntil: 0, failures: 0 };
    map.set(sessionId, budget);
  }
  return budget;
}

export function injectionDelayMs(budget, now = Date.now()) {
  if (now < budget.cooldownUntil) return budget.cooldownUntil - now;
  const windowStart = now - INJECTION_WINDOW_MS;
  budget.times = budget.times.filter((time) => time > windowStart);
  if (budget.times.length >= INJECTION_MAX_PER_SESSION) {
    return INJECTION_WINDOW_MS - (now - budget.times[budget.times.length - INJECTION_MAX_PER_SESSION]) + 50;
  }
  return 0;
}

export function injectionBackoffMs(failures) {
  const n = Math.max(1, Math.min(INJECTION_MAX_FAILURES, failures));
  return Math.min(INJECTION_COOLDOWN_MS * Math.pow(2, n - 1), INJECTION_MAX_BACKOFF_MS);
}

export function recordInjectionFailure(budget, now = Date.now()) {
  budget.failures = Math.min(INJECTION_MAX_FAILURES, budget.failures + 1);
  const backoff = injectionBackoffMs(budget.failures);
  budget.cooldownUntil = now + backoff;
  return backoff;
}

export function recordInjectionSuccess(budget, now = Date.now()) {
  budget.failures = 0;
  budget.cooldownUntil = 0;
  budget.times.push(now);
  const windowStart = now - INJECTION_WINDOW_MS;
  budget.times = budget.times.filter((time) => time > windowStart);
}
