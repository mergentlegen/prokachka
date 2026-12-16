import { telegramLinkStatus } from "@/backend/controllers/telegram.controller";
import { route } from "@/backend/http/route";

export const GET = route(async function GET(request: Request) {
  return telegramLinkStatus(request);
});
