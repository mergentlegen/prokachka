import { changePassword } from "@/backend/controllers/profile.controller";
import { enforceRequestSecurity } from "@/backend/http/security";
import { route } from "@/backend/http/route";

export const runtime = "nodejs";
export const POST = route(async function POST(request: Request) {
  const blocked = enforceRequestSecurity(request, "profile-password", { max: 10 });
  return blocked || changePassword(request);
});
