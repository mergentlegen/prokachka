import { deleteTeamController, updateTeamController } from "@/backend/controllers/teams.controller";
import { enforceRequestSecurity } from "@/backend/http/security";
import { route } from "@/backend/http/route";

type Context = { params: Promise<{ id: string }> };

export const PATCH = route(async function PATCH(request: Request, context: Context) {
  const blocked = enforceRequestSecurity(request, "teams-update", { max: 30, windowMs: 60_000 });
  if (blocked) return blocked;
  return updateTeamController(request, (await context.params).id);
});
export const DELETE = route(async function DELETE(request: Request, context: Context) {
  const blocked = enforceRequestSecurity(request, "teams-delete", { max: 20, windowMs: 60_000 });
  if (blocked) return blocked;
  return deleteTeamController(request, (await context.params).id);
});