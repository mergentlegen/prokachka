import { listPublicationHistory } from "@/backend/controllers/publication-history.controller";
import { route } from "@/backend/http/route";

export const GET = route(async function GET(request: Request) {
  return listPublicationHistory(request);
});
