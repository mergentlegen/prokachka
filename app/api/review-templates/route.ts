import { listReviewTemplates, saveReviewTemplates } from "@/backend/controllers/review-templates.controller";
import { enforceRequestSecurity } from "@/backend/http/security";
import { route } from "@/backend/http/route";

export const GET = route(async function GET(request: Request) {
  return listReviewTemplates(request);
});

export const PUT = route(async function PUT(request: Request) {
  const blocked = enforceRequestSecurity(request, "review-templates-update", { max: 30, windowMs: 60_000 });
  if (blocked) return blocked;
  return saveReviewTemplates(request);
});
