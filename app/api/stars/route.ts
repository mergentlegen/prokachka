import { createStarAward, listStars } from "@/backend/controllers/stars.controller";
import { enforceRequestSecurity } from "@/backend/http/security";
import { route } from "@/backend/http/route";

export const GET = route(async function GET(request: Request) {
  return listStars(request);
});

export const POST = route(async function POST(request: Request) {
  const blocked = enforceRequestSecurity(request, "stars-create", { max: 60, windowMs: 60_000, maxBodyBytes: 16 * 1024 });
  if (blocked) return blocked;
  return createStarAward(request);
});
