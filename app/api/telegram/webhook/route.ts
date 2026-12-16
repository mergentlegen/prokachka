import { receiveTelegramUpdate } from "@/backend/controllers/telegram.controller";
import { enforceRequestSecurity } from "@/backend/http/security";
import { route } from "@/backend/http/route";

export const POST = route(async function POST(request: Request) {
  const blocked = enforceRequestSecurity(request, "telegram-webhook", { max: 180, windowMs: 60_000, maxBodyBytes: 512 * 1024, skipOrigin: true });
  if (blocked) return blocked;
  return receiveTelegramUpdate(request);
});