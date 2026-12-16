import { deleteAnnouncement, updateAnnouncement } from "@/backend/controllers/announcements.controller";
import { enforceRequestSecurity } from "@/backend/http/security";
import { route } from "@/backend/http/route";

type Context = { params: Promise<{ id: string }> };

export const PATCH = route(async function PATCH(request: Request, context: Context) {
  const blocked = enforceRequestSecurity(request, "announcements-update", {
    max: 60,
    windowMs: 60_000,
    maxBodyBytes: 20 * 1024 * 1024,
  });
  if (blocked) return blocked;
  return updateAnnouncement(request, (await context.params).id);
});

export const DELETE = route(async function DELETE(request: Request, context: Context) {
  const blocked = enforceRequestSecurity(request, "announcements-delete", {
    max: 30,
    windowMs: 60_000,
  });
  if (blocked) return blocked;
  return deleteAnnouncement(request, (await context.params).id);
});
