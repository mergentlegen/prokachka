import { getSupabaseAdmin } from "@/backend/infrastructure/supabase/admin-client";
import type { ObjectionTrainerKind } from "@/shared/domain/game-registry";

export type TrainerKind = ObjectionTrainerKind;
export type TrainerOperation = "start" | "answer" | "mark" | "complete";

export async function objectionTrainerAction(kind: TrainerKind, userId: string, taskId: string, operation: TrainerOperation, step = 0, payload: Record<string, unknown> = {}) {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { unavailable: true as const };
  // Each trainer's database function is app_<key>: it checks each pick, keeps the marks of the sorting round and gives the mile once.
  const result = await supabase.rpc(`app_${kind}`, { p_user_id: userId, p_task_id: taskId, p_action: operation, p_step: step, p_payload: payload });
  if (result.error) return { error: result.error };
  const data = result.data as Record<string, unknown>;
  return typeof data.validationError === "string" ? { validationError: data.validationError } : { data };
}
