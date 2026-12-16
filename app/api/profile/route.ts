import { getOwnProfile, updateOwnProfile } from "@/backend/controllers/profile.controller";
import { enforceRequestSecurity } from "@/backend/http/security";
import { route } from "@/backend/http/route";

export const runtime = "nodejs";
export const GET = route(async function GET(request: Request) {
  const blocked = enforceRequestSecurity(request, "profile-read", { max: 60 });
  return blocked || getOwnProfile(request);
});
export const PATCH = route(async function PATCH(request: Request) {
  const blocked = enforceRequestSecurity(request, "profile-update", { max: 20, maxBodyBytes: 768 * 1024 });
  return blocked || updateOwnProfile(request);
});
