import type { AuthUser } from "@/shared/domain/types";
import { readPages } from "@/backend/infrastructure/supabase/read-pages";
import { getSupabaseAdmin } from "@/backend/infrastructure/supabase/admin-client";
import { findInvitationByToken } from "@/backend/services/network.service";
import { withAvatarUrls } from "@/backend/services/avatar-urls.service";
import { auditActor } from "@/backend/services/audit-log.service";

async function requestAvatars<T extends Record<string, unknown>>(rows: T[]) {
  const people = rows.map((row) => (Array.isArray(row.users) ? row.users[0] : row.users) || {});
  const signed = await withAvatarUrls(people);
  return rows.map((row, index) => ({ ...row, users: Array.isArray(row.users) ? [signed[index]] : signed[index] }));
}

export async function findJoinRequests(options: { userId?: string; teamId?: string } = {}) {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { unavailable: true as const };
  let query = supabase.from("team_join_requests").select("*, users!team_join_requests_user_id_fkey(name,team_id,avatar_path), teams(name)").order("created_at", { ascending: false });
  if (options.userId) query = query.eq("user_id", options.userId);
  if (options.teamId) query = query.eq("team_id", options.teamId);
  const result = await readPages(query.order("id"));
  return result.error ? { error: result.error } : { data: await requestAvatars(result.data || []) };
}

// Resolve the hierarchy and permission in the database for each page. Never send
// team-wide, service-role application data to a delegated reviewer.
export async function findReviewableJoinRequests(viewerId: string) {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { unavailable: true as const };
  const rows: Record<string, unknown>[] = [];
  const pageSize = 500;
  for (let offset = 0; ; offset += pageSize) {
    const result = await supabase.rpc("app_reviewable_join_requests", { p_viewer: viewerId, p_offset: offset, p_limit: pageSize });
    if (result.error) return { error: result.error };
    if (!Array.isArray(result.data)) return { error: new Error("Invalid join-request page") };
    const page = result.data as Record<string, unknown>[];
    rows.push(...page);
    if (page.length < pageSize) break;
  }
  return { data: await requestAvatars(rows) };
}

export async function createJoinRequest(userId: string, teamId: string, inviteToken?: string) {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { unavailable: true as const };
  const user = await supabase.from("users").select("team_id").eq("id", userId).single();
  if (user.error) return { error: user.error };
  if (user.data.team_id) return { validationError: "У тебя уже есть команда." };
  const team = await supabase.from("teams").select("id").eq("id", teamId).eq("is_active", true).single();
  if (team.error) return { validationError: "Команда недоступна." };
  let invitedByUserId: string | undefined;
  let invitationId: string | undefined;
  // A dead or damaged link (a character lost when it was copied) must not stop the person from joining: the request
  // goes without the inviter, as if the team had been chosen by hand, and the page says so. A database error is not a
  // dead link: it is reported, so the person tries again and keeps the inviter.
  let inviteIgnored = false;
  if (inviteToken) {
    const invitation = await findInvitationByToken(inviteToken);
    if ("unavailable" in invitation) return { unavailable: true as const };
    if ("error" in invitation) return { error: invitation.error };
    if ("validationError" in invitation) inviteIgnored = true;
    else if (String(invitation.data.team_id) !== teamId) return { validationError: "Ссылка приглашения относится к другой команде. Выберите команду из приглашения или попросите новую ссылку." };
    else {
      invitedByUserId = String(invitation.data.inviter_user_id);
      invitationId = String(invitation.data.id);
    }
  }
  const result = await supabase.from("team_join_requests").insert({ user_id: userId, team_id: teamId, invited_by_user_id: invitedByUserId || null, invitation_id: invitationId || null }).select().single();
  // One pending request per person (team_join_requests_one_pending_idx): a second one is a repeat, not a failure.
  if (result.error?.code === "23505") return { validationError: "Заявка уже отправлена. Дождись ответа наставника." };
  return result.error ? { error: result.error } : { data: result.data, inviteIgnored };
}

export async function reviewJoinRequest(id: string, status: "approved" | "rejected", actor: AuthUser) {
  if (!actor || (actor.role !== "ceo" && (!actor.teamId || (actor.role !== "admin" && !(actor.role === "member" && actor.canReview))))) return { forbidden: true as const };
  const supabase = getSupabaseAdmin();
  if (!supabase) return { unavailable: true as const };
  // The decision and its «request.approve» / «request.reject» journal line are saved in one transaction.
  const result = await supabase.rpc("app_review_join_request_audited", { p_actor: auditActor(actor), p_id: id, p_status: status, p_ceo: actor.role === "ceo" });
  if (result.error) return { error: result.error };
  const outcome = result.data as { processed?: boolean; forbidden?: boolean; validationError?: string };
  if (outcome.forbidden) return { forbidden: true as const };
  if (outcome.validationError) return { validationError: outcome.validationError };
  if (!outcome.processed) return { error: new Error("Request was not processed") };
  const updated = await supabase.from("team_join_requests").select("*, users!team_join_requests_user_id_fkey(name,team_id,avatar_path), teams(name)").eq("id", id).single();
  return updated.error ? { error: updated.error } : { data: (await requestAvatars([updated.data]))[0] };
}
