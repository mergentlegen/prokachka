import { createTask, listTasks } from "@/backend/controllers/tasks.controller";
import { enforceRequestSecurity } from "@/backend/http/security";
import { route } from "@/backend/http/route";

export const GET = route(async function GET(request: Request) { return listTasks(request); });
export const POST = route(async function POST(request: Request) {
  const blocked = enforceRequestSecurity(request, "tasks-create", { max: 60, windowMs: 60_000 });
  if (blocked) return blocked;
  return createTask(request);
});