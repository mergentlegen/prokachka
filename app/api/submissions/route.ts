import { createSubmission, listSubmissions } from "@/backend/controllers/submissions.controller";
import { enforceRequestSecurity } from "@/backend/http/security";
import { route } from "@/backend/http/route";

export const GET = route(async function GET(request: Request) { return listSubmissions(request); });
export const POST = route(async function POST(request: Request) {
  const blocked = enforceRequestSecurity(request, "submissions-create", { max: 30, windowMs: 60_000 });
  if (blocked) return blocked;
  return createSubmission(request);
});