import { readLimitedJson, requestBodyFailure } from "@/backend/http/request-body";
import { getCurrentUser as currentUser } from "@/backend/http/current-user";
import { databaseFailure, failure, ok } from "@/backend/http/api-response";
import { isUuid, parseExternalUrl } from "@/backend/http/security";
import { getMemberTaskFeed } from "@/backend/services/member-progress.service";
import { deleteTask as deleteTaskRecord, findTasks, insertTask, patchTask } from "@/backend/services/tasks.service";
import { listTaskAttachments } from "@/backend/services/task-attachments.service";
import { applyTaskFeedOrder } from "@/backend/services/task-feed-order.service";
import { validMiles } from "@/shared/domain/miles";
import { taskVideoSummaries } from "@/backend/services/task-videos.service";
import { taskQuizSummaries } from "@/backend/services/task-quizzes.service";
import { auditRecord, recordAudit } from "@/backend/services/audit-log.service";
import { parseLevel } from "@/shared/domain/levels";


function canPublish(user: Awaited<ReturnType<typeof currentUser>>) {
  return Boolean(user && (user.role === "ceo" || user.role === "admin" || user.canPublishTasks));
}

// Optional whole numbers the database stores as integers; anything else used to reach Postgres and fail there.
function optionalInteger(value: unknown, min: number, max: number) {
  return value === undefined || value === null || (Number.isInteger(value) && Number(value) >= min && Number(value) <= max);
}

function parseDeadline(value: unknown) {
  if (value === undefined || value === null || value === "") return { value: null as string | null };
  if (typeof value !== "string") return { error: "Дедлайн указан некорректно." };
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return { error: "Дедлайн указан некорректно." };
  return { value: new Date(timestamp).toISOString() };
}

export async function listTasks(request: Request) {
  const user = await currentUser(request);
  if (!user) return failure("Сначала войдите в аккаунт.", 401);
  const params = new URL(request.url).searchParams;
  const memberView = params.get("view") === "member";
  const requestedLevel = params.has("level") ? parseLevel(params.get("level")) : undefined;
  if (requestedLevel === null) return failure("Некорректный уровень.", 400);
  if (user.role === "member" && (memberView || (!user.canReview && !user.canPublishTasks))) {
    const teamId = user.teamId;
    if (!teamId) return ok({ tasks: [] });
    const result = await getMemberTaskFeed(user.id, teamId, user.teamJoinedAt, requestedLevel);
    if ("unavailable" in result) return failure("База данных не настроена.", 503);
    if ("error" in result) return failure("Не удалось загрузить задания.");
    return withTaskDetails(result.data, user, false, { programs: "programs" in result ? result.programs : [], level: "level" in result ? result.level : 1, viewLevel: "viewLevel" in result ? result.viewLevel : 1,
      ...("nextLevel" in result && result.nextLevel ? { nextLevel: result.nextLevel } : {}) }, "passed" in result ? result.passed : []);
  }
  if ((user.role === "admin" || user.role === "member") && !user.teamId) return ok({ tasks: [] });
  const result = await findTasks(user.role === "ceo" ? undefined : user.teamId, user);
  if ("unavailable" in result) return failure("База данных не настроена.", 503);
  if ("error" in result) return failure("Не удалось загрузить задания.");
  return withTaskDetails(result.data, user, true);
}

// The database is far away (each request is a round trip), so everything that only needs the task ids
// — files, the feed order, video and questions — is asked for at once rather than one after another.
async function withTaskDetails(rows: Record<string, unknown>[], user: NonNullable<Awaited<ReturnType<typeof currentUser>>>, manager: boolean, extra: Record<string, unknown> = {}, passed: Record<string, unknown>[] = []) {
  // Passed program steps get their files, video and test in the same round trip as the feed.
  const ids = [...rows, ...passed].map((task) => String(task.id));
  const [attachments, ordered, videos, quizzes] = await Promise.all([
    listTaskAttachments(ids), applyTaskFeedOrder(rows, user, manager), taskVideoSummaries(ids, manager), taskQuizSummaries(ids),
  ]);
  if ("unavailable" in attachments) return failure("База данных не настроена.", 503);
  if ("error" in attachments) return failure("Не удалось загрузить вложения заданий.");
  if (!ordered.data) return failure("Не удалось загрузить порядок заданий.", 503);
  // Tasks without their video or test would look like tasks that have none: the page keeps what it showed before.
  if (!videos || !quizzes) return failure("Не удалось загрузить видео и тесты заданий. Попробуйте ещё раз через минуту.", 503);
  const details = (task: Record<string, unknown>) => ({ ...task, attachments: attachments.data.get(String(task.id)) || [], video: videos.get(String(task.id)), quiz: quizzes.get(String(task.id)) });
  return ok({ tasks: ordered.data.map(details), ...extra, ...(passed.length ? { passedTasks: passed.map(details) } : {}) });
}

export async function createTask(request: Request) {
  const user = await currentUser(request);
  if (!user) return failure("Недостаточно прав.", 401);
  if (!canPublish(user)) return failure("Недостаточно прав для публикации заданий.", 403);
  try {
    const body = await readLimitedJson(request);
    if (typeof body.title !== "string" || typeof body.description !== "string" || body.title.trim().length < 2 || body.description.trim().length < 2) return failure("Заполните название и описание.", 400);
    if (body.title.trim().length > 160 || body.description.trim().length > 5000) return failure("Название или описание слишком длинные.", 400);
    const deadline = parseDeadline(body.deadlineAt);
    if (deadline.error) return failure(deadline.error, 400);
    const resourceUrl = parseExternalUrl(body.resourceUrl);
    if ("error" in resourceUrl) return failure(resourceUrl.error, 400);
    const teamId = user.role === "ceo" ? typeof body.teamId === "string" ? body.teamId : undefined : user.teamId;
    if (teamId && !isUuid(teamId)) return failure("Некорректная команда.", 400);
    if (body.maxPoints !== undefined && !validMiles(Number(body.maxPoints))) return failure("Некорректное количество миль.", 400);
    if (body.isActive !== undefined && typeof body.isActive !== "boolean") return failure("Некорректный статус задания.", 400);
    if (body.publicationType !== undefined && !["evergreen", "fixed", "sequential"].includes(body.publicationType)) return failure("Некорректный тип публикации.", 400);
    const level = body.level === undefined ? 1 : parseLevel(body.level);
    if (!level) return failure("Уровень может быть от 1 до 3.", 400);
    if (body.voiceAnswer !== undefined && typeof body.voiceAnswer !== "boolean") return failure("Некорректный способ ответа.", 400);
    if (body.programId !== undefined && body.programId !== null && !isUuid(body.programId)) return failure("Некорректная программа.", 400);
    if (!optionalInteger(body.position, 1, 10_000)) return failure("Некорректный номер шага.", 400);
    if (!optionalInteger(body.deadlineHours, 1, 720)) return failure("Срок шага может быть от 1 до 720 часов.", 400);
    const result = await insertTask({ level, voiceAnswer: body.voiceAnswer === true,
      title: body.title.trim(), description: body.description.trim(), maxPoints: body.maxPoints, deadlineAt: deadline.value,
      isActive: body.isActive, teamId, publicationType: body.publicationType, programId: body.programId,
      position: body.position, deadlineHours: body.deadlineHours, resourceUrl: resourceUrl.value,
      publisherId: user.id === "ceo" ? undefined : user.id,
      audienceRootId: user.role === "member" ? user.id : null,
    });
    if ("unavailable" in result) return failure("База данных не настроена.", 503);
    if ("forbidden" in result) return failure("Нельзя добавить задание в чужую программу.", 403);
    if ("validationError" in result) return failure(result.validationError || "Выберите команду.", 400);
    if (result.error) return databaseFailure(result.error, "Не удалось создать задание.");
    await recordAudit(user, { action: "task.create", targetId: String(result.data?.id || ""), targetLabel: body.title.trim(), teamId: teamId || null, details: { miles: Number(result.data?.max_points ?? body.maxPoints ?? 0), ...(body.publicationType === "sequential" ? { programStep: true } : {}) } });
    return ok({ task: result.data }, 201);
  } catch (error) { return requestBodyFailure(error) || failure("Некорректные данные.", 400); }
}

export async function updateTask(request: Request, id: string) {
  const user = await currentUser(request);
  if (!isUuid(id)) return failure("Некорректное задание.", 400);
  if (!user) return failure("Недостаточно прав.", 401);
  if (!canPublish(user)) return failure("Недостаточно прав для изменения заданий.", 403);
  try {
    const body = await readLimitedJson(request);
    if (body.title !== undefined && (typeof body.title !== "string" || body.title.trim().length < 2 || body.title.trim().length > 160)) return failure("Название задания должно быть от 2 до 160 символов.", 400);
    if (body.description !== undefined && (typeof body.description !== "string" || body.description.trim().length < 2 || body.description.trim().length > 5000)) return failure("Описание задания должно быть от 2 до 5000 символов.", 400);
    if (body.maxPoints !== undefined && !validMiles(Number(body.maxPoints))) return failure("Некорректное количество миль.", 400);
    if (body.isActive !== undefined && typeof body.isActive !== "boolean") return failure("Некорректный статус задания.", 400);
    if (body.isPinned !== undefined && typeof body.isPinned !== "boolean") return failure("Некорректный статус закрепления.", 400);
    if (body.level !== undefined && !parseLevel(body.level)) return failure("Уровень может быть от 1 до 3.", 400);
    if (body.voiceAnswer !== undefined && typeof body.voiceAnswer !== "boolean") return failure("Некорректный способ ответа.", 400);
    if (!optionalInteger(body.deadlineHours, 1, 720)) return failure("Срок шага может быть от 1 до 720 часов.", 400);
    const deadline = Object.prototype.hasOwnProperty.call(body, "deadlineAt") ? parseDeadline(body.deadlineAt) : { value: undefined as string | null | undefined };
    if ("error" in deadline) return failure(deadline.error, 400);
    const resourceUrl = Object.prototype.hasOwnProperty.call(body, "resourceUrl") ? parseExternalUrl(body.resourceUrl) : { value: undefined as string | null | undefined };
    if ("error" in resourceUrl) return failure(resourceUrl.error, 400);
    const input: Record<string, unknown> = { ...body };
    if (Object.prototype.hasOwnProperty.call(body, "deadlineAt")) input.deadlineAt = deadline.value;
    if (Object.prototype.hasOwnProperty.call(body, "resourceUrl")) input.resourceUrl = resourceUrl.value;
    const result = await patchTask(id, input, user);
    if ("unavailable" in result) return failure("База данных не настроена.", 503);
    if ("forbidden" in result) return failure("У вас нет доступа к этому заданию.", 403);
    if ("validationError" in result) return failure(result.validationError || "Некорректное изменение задания.", 400);
    if (result.error) return databaseFailure(result.error, "Не удалось обновить задание.");
    return ok({ task: result.data });
  } catch (error) { return requestBodyFailure(error) || failure("Некорректные данные.", 400); }
}

export async function deleteTask(request: Request, id: string) {
  const user = await currentUser(request);
  if (!isUuid(id)) return failure("Некорректное задание.", 400);
  if (!user) return failure("Недостаточно прав.", 401);
  if (!canPublish(user)) return failure("Недостаточно прав для удаления заданий.", 403);
  if (user.role !== "ceo" && !user.teamId) return failure("За пользователем не закреплена команда.", 403);
  const before = await auditRecord("tasks", id);
  const result = await deleteTaskRecord(id, user);
  if ("unavailable" in result) return failure("База данных не настроена.", 503);
  if ("forbidden" in result) return failure("У вас нет доступа к этому заданию.", 403);
  if ("validationError" in result) return failure(result.validationError || "Используйте каталог готовых заданий.", 409);
  if (result.error) return failure("Не удалось удалить задание.");
  await recordAudit(user, { action: "task.delete", targetId: id, targetLabel: before?.label, teamId: before?.teamId });
  return ok({ storageCleanupWarning: result.storageCleanupWarning });
}
