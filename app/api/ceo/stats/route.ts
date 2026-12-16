import { getCeoStats } from "@/backend/controllers/ceo-stats.controller";
import { route } from "@/backend/http/route";

export const GET = route(async function GET(request: Request) {
  return getCeoStats(request);
});
