import { createInvitation, listNetwork } from "@/backend/controllers/network.controller";
import { enforceRequestSecurity } from "@/backend/http/security";
import { route } from "@/backend/http/route";

export const GET = route(async function GET(request: Request) {
  return listNetwork(request);
});

export const POST = route(async function POST(request: Request) {
  const blocked = enforceRequestSecurity(request, "network-invitation", { max: 10, windowMs: 60 * 60_000 });
  if (blocked) return blocked;
  return createInvitation(request);
});
