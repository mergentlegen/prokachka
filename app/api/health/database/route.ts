import { enforceRequestSecurity } from "@/backend/http/security";
import { databaseReachable } from "@/backend/services/database-health.service";
import { route } from "@/backend/http/route";

// Readiness probe for the outside watcher: can the site reach its database right now? /api/health stays a liveness
// probe (the deploy waits for it, and a database blip must not stop a release). Says ok or not ok, nothing else.
export const dynamic = "force-dynamic";

export const GET = route(async function GET(request: Request) {
  const blocked = enforceRequestSecurity(request, "health-database", { max: 30, windowMs: 60_000 });
  if (blocked) return blocked;
  const ok = await databaseReachable();
  return Response.json({ status: ok ? "ok" : "unavailable" }, { status: ok ? 200 : 503, headers: { "Cache-Control": "no-store" } });
});
