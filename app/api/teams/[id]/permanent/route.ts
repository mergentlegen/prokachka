import { permanentlyDeleteTeamController } from "@/backend/controllers/teams.controller";
import { enforceRequestSecurity } from "@/backend/http/security";
import { route } from "@/backend/http/route";

type Context = { params: Promise<{ id: string }> };

export const DELETE = route(async function DELETE(request: Request, context: Context) {
  const blocked = enforceRequestSecurity(request, "teams-permanent-delete", { max: 10, windowMs: 60_000 });
  if (blocked) return blocked;
  return permanentlyDeleteTeamController(request, (await context.params).id);
});
