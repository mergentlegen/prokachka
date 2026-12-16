import { readLimitedJson, requestBodyFailure } from "@/backend/http/request-body";
import { hasRole } from "@/backend/http/auth-guard";
import { failure, ok } from "@/backend/http/api-response";
import { isUuid } from "@/backend/http/security";
import { createTeam, deleteTeam, findTeams, removeTeam, updateTeam } from "@/backend/services/teams.service";
import { getCurrentUser } from "@/backend/http/current-user";

export async function listTeams(request: Request) {
  const user = await getCurrentUser(request);
  if (!user) return failure("Сначала войдите в аккаунт.", 401);
  const result = await findTeams(user.role === "ceo");
  if ("unavailable" in result) return failure("База данных не настроена.", 503);
  if (result.error) return failure("Не удалось загрузить команды.");
  return ok({ teams: result.data });
}

export async function createTeamController(request: Request) {
  const user = await getCurrentUser(request);
  if (!user || !hasRole(user, ["ceo"])) return failure("Недостаточно прав.", user ? 403 : 401);
  try {
    const body = await readLimitedJson(request);
    if (typeof body.name !== "string" || body.name.trim().length < 2 || body.name.trim().length > 100) return failure("Название команды должно быть от 2 до 100 символов.", 400);
    if (typeof body.description === "string" && body.description.length > 1000) return failure("Описание команды слишком длинное.", 400);
    if (body.isActive !== undefined && typeof body.isActive !== "boolean") return failure("Некорректный статус команды.", 400);
    const result = await createTeam(user, { name: body.name, description: typeof body.description === "string" ? body.description : "", isActive: body.isActive });
    if ("unavailable" in result) return failure("База данных не настроена.", 503);
    if (result.error) return failure("Не удалось создать команду.");
    return ok({ team: result.data }, 201);
  } catch (error) { return requestBodyFailure(error) || failure("Некорректные данные.", 400); }
}

export async function updateTeamController(request: Request, id: string) {
  const user = await getCurrentUser(request);
  if (!isUuid(id)) return failure("Некорректная команда.", 400);
  if (!user || !hasRole(user, ["ceo"])) return failure("Недостаточно прав.", user ? 403 : 401);
  try {
    const body = await readLimitedJson(request);
    if (body.name !== undefined && (typeof body.name !== "string" || body.name.trim().length < 2 || body.name.trim().length > 100)) return failure("Название команды должно быть от 2 до 100 символов.", 400);
    if (body.description !== undefined && (typeof body.description !== "string" || body.description.length > 1000)) return failure("Описание команды слишком длинное.", 400);
    if (body.isActive !== undefined && typeof body.isActive !== "boolean") return failure("Некорректный статус команды.", 400);
    const result = await updateTeam(user, id, body);
    if ("unavailable" in result) return failure("База данных не настроена.", 503);
    if (result.error) return failure("Не удалось изменить команду.");
    return ok({ team: result.data });
  } catch (error) { return requestBodyFailure(error) || failure("Некорректные данные.", 400); }
}

export async function deleteTeamController(request: Request, id: string) {
  const user = await getCurrentUser(request);
  if (!isUuid(id)) return failure("Некорректная команда.", 400);
  if (!user || !hasRole(user, ["ceo"])) return failure("Недостаточно прав.", user ? 403 : 401);
  const result = await removeTeam(user, id);
  if ("unavailable" in result) return failure("База данных не настроена.", 503);
  if (result.error) return failure("Не удалось деактивировать команду.");
  return ok({});
}

export async function permanentlyDeleteTeamController(request: Request, id: string) {
  const user = await getCurrentUser(request);
  if (!isUuid(id)) return failure("Некорректная команда.", 400);
  if (!user || !hasRole(user, ["ceo"])) return failure("Недостаточно прав.", user ? 403 : 401);
  // The database writes «team.delete» to the journal in the same transaction as the deletion.
  const result = await deleteTeam(user, id);
  if ("unavailable" in result) return failure("База данных не настроена.", 503);
  if (result.error) return failure("Не удалось удалить команду.");
  return ok({});
}
