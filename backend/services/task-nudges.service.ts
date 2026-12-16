import { getSupabaseAdmin } from "@/backend/infrastructure/supabase/admin-client";
import { auditActor } from "@/backend/services/audit-log.service";

export type TaskNudgeState = { reachable: number; unreachable: number; queued: number; lastSentAt: string | null; nextAllowedAt: string | null };

/**
 * Previews (send = false) or queues the "you have not sent this task yet" Telegram reminder.
 * Sending writes «task.nudge» to the journal in the same transaction (app_task_nudge_audited).
 */
export async function taskNudge(actor: { id: string; name: string; role: string }, taskId: string, send: boolean) {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { unavailable: true as const };
  const result = send
    ? await supabase.rpc("app_task_nudge_audited", { p_actor: auditActor(actor), p_task: taskId })
    : await supabase.rpc("app_task_nudge", { p_actor: actor.id, p_task: taskId, p_send: false });
  if (result.error) return { error: result.error };
  const payload = (result.data || {}) as { forbidden?: boolean; validationError?: string; data?: TaskNudgeState };
  if (payload.forbidden) return { forbidden: true as const };
  if (payload.validationError) return { validationError: payload.validationError };
  if (!payload.data) return { error: new Error("Empty nudge response") };
  return { data: payload.data };
}
