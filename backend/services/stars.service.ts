import { getSupabaseAdmin } from "@/backend/infrastructure/supabase/admin-client";
import { canReviewNetwork, descendants, findTeamNetwork } from "@/backend/services/network.service";
import { starAwardOption, type StarAwardKind } from "@/shared/domain/star-awards";
import { readPages } from "@/backend/infrastructure/supabase/read-pages";
import { auditActor } from "@/backend/services/audit-log.service";

const starSelect = "id,user_id,team_id,mentor_id,award_kind,stars,comment,created_at,mentor:users!mentor_id(name)";

export async function findStarAwards(options: { teamId?: string; userId?: string; viewer?: { id: string; role: string; canReview?: boolean } } = {}) {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { unavailable: true as const };

  let query = supabase.from("star_awards").select(starSelect).order("created_at", { ascending: false }).order("id", { ascending: false });
  if (options.teamId) query = query.eq("team_id", options.teamId);
  if (options.userId) query = query.eq("user_id", options.userId);

  const result = await readPages(query);
  if (result.error) return { error: result.error };
  if (options.viewer?.role !== "member" || !options.teamId) return { data: result.data };
  const network = await findTeamNetwork(options.teamId);
  if ("unavailable" in network) return { unavailable: true as const };
  if ("error" in network) return { error: network.error };
  const allowed = descendants(network.data, options.viewer.id, true);
  return { data: (result.data || []).filter((award) => allowed.has(String(award.user_id))) };
}

/** Gives the stars and writes «star.award» to the journal in one transaction (app_star_award_audited); the mentor is the actor. */
export async function insertStarAward(input: {
  userId: string;
  teamId: string;
  kind: StarAwardKind;
  comment: string;
}, actor: { id: string; name: string; role: string }) {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { unavailable: true as const };
  if (input.userId === actor.id) return { forbidden: true as const };
  const option = starAwardOption(input.kind);
  if (!option) return { error: new Error("Unknown star award kind") };

  const result = await supabase.rpc("app_star_award_audited", {
    p_actor: auditActor(actor), p_user: input.userId, p_team: input.teamId, p_kind: option.kind, p_stars: option.stars, p_comment: input.comment,
  });
  return result.error ? { error: result.error } : { data: result.data as Record<string, unknown> };
}

/** Takes the stars back and writes «star.revoke» to the journal in one transaction (app_star_revoke_audited). */
export async function removeStarAward(id: string, actor: { id: string; name: string; role: string; teamId?: string; canReview?: boolean }) {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { unavailable: true as const };

  const current = await supabase.from("star_awards").select("id,user_id,team_id,mentor_id").eq("id", id).maybeSingle();
  if (current.error || !current.data) return { forbidden: true as const };
  const revoke = async (team: string | null) => {
    const result = await supabase.rpc("app_star_revoke_audited", { p_actor: auditActor(actor), p_award: id, p_team: team });
    return result.error ? { error: result.error } : { data: true };
  };
  if (actor.role === "ceo") return revoke(null);
  if (!actor.teamId || current.data.team_id !== actor.teamId) return { forbidden: true as const };
  if (actor.role === "member") {
    if (!actor.canReview || current.data.mentor_id !== actor.id) return { forbidden: true as const };
    const network = await findTeamNetwork(actor.teamId);
    if ("unavailable" in network) return { unavailable: true as const };
    if ("error" in network) return { error: network.error };
    if (!canReviewNetwork(network.data, actor.id, String(current.data.user_id), actor.role)) return { forbidden: true as const };
  }
  return revoke(actor.teamId);
}
