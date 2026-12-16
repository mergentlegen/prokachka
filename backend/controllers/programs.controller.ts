import { readLimitedJson, requestBodyFailure } from "@/backend/http/request-body";
import { parseLevel } from "@/shared/domain/levels";
import { validMiles } from "@/shared/domain/miles";
import { getCurrentUser as currentUser } from "@/backend/http/current-user";
import { failure, ok } from "@/backend/http/api-response";
import { isUuid, parseExternalUrl } from "@/backend/http/security";
import { createProgram, deleteProgram, findPrograms, saveProgramOrder, updateProgram } from "@/backend/services/programs.service";
import { findProgramHistory } from "@/backend/services/program-history.service";
import { packProgramHistory } from "@/shared/domain/history";
import { auditRecord, recordAudit } from "@/backend/services/audit-log.service";

function validText(value: unknown, max: number) { return typeof value === "string" && value.trim().length >= 2 && value.trim().length <= max; }


function canMentor(user: Awaited<ReturnType<typeof currentUser>>) {
  return Boolean(user && (user.role === "ceo" || user.role === "admin" || user.canReview || user.canPublishTasks));
}

function canPublish(user: Awaited<ReturnType<typeof currentUser>>) {
  return Boolean(user && (user.role === "ceo" || user.role === "admin" || user.canPublishTasks));
}

export async function listPrograms(request: Request) {
  const user = await currentUser(request);
  if (!user || !canMentor(user)) return failure("Недостаточно прав.", user ? 403 : 401);
  if ((user.role === "admin" || user.role === "member") && !user.teamId) return ok({ programs: [] });
  const result = await findPrograms(user.role === "ceo" ? undefined : user.teamId, user);
  if ("unavailable" in result) return failure("База данных не настроена.", 503);
  if ("error" in result) return failure("Не удалось загрузить программы.");
  return ok({ programs: result.data });
}

export async function listProgramHistory(request: Request) {
  const user = await currentUser(request);
  if (!user || !canMentor(user)) return failure("Insufficient permissions.", user ? 403 : 401);
  if ((user.role === "admin" || user.role === "member") && !user.teamId) return ok({ programs: [] });
  const result = await findProgramHistory(user.teamId || "", user);
  if ("unavailable" in result) return failure("База данных не настроена.", 503);
  if (result.error) return failure("Не удалось загрузить историю программ.");
  // Pages from this release ask for the compact form (see packProgramHistory); a page opened before it gets the full one.
  if (new URL(request.url).searchParams.get("packed") === "1") return ok({ packed: packProgramHistory(result.data || []) });
  return ok({ programs: result.data });
}

export async function postProgram(request: Request) {
  const user = await currentUser(request);
  if (!user || !canPublish(user)) return failure("Недостаточно прав.", user ? 403 : 401);
  try {
    const body = await readLimitedJson(request);
    if (!validText(body.title, 160)) return failure("Укажите название программы.", 400);
    const deadlineHours = Number(body.deadlineHours);
    if (!Number.isInteger(deadlineHours) || deadlineHours < 1 || deadlineHours > 720) return failure("Интервал должен быть от 1 до 720 часов.", 400);
    if (!Array.isArray(body.tasks) || body.tasks.length < 1 || body.tasks.length > 100) return failure("Добавьте от 1 до 100 шагов.", 400);
    const tasks: Array<{ title: string; description: string; maxPoints: number; resourceUrl?: string | null }> = [];
    for (const task of body.tasks as Record<string, unknown>[]) {
      const resourceUrl = parseExternalUrl(task.resourceUrl);
      if ("error" in resourceUrl) return failure(resourceUrl.error, 400);
      tasks.push({
        title: String(task.title || "").trim(), description: String(task.description || "").trim(),
        maxPoints: Number(task.maxPoints), resourceUrl: resourceUrl.value,
      });
    }
    if (tasks.some((task: { title: string; description: string; maxPoints: number }) => !validText(task.title, 160) || !validText(task.description, 5000) || !validMiles(task.maxPoints))) {
      return failure("Проверьте названия, описания и мили всех шагов.", 400);
    }
    const teamId = user.role === "ceo" ? typeof body.teamId === "string" ? body.teamId : undefined : user.teamId;
    if (!teamId || !isUuid(teamId)) return failure("Программа должна быть привязана к команде.", 400);
    const level = body.level === undefined ? 1 : parseLevel(body.level);
    if (!level) return failure("Уровень может быть от 1 до 3.", 400);
    const result = await createProgram({ teamId, title: body.title.trim(), deadlineHours, tasks, publisherId: user.id === "ceo" ? undefined : user.id, audienceRootId: user.role === "member" ? user.id : null, level });
    if ("unavailable" in result) return failure("База данных не настроена.", 503);
    if (result.error) return failure("Не удалось создать программу.");
    await recordAudit(user, { action: "program.create", targetId: String(result.data.program?.id || ""), targetLabel: body.title.trim(), teamId, details: { steps: tasks.length } });
    return ok({ program: result.data.program, tasks: result.data.tasks }, 201);
  } catch (error) { return requestBodyFailure(error) || failure("Некорректные данные.", 400); }
}

export async function patchProgram(request: Request, id: string) {
  const user = await currentUser(request);
  if (!user || !canPublish(user)) return failure("Недостаточно прав.", user ? 403 : 401);
  if (!isUuid(id)) return failure("Некорректная программа.", 400);
  try {
    const body = await readLimitedJson(request);
    if (body.title !== undefined && !validText(body.title, 160)) return failure("Некорректное название.", 400);
    if (body.deadlineHours !== undefined && (!Number.isInteger(Number(body.deadlineHours)) || Number(body.deadlineHours) < 1 || Number(body.deadlineHours) > 720)) return failure("Интервал должен быть от 1 до 720 часов.", 400);
    if (body.isActive !== undefined && typeof body.isActive !== "boolean") return failure("Некорректный статус.", 400);
    if (body.isPinned !== undefined && typeof body.isPinned !== "boolean") return failure("Некорректный статус закрепления.", 400);
    if (body.level !== undefined && !parseLevel(body.level)) return failure("Уровень может быть от 1 до 3.", 400);
    const before = body.title !== undefined ? await auditRecord("task_programs", id) : null;
    const result = await updateProgram(id, { title: body.title, deadlineHours: body.deadlineHours === undefined ? undefined : Number(body.deadlineHours), isActive: body.isActive, isPinned: body.isPinned, level: body.level === undefined ? undefined : parseLevel(body.level) ?? undefined }, user);
    if ("unavailable" in result) return failure("База данных не настроена.", 503);
    if ("forbidden" in result) return failure("У вас нет доступа к этой программе.", 403);
    if ("validationError" in result) return failure(String(result.validationError), 400);
    if (result.error) return failure("Не удалось обновить программу.");
    const title = typeof result.data?.title === "string" ? result.data.title : undefined;
    if (before && title && before.label !== title) await recordAudit(user, { action: "program.rename", targetId: id, targetLabel: title, teamId: before.teamId, details: { name: [before.label, title] } });
    return ok({ program: result.data });
  } catch (error) { return requestBodyFailure(error) || failure("Некорректные данные.", 400); }
}

// The team leader's order of programs: the whole list, hidden ones and every level included.
export async function putProgramOrder(request: Request) {
  const user = await currentUser(request);
  if (!user) return failure("Сначала войдите в аккаунт.", 401);
  if (user.role !== "admin" || !user.teamId) return failure("Порядок программ меняет руководитель команды.", 403);
  try {
    const body = await readLimitedJson(request);
    const ids = Array.isArray(body.programIds) ? body.programIds : null;
    if (!ids || ids.length < 1 || ids.length > 500 || !ids.every(isUuid)) return failure("Некорректный порядок программ.", 400);
    const result = await saveProgramOrder(user.id, ids as string[]);
    if ("unavailable" in result) return failure("База данных не настроена.", 503);
    if ("forbidden" in result) return failure("Порядок программ меняет руководитель команды.", 403);
    if ("validationError" in result) return failure(String(result.validationError), 409);
    if ("error" in result) return failure("Не удалось сохранить порядок.", 503);
    return ok({ saved: true });
  } catch (error) { return requestBodyFailure(error) || failure("Некорректные данные.", 400); }
}

export async function deleteProgramController(request: Request, id: string) {
  const user = await currentUser(request);
  if (!user || !canPublish(user)) return failure("Недостаточно прав.", user ? 403 : 401);
  if (!isUuid(id)) return failure("Некорректная программа.", 400);
  if (user.role !== "ceo" && !user.teamId) return failure("За пользователем не закреплена команда.", 403);
  const before = await auditRecord("task_programs", id);
  const result = await deleteProgram(id, user);
  if ("unavailable" in result) return failure("База данных не настроена.", 503);
  if ("forbidden" in result) return failure("У вас нет доступа к этой программе.", 403);
  if ("validationError" in result) return failure(result.validationError || "Используйте каталог готовых заданий.", 409);
  if (result.error) return failure("Не удалось удалить программу.");
  await recordAudit(user, { action: "program.delete", targetId: id, targetLabel: before?.label, teamId: before?.teamId });
  return ok({ storageCleanupWarning: result.storageCleanupWarning });
}
