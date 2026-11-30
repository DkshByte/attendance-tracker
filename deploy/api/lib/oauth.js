import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import { allowedRedirect, authorizationParams } from "../../oauth-policy.js";

export const oauthCors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, x-api-key, mcp-protocol-version",
  "Cache-Control": "no-store", Pragma: "no-cache" };

export function oauthJSON(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), { status, headers: { ...oauthCors, "Content-Type": "application/json", ...headers } });
}

export function publicConfig() {
  return { url: process.env.SUPABASE_URL || "https://jyhfhbkidggwvfjmrsxh.supabase.co",
    anonKey: process.env.SUPABASE_ANON_KEY || "sb_publishable_8v8hGsWlqZOPRWcnGIZo8A_TnmaXQe-" };
}

function client(token) {
  const config = publicConfig();
  return createClient(config.url, config.anonKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    ...(token ? { global: { headers: { Authorization: `Bearer ${token}` } } } : {}),
  });
}

export function oauthAction(request) {
  const url = new URL(request.url);
  const action = url.searchParams.get("oauth");
  if (action) return action;
  if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) return "resource";
  if (url.pathname === "/.well-known/oauth-authorization-server") return "discovery";
  if (url.pathname.startsWith("/api/oauth/")) return url.pathname.split("/").at(-1);
  return null;
}

function dbError(error) {
  const setup = ["42P01", "42883", "PGRST202", "PGRST205"].includes(error.code);
  return oauthJSON({ error: setup ? "temporarily_unavailable" : "invalid_grant",
    error_description: setup ? "AI connections are not available yet. Return to Bunkr and try again later." : "The code, client, redirect, or PKCE verifier is invalid, expired, or already used." }, setup ? 503 : 400);
}

async function payload(request) {
  const text = await request.text();
  if (text.length > 16384) throw new Error("Request too large");
  if (request.headers.get("content-type")?.includes("application/json")) return JSON.parse(text);
  const params = new URLSearchParams(text);
  if ([...params.keys()].some(key => params.getAll(key).length !== 1)) throw new Error("Duplicate parameters");
  return Object.fromEntries(params);
}

export async function handleOAuth(request) {
  const action = oauthAction(request);
  if (!action) return null;
  const url = new URL(request.url);
  const origin = url.origin;
  const resource = origin + "/api/mcp";
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: oauthCors });
  try {
    if (request.method === "GET") {
      if (action === "resource") return oauthJSON({ resource, authorization_servers: [origin],
        bearer_methods_supported: ["header"], scopes_supported: ["mcp"], resource_name: "Bunkr" });
      if (action === "discovery") return oauthJSON({ issuer: origin, authorization_endpoint: origin + "/oauth",
        token_endpoint: origin + "/api/oauth/token", registration_endpoint: origin + "/api/oauth/register",
        response_types_supported: ["code"], grant_types_supported: ["authorization_code"],
        token_endpoint_auth_methods_supported: ["none"], code_challenge_methods_supported: ["S256", "plain"], scopes_supported: ["mcp"] });
      if (action === "config") return oauthJSON({ supabase_url: origin, supabase_anon_key: publicConfig().anonKey });
      if (action === "client") {
        const args = authorizationParams(url.searchParams, resource);
        const { data, error } = await client().rpc("get_mcp_oauth_client", { p_client_id: args.client_id, p_redirect_uri: args.redirect_uri });
        if (error) return dbError(error);
        if (!data) return oauthJSON({ error: "invalid_client", error_description: "Register this OAuth client before connecting." }, 400);
        return oauthJSON(data);
      }
    }
    if (request.method === "POST") {
      const input = await payload(request);
      if (action === "register") {
        const parsed = z.object({ client_name: z.string().trim().min(1).max(80).default("AI client"),
          redirect_uris: z.array(z.string().max(2048).refine(allowedRedirect)).min(1).max(10),
          token_endpoint_auth_method: z.literal("none").optional(),
          grant_types: z.array(z.enum(["authorization_code", "refresh_token"])).refine(types => types.includes("authorization_code")).optional(), response_types: z.array(z.literal("code")).optional(),
        }).safeParse(input);
        if (!parsed.success) {
          console.warn("OAuth registration rejected", parsed.error.issues.map(issue => ({ field: issue.path.join("."), reason: issue.message })));
          return oauthJSON({ error: "invalid_client_metadata", error_description: "Use trusted HTTPS AI callbacks or HTTP loopback callbacks, authorization_code, and public-client authentication." }, 400);
        }
        const { data, error } = await client().rpc("register_mcp_oauth_client", {
          p_name: parsed.data.client_name, p_redirect_uris: [...new Set(parsed.data.redirect_uris.map(uri => new URL(uri).href))],
        });
        if (error) return dbError(error);
        return oauthJSON({ ...data, token_endpoint_auth_method: "none", grant_types: ["authorization_code"], response_types: ["code"] }, 201);
      }
      if (action === "authorize") {
        const token = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") || "")?.[1];
        if (!token) return oauthJSON({ error: "access_denied", error_description: "Sign in to Bunkr first." }, 401);
        const supabase = client(token);
        const { data: user, error: authError } = await supabase.auth.getUser(token);
        if (authError || !user.user) return oauthJSON({ error: "access_denied", error_description: "Your session expired. Sign in again." }, 401);
        const args = authorizationParams(new URLSearchParams(input), resource);
        const { data, error } = await supabase.rpc("create_mcp_oauth_code", {
          p_client_id: args.client_id, p_redirect_uri: args.redirect_uri, p_code_challenge: args.code_challenge,
          p_code_challenge_method: args.code_challenge_method, p_resource: resource,
        });
        if (error) return dbError(error);
        const callback = new URL(args.redirect_uri);
        callback.searchParams.set("code", data);
        if (args.state !== null) callback.searchParams.set("state", args.state);
        return oauthJSON({ redirect_url: callback.href });
      }
      if (action === "token") {
        if (input.grant_type !== "authorization_code") return oauthJSON({ error: "unsupported_grant_type" }, 400);
        if (typeof input.code !== "string" || !/^[a-f0-9]{64}$/.test(input.code)
          || typeof input.client_id !== "string" || input.client_id.length > 256 || !allowedRedirect(input.redirect_uri)
          || typeof input.code_verifier !== "string" || !/^[A-Za-z0-9._~-]{43,128}$/.test(input.code_verifier)
          || (input.resource && input.resource !== resource)) return oauthJSON({ error: "invalid_grant" }, 400);
        const { data, error } = await client().rpc("exchange_mcp_oauth_code", {
          p_code: input.code, p_client_id: input.client_id, p_redirect_uri: new URL(input.redirect_uri).href,
          p_code_verifier: input.code_verifier, p_resource: resource,
        });
        if (error) return dbError(error);
        return oauthJSON({ access_token: data, token_type: "Bearer", scope: "mcp" });
      }
    }
    return oauthJSON({ error: "invalid_request", error_description: "Method not allowed." }, 405);
  } catch {
    return oauthJSON({ error: "invalid_request", error_description: "Check the OAuth parameters and callback address, then reconnect from your AI client." }, 400);
  }
}
