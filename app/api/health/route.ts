// Liveness/version probe. Does not query Supabase or expose configuration.
import { route } from "@/backend/http/route";
export const dynamic = "force-dynamic";

export const GET = route(function GET() {
  return Response.json(
    { status: "ok", release: process.env.PROKACHKA_RELEASE_ID || "development" },
    { headers: { "Cache-Control": "no-store" } },
  );
});
