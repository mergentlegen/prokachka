import { getCeoJournal } from "@/backend/controllers/ceo-journal.controller";
import { route } from "@/backend/http/route";

export const GET = route(async function GET(request: Request) {
  return getCeoJournal(request);
});
