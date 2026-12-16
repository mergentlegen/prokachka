import { listRanking } from "@/backend/controllers/ranking.controller";
import { route } from "@/backend/http/route";

export const GET = route(async function GET(request: Request) { return listRanking(request); });