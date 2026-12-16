import { confirmEmail } from "@/backend/controllers/auth.controller";
import { withAuthCookie } from "@/backend/http/auth-response";
import { enforceRequestSecurity } from "@/backend/http/security";
import { route } from "@/backend/http/route";

export const POST = route(async function POST(request: Request) {
  const blocked = enforceRequestSecurity(request, "auth-verify-email", { max: 120, windowMs: 10 * 60_000, maxBodyBytes: 4096 });
  if (blocked) return blocked;
  return withAuthCookie(await confirmEmail(request));
});
