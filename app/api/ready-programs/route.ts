import { listReadyPrograms, postReadyProgram } from "@/backend/controllers/ready-programs.controller";
import { enforceRequestSecurity } from "@/backend/http/security";
import { route } from "@/backend/http/route";

export const GET = route(async function GET(request: Request) {
  return listReadyPrograms(request);
});

export const POST = route(async function POST(request: Request) {
  const blocked = enforceRequestSecurity(request, "ready-programs-publish", { max: 10, windowMs: 60_000 });
  if (blocked) return blocked;
  return postReadyProgram(request);
});
