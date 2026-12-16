import { createAnnouncement, listAnnouncements } from "@/backend/controllers/announcements.controller";
import { enforceRequestSecurity } from "@/backend/http/security";
import { route } from "@/backend/http/route";

export const GET = route(async function GET(request: Request) {
  return listAnnouncements(request);
});

export const POST = route(async function POST(request: Request) {
  const blocked = enforceRequestSecurity(request, "announcements-create", {
    max: 60,
    windowMs: 60_000,
    maxBodyBytes: 20 * 1024 * 1024,
  });
  if (blocked) return blocked;
  return createAnnouncement(request);
});
