import { feedbackList } from "@/backend/controllers/feedback.controller";
import { route } from "@/backend/http/route";
export const GET = route(feedbackList);
