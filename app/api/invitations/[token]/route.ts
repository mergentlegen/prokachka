import { previewInvitation } from "@/backend/controllers/invitation-preview.controller";
import { enforceRequestSecurity } from "@/backend/http/security";
import { route } from "@/backend/http/route";

type Context = { params: Promise<{ token: string }> };
export const GET = route(async function GET(request: Request, context: Context) {
  const blocked = enforceRequestSecurity(request, "invitation-preview", { max: 30, windowMs: 60_000 });
  if (blocked) return blocked;
  return previewInvitation((await context.params).token);
});
