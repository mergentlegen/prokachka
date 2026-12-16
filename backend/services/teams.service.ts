import { getSupabaseAdmin } from "@/backend/infrastructure/supabase/admin-client";
import { auditActor } from "@/backend/services/audit-log.service";
import type { AuthUser } from "@/shared/domain/types";

type TeamInput = { name?: string; description?: string; isActive?: boolean };

export async function findTeams(includeInactive = false) {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { unavailable: true as const };
  let query = supabase.from("teams").select("*").order("created_at", { ascending: false });
  if (!includeInactive) query = query.eq("is_active", true);
  const result = await query;
  return result.error ? { error: result.error } : { data: result.data };
}

type Actor = Pick<AuthUser, "id" | "name" | "role">;

/** Creates the team and writes «team.create» to the journal in one transaction (app_team_create_audited). */
export async function createTeam(actor: Actor, input: Required<Pick<TeamInput, "name">> & TeamInput) {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { unavailable: true as const };
  const result = await supabase.rpc("app_team_create_audited", { p_actor: auditActor(actor), p_name: input.name.trim(), p_description: input.description?.trim() || "", p_is_active: input.isActive !== false });
  return result.error ? { error: result.error } : { data: result.data as Record<string, unknown> };
}

/** Changes the team; a new name or description and switching it on or off go to the journal in the same transaction (app_team_update_audited). */
export async function updateTeam(actor: Actor, id: string, input: TeamInput) {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { unavailable: true as const };
  const patch: Record<string, unknown> = {};
  if (typeof input.name === "string") patch.name = input.name.trim();
  if (typeof input.description === "string") patch.description = input.description.trim();
  if (input.isActive !== undefined) patch.is_active = Boolean(input.isActive);
  const result = await supabase.rpc("app_team_update_audited", { p_actor: auditActor(actor), p_team: id, p_patch: patch });
  if (result.error) return { error: result.error };
  const outcome = result.data as { data?: Record<string, unknown>; notFound?: boolean };
  return outcome.data ? { data: outcome.data } : { error: new Error("Team not found") };
}

/** Deactivates the team; switching an active team off goes to the journal in the same transaction (app_team_disable_audited). */
export async function removeTeam(actor: Actor, id: string) {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { unavailable: true as const };
  const result = await supabase.rpc("app_team_disable_audited", { p_actor: auditActor(actor), p_team: id });
  return result.error ? { error: result.error } : { data: true };
}

/** Deletes the team and writes «team.delete» to the journal in one transaction (app_delete_team_audited). */
export async function deleteTeam(actor: Actor, id: string) {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { unavailable: true as const };
  const result = await supabase.rpc("app_delete_team_audited", { p_actor: auditActor(actor), p_team: id });
  return result.error ? { error: result.error } : { data: true };
}
