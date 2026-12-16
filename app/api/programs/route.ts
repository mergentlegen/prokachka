import { listPrograms, postProgram } from "@/backend/controllers/programs.controller";
import { enforceRequestSecurity } from "@/backend/http/security";
import { route } from "@/backend/http/route";
export const GET = route(async function GET(request: Request) { return listPrograms(request); });
export const POST = route(async function POST(request: Request) {
  const blocked = enforceRequestSecurity(request, "programs-create", { max: 20, windowMs: 60_000 });
  if (blocked) return blocked;
  return postProgram(request);
});
