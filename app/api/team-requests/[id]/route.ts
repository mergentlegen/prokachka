import { reviewTeamRequest } from "@/backend/controllers/team-requests.controller";
import { enforceRequestSecurity } from "@/backend/http/security";
import { route } from "@/backend/http/route";

type Context = { params: Promise<{ id: string }> };

export const PATCH = route(async function PATCH(request: Request, context: Context) {
  const blocked = enforceRequestSecurity(request, "team-requests-review", { max: 60, windowMs: 60_000 });
  if (blocked) return blocked;
  return reviewTeamRequest(request, (await context.params).id);
});