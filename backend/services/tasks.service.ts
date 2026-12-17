import { readPages } from "@/backend/infrastructure/supabase/read-pages";
import { getSupabaseAdmin } from "@/backend/infrastructure/supabase/admin-client";
import { validMiles } from "@/shared/domain/miles";
import { levelHasOnlyPrograms } from "@/shared/domain/levels";
import { descendants, findTeamNetwork, isAudienceVisible } from "@/backend/services/network.service";
import { removeAttachmentPaths } from "@/backend/services/task-attachments.service";
import { auditActor, deletedByDatabase } from "@/backend/services/audit-log.service";

type TaskViewer = { id: string; name: string; role: string; teamId?: string; canPublishTasks?: boolean };

type TaskInput = {
  title?: string; description?: string; maxPoints?: number; deadlineAt?: string | null; isActive?: boolean; isPinned?: boolean; teamId?: string;
  publicationType?: "evergreen" | "fixed" | "sequential"; programId?: string; position?: number; deadlineHours?: number; resourceUrl?: string | null;
  publisherId?: string; audienceRootId?: string | null; level?: number;
  /** The answer is one voice message in Telegram. */ voiceAnswer?: boolean;
};

export async function findTasks(teamId?: string, viewer?: TaskViewer) {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { unavailable: true as const };
  let query = supabase.from("tasks").select("*").order("is_pinned", { ascending: false }).order("pinned_at", { ascending: true }).order("created_at", { ascending: true });
  if (teamId) query = query.eq("team_id", teamId);
  // Participants with rights also need the team structure; it is fetched at the same time, not after the list.
  const filtered = Boolean(teamId && viewer && viewer.role !== "ceo" && viewer.role !== "admin");
  const [result, network] = await Promise.all([readPages(query.order("id")), filtered ? findTeamNetwork(teamId || "") : Promise.resolve(null)]);
  if (result.error) return { error: result.error };
  if (!filtered || !network || !viewer) return { data: result.data };
  if ("unavailable" in network) return { unavailable: true as const };
  if ("error" in network) return { error: network.error };
  const allowedAuthors = descendants(network.data, viewer.id, true);
  return { data: (result.data || []).filter((task) => isAudienceVisible(network.data, viewer.id, task.audience_root_id) || (task.publisher_id && allowedAuthors.has(String(task.publisher_id)))) };
}

/** Creates the task and writes «task.create» to the journal in one transaction (app_task_create_audited). */
export async function insertTask(input: Required<Pick<TaskInput, "title" | "description">> & TaskInput, actor: Pick<TaskViewer, "id" | "name" | "role">) {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { unavailable: true as const };
  if (!input.teamId) return { validationError: "Задание должно быть привязано к команде." };
  if (input.programId) {
    const program = await supabase.from("task_programs").select("team_id,publisher_id,audience_root_id,template_key").eq("id", input.programId).maybeSingle();
    if (program.data?.template_key) return { validationError: "Шаги готовой игры нельзя изменять. Управляйте публикацией в каталоге." };
    if (program.error || !program.data || program.data.team_id !== input.teamId || (program.data.publisher_id || null) !== (input.publisherId || null) || String(program.data.audience_root_id || "") !== String(input.audienceRootId || "")) {
      return { forbidden: true as const };
    }
  }
  if (!input.programId && levelHasOnlyPrograms(input.level)) return { validationError: "На уровне 2 и выше только программы: добавьте задание шагом программы." };
  const maxPoints = input.maxPoints === undefined ? 0 : Number(input.maxPoints);
  if (!validMiles(maxPoints)) return { validationError: "Некорректное количество миль." };
  const result = await supabase.rpc("app_task_create_audited", { p_actor: auditActor(actor), p_task: {
    title: input.title, description: input.description, team_id: input.teamId,
    max_points: maxPoints,
    deadline_at: input.publicationType === "sequential" ? null : input.deadlineAt || null,
    resource_url: input.resourceUrl || null,
    publisher_id: input.publisherId || null, audience_root_id: input.audienceRootId || null,
    is_active: input.isActive !== false,
    publication_type: input.publicationType || (input.deadlineAt ? "fixed" : "evergreen"),
    program_id: input.programId || null, position: input.position || null, deadline_hours: input.deadlineHours || null,
    // A program step takes its program's level in the database.
    level: input.level || 1,
    voice_answer: input.voiceAnswer === true,
  } });
  return result.error ? { error: result.error } : { data: result.data as Record<string, unknown> };
}

export async function patchTask(id: string, input: TaskInput, actor?: TaskViewer) {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { unavailable: true as const };
  const current = await supabase.from("tasks").select("id,team_id,publisher_id,program_id,interactive_kind,publication_type").eq("id", id).maybeSingle();
  if (current.error || !current.data) return { forbidden: true as const };
  const canEdit = actor?.role === "ceo" || (Boolean(actor?.teamId) && current.data.team_id === actor?.teamId && (actor?.role === "admin" || (actor?.canPublishTasks === true && current.data.publisher_id === actor.id)));
  if (!canEdit) return { forbidden: true as const };
  const gameStep = Boolean(current.data.interactive_kind && current.data.publication_type === "sequential");
  if (gameStep && Object.keys(input).some((key) => key !== "isActive")) return { validationError: "Игру в программе можно только скрыть, переставить или удалить." };
  if (current.data.interactive_kind && !gameStep) return { validationError: "Готовую игру нельзя изменять как обычное задание. Используйте каталог готовых заданий." };
  if (input.isPinned !== undefined && current.data.program_id) return { validationError: "Закрепляйте программу целиком." };
  if (input.level !== undefined && current.data.program_id) return { validationError: "Уровень шага задаётся программой." };
  if (levelHasOnlyPrograms(input.level as number | undefined)) return { validationError: "На уровне 2 и выше только программы: добавьте задание шагом программы." };
  const patch: Record<string, unknown> = {};
  if (typeof input.title === "string") patch.title = input.title.trim();
  if (typeof input.description === "string") patch.description = input.description.trim();
  if (input.maxPoints !== undefined) {
    if (!validMiles(Number(input.maxPoints))) return { validationError: "Некорректное количество миль." };
    patch.max_points = Number(input.maxPoints);
  }
  if (input.deadlineAt !== undefined) patch.deadline_at = input.deadlineAt || null;
  if (input.isActive !== undefined) patch.is_active = Boolean(input.isActive);
  if (input.isPinned !== undefined) patch.is_pinned = input.isPinned;
  if (input.deadlineHours !== undefined) patch.deadline_hours = input.deadlineHours;
  if (input.resourceUrl !== undefined) patch.resource_url = input.resourceUrl || null;
  if (input.level !== undefined) patch.level = Number(input.level);
  if (input.voiceAnswer !== undefined) patch.voice_answer = input.voiceAnswer === true;
  let query = supabase.from("tasks").update(patch).eq("id", id);
  if (actor?.role !== "ceo" && actor?.teamId) query = query.eq("team_id", actor.teamId);
  const result = await query.select().single();
  return result.error ? { error: result.error } : { data: result.data };
}

/** Deletes the task and writes «task.delete» to the journal in one transaction (app_task_delete_audited); files go after. */
export async function deleteTask(id: string, actor?: TaskViewer) {
  const supabase = getSupabaseAdmin();
  if (!supabase) return { unavailable: true as const };
  const current = await supabase.from("tasks").select("id,team_id,publisher_id,interactive_kind,publication_type").eq("id", id).maybeSingle();
  if (current.error || !current.data) return { forbidden: true as const };
  const canDelete = actor?.role === "ceo" || (Boolean(actor?.teamId) && current.data.team_id === actor?.teamId && (actor?.role === "admin" || (actor?.canPublishTasks === true && current.data.publisher_id === actor.id)));
  if (!canDelete) return { forbidden: true as const };
  if (current.data.interactive_kind && current.data.publication_type !== "sequential") return { validationError: "Используйте «Убрать из заданий» в каталоге: это сохраняет игру, результаты и мили." };
  const attachments = await supabase.from("task_attachments").select("storage_path").eq("task_id", id);
  if (attachments.error) return { error: attachments.error };
  if (!actor) return { forbidden: true as const };
  const result = await supabase.rpc("app_task_delete_audited", { p_actor: auditActor(actor), p_task: id, p_team: actor.role !== "ceo" && actor.teamId ? actor.teamId : null });
  if (result.error) return { error: result.error };
  // Nothing was deleted (someone else did it a moment earlier): no «deleted» answer and no file removal.
  if (!deletedByDatabase(result.data)) return { notFound: true as const };
  const cleanup = await removeAttachmentPaths((attachments.data || []).map((row) => String(row.storage_path)));
  return { data: true, storageCleanupWarning: cleanup.warning };
}
