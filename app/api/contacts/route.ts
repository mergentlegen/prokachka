import { listVisiblePhones } from "@/backend/controllers/profile.controller";
import { enforceRequestSecurity } from "@/backend/http/security";
import { route } from "@/backend/http/route";

export const GET = route(async function GET(request: Request) {
  const blocked = enforceRequestSecurity(request, "contacts-read", { max: 60 });
  return blocked || listVisiblePhones(request);
});
