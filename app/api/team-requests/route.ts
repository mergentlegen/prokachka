import { createTeamRequest, listTeamRequests } from "@/backend/controllers/team-requests.controller";
import { enforceRequestSecurity } from "@/backend/http/security";
import { route } from "@/backend/http/route";

export const GET = route(async function GET(request: Request) { return listTeamRequests(request); });
export const POST = route(async function POST(request: Request) {
  const blocked = enforceRequestSecurity(request, "team-requests-create", { max: 10, windowMs: 10 * 60_000 });
  if (blocked) return blocked;
  return createTeamRequest(request);
});