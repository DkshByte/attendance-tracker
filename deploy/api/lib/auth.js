import { createHash } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

export const AUTH_HELP = 'Connect through the Bunkr OAuth gate at /oauth, generate a personal bunkr_... key in "Connect AI (MCP)" in the web app, or send Authorization: Bearer <token> with your Supabase access token.';

export class ToolError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

export function checkResult(result, operation) {
  if (result.error) {
    const code = result.error.code === "PT429" ? "RATE_LIMITED" : "DATABASE_ERROR";
    throw new ToolError(code, `${operation} failed. No successful result can be reported.`, {
      database_code: result.error.code ?? null,
    });
  }
  return result.data;
}

export function tokenFrom(request) {
  const authorization = request.headers.get("authorization");
  if (authorization) return /^Bearer\s+(\S+)$/i.exec(authorization)?.[1] ?? null;
  return request.headers.get("x-api-key")?.trim() || new URL(request.url).searchParams.get("key") || null;
}

export async function authenticate(request) {
  const token = tokenFrom(request);
  if (!token) throw new ToolError("UNAUTHENTICATED", AUTH_HELP);
  const url = process.env.SUPABASE_URL || "https://jyhfhbkidggwvfjmrsxh.supabase.co";
  const anonKey = process.env.SUPABASE_ANON_KEY || "sb_publishable_8v8hGsWlqZOPRWcnGIZo8A_TnmaXQe-";
  const options = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
  if (!token.startsWith("bunkr_")) {
    const supabase = createClient(url, anonKey, {
      ...options, global: { headers: { Authorization: `Bearer ${token}` } },
    });
    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data.user?.id) throw new ToolError("UNAUTHENTICATED", AUTH_HELP);
    return { supabase, userId: data.user.id, mode: "jwt" };
  }
  const hash = createHash("sha256").update(token).digest("hex");
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (serviceKey) {
    const supabase = createClient(url, serviceKey, options);
    const lookup = await supabase.from("mcp_api_keys").select("user_id")
      .eq("key_hash", hash).is("revoked_at", null).maybeSingle();
    if (lookup.error) throw new ToolError("MCP_KEY_SETUP_REQUIRED", AUTH_HELP, { database_code: lookup.error.code ?? null });
    const key = lookup.data;
    if (!key?.user_id) throw new ToolError("UNAUTHENTICATED", AUTH_HELP);
    const touched = await supabase.from("mcp_api_keys").update({ last_used_at: new Date().toISOString() })
      .eq("key_hash", hash).eq("user_id", key.user_id).is("revoked_at", null).select("user_id").maybeSingle();
    if (touched.error || !touched.data) throw new ToolError("UNAUTHENTICATED", AUTH_HELP);
    return { supabase, userId: key.user_id, mode: "service" };
  }
  const supabase = createClient(url, anonKey, {
    ...options, global: { headers: { "x-bunkr-key-hash": hash } },
  });
  const { data, error } = await supabase.rpc("verify_mcp_api_key");
  if (error || typeof data !== "string") throw new ToolError("UNAUTHENTICATED", AUTH_HELP);
  return { supabase, userId: data, mode: "key_rpc" };
}
