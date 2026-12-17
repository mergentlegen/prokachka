import { createClient } from "@supabase/supabase-js";
import WebSocket from "ws";
import type { WebSocketLikeConstructor } from "@supabase/realtime-js";
import { serverEnv } from "@/backend/config/env";
import { DATABASE_TIMEOUT_MS, STORAGE_TIMEOUT_MS, timedFetch, withOneRetryLayer } from "@/backend/infrastructure/supabase/timed-fetch";

export function getSupabaseAdmin() {
  if (!serverEnv.supabaseUrl || !serverEnv.supabaseServiceRoleKey) return null;
  return withOneRetryLayer(createClient(serverEnv.supabaseUrl, serverEnv.supabaseServiceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    realtime: { transport: WebSocket as unknown as WebSocketLikeConstructor },
    global: { fetch: timedFetch(DATABASE_TIMEOUT_MS, STORAGE_TIMEOUT_MS) },
  }));
}
