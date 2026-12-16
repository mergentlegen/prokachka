import { listProgramHistory } from "@/backend/controllers/programs.controller";
import { route } from "@/backend/http/route";

export const GET = route(async function GET(request: Request) {
  return listProgramHistory(request);
});
