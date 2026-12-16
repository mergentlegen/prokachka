import { getSupabaseAdmin } from "@/backend/infrastructure/supabase/admin-client";
import { isCabinetTrainerKind, type CabinetTrainerKind } from "@/shared/domain/game-registry";
import type { CabinetTrainer } from "@/shared/domain/cabinet-trainer";
import { FREE_MEMBERSHIP_TRAINER } from "@/shared/domain/free-membership";
import { MARKETING_DIRECTOR_TRAINER } from "@/shared/domain/marketing-director";

export type CabinetTrainerOperation = "start" | "save" | "complete";
/**
 * The cabinet trainers: their database function and how many missions and check questions the server accepts — taken
 * from the trainer's own data, so the server and the screen cannot disagree. A key of CABINET_TRAINER_KINDS without a
 * line here does not compile.
 */
const trainer = (rpc: string, data: CabinetTrainer) => ({ rpc, missions: data.missions.length, questions: data.quiz.length });
export const CABINET_TRAINERS: Record<CabinetTrainerKind, { rpc: string; missions: number; questions: number }> = {
  "free-membership": trainer("app_free_membership", FREE_MEMBERSHIP_TRAINER),
  "marketing-director": trainer("app_marketing_director", MARKETING_DIRECTOR_TRAINER),
};
export { isCabinetTrainerKind, type CabinetTrainerKind };

// Cabinet trainers: the database checks the missions and the final check and gives the miles once.
export async function cabinetTrainerAction(kind: CabinetTrainerKind, userId: string, taskId: string, operation: CabinetTrainerOperation, step = 0, payload: Record<string, unknown> = {}) {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { unavailable: true as const };
  const result = await supabase.rpc(CABINET_TRAINERS[kind].rpc, { p_user_id: userId, p_task_id: taskId, p_action: operation, p_step: step, p_payload: payload });
  if (result.error) return { error: result.error };
  const data = result.data as Record<string, unknown>;
  return typeof data.validationError === "string" ? { validationError: data.validationError } : { data };
}
