import { getSupabaseAdmin } from "@/backend/infrastructure/supabase/admin-client";

// The outside watcher asks every minute whether the site can reach its database. The answer is shared for a few
// seconds, so a flood of public requests costs at most one tiny query per FRESH_MS, and it never says more than ok / not ok.
const FRESH_MS = 10_000;
const TIMEOUT_MS = 5_000;
type Check = { at: number; ok: Promise<boolean> };
const state = (globalThis as typeof globalThis & { prokachkaDatabaseHealth?: { last?: Check } }).prokachkaDatabaseHealth ??= {};

async function askDatabase(): Promise<boolean> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return false;
  try {
    const result = await supabase.from("teams").select("id").limit(1).abortSignal(AbortSignal.timeout(TIMEOUT_MS));
    return !result.error;
  } catch {
    return false;
  }
}

/** true when the database answered a trivial query within 5 s. */
export function databaseReachable(now = Date.now()): Promise<boolean> {
  if (state.last && now - state.last.at < FRESH_MS) return state.last.ok;
  const check: Check = { at: now, ok: askDatabase() };
  state.last = check;
  return check.ok;
}
