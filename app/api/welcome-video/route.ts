import { readWelcomeVideo } from "@/backend/controllers/welcome-video.controller";
import { route } from "@/backend/http/route";
export const GET = route(readWelcomeVideo);
