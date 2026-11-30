import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { authenticate, ToolError, AUTH_HELP } from "./lib/auth.js";
import { loadStudent, instituteTime, corridorStatus, subjectMath, simulateTrip, markAttendance } from "./lib/attendance.js";
import { handleOAuth } from "./lib/oauth.js";
import { readFile } from "node:fs/promises";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, x-api-key, mcp-session-id, mcp-protocol-version",
  "Access-Control-Expose-Headers": "mcp-session-id, mcp-protocol-version, WWW-Authenticate",
  "Cache-Control": "private, no-store",
};

function result(data, isError = false) {
  return { isError, structuredContent: data, content: [{ type: "text", text: JSON.stringify(data) }] };
}

function createServer(request) {
  const server = new McpServer({ name: "bunkr", version: "1.0.0" }, {
    instructions: "Attendance calculations are deterministic. Report per-subject budgets, preserve warnings about missing marks, and ask the student to resolve ambiguous write targets. Never infer attendance marks.",
  });
  // Both server and authentication promise belong to exactly one HTTP request.
  let context;
  const tool = handler => async args => {
    try {
      context ??= authenticate(request);
      return result(await handler(await context, args));
    } catch (error) {
      if (error instanceof ToolError) {
        const failure = result({ ok: false, error: { code: error.code, message: error.message, ...error.details } }, true);
        if (error.code === "UNAUTHENTICATED") failure._meta = { "mcp/www_authenticate": [authChallenge(request)] };
        return failure;
      }
      return result({ ok: false, error: { code: "INTERNAL_ERROR", message: "The request could not be completed. Retry shortly; no successful write is being reported." } }, true);
    }
  };
  const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  const authMeta = { securitySchemes: [{ type: "oauth2", scopes: ["mcp"] }] };
  server.registerTool("get_live_corridor_status", {
    description: "Ten-second corridor check. Returns the class currently in session, minutes left, the next class on today's line, who teaches it, and whether the student can safely skip it.",
    inputSchema: { current_iso_time: z.string().optional() }, annotations: readOnly, _meta: authMeta,
  }, tool(async (auth, args) => corridorStatus(await loadStudent(auth, instituteTime(args.current_iso_time)))));
  server.registerTool("get_subject_bunk_math", {
    description: "Returns deterministic 75% attendance math, skip budgets, conservative skip buffers, and recovery counts for one or all subjects.",
    inputSchema: { subject_query: z.string().optional(), weeks_remaining: z.number().finite().optional() }, annotations: readOnly, _meta: authMeta,
  }, tool(async (auth, args) => subjectMath(await loadStudent(auth), args.subject_query, args.weeks_remaining)));
  server.registerTool("simulate_bunk_dates", {
    description: "Simulates skipping all classes between start_date and end_date (YYYY-MM-DD), automatically ignoring college holidays, and shows the exact post-skip percentage and remaining skip budget for every subject.",
    inputSchema: { start_date: z.string(), end_date: z.string() }, annotations: readOnly, _meta: authMeta,
  }, tool(async (auth, args) => simulateTrip(await loadStudent(auth), args.start_date, args.end_date)));
  server.registerTool("mark_attendance", {
    description: "Write action: Marks a specific subject or class session as present or absent in the student's Bunkr account and returns the updated skip budget.",
    inputSchema: { subject_name: z.string(), status: z.enum(["present", "absent"]), date: z.string().optional() },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false }, _meta: authMeta,
  }, tool(async (auth, args) => markAttendance(await loadStudent(auth), args.subject_name, args.status, args.date)));
  server.registerPrompt("corridor_check", {
    description: "A two-sentence check of the current and next class and its skip budget.",
  }, () => ({ messages: [{ role: "user", content: { type: "text", text: "Call get_live_corridor_status. Respond in two punchy sentences: what class is now or next and who teaches it, then whether the deterministic per-subject budget says it is safe to skip. Include any zero-buffer or incomplete-record warning; never invent counts." } }] }));
  server.registerPrompt("plan_my_bunks", {
    description: "Plan the safest days off this week using the student's actual calendar and subject budgets.",
  }, () => ({ messages: [{ role: "user", content: { type: "text", text: "Call get_subject_bunk_math for all subjects and get_live_corridor_status for the institute date. Use simulate_bunk_dates to compare upcoming weekdays this week. Recommend the safest days to take off based on the minimum per-subject and conservative buffers. Distinguish end-of-semester affordability from current attendance, flag zero buffers and missing marks, and never transfer a skip budget between subjects or write attendance while planning." } }] }));
  return server;
}

function json(data, status, extra = {}) {
  return new Response(JSON.stringify(data), { status, headers: { ...CORS, "Content-Type": "application/json", ...extra } });
}

export async function POST(request) {
  const oauth = await handleOAuth(request);
  if (oauth) return oauth;
  const server = createServer(request);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  try {
    await server.connect(transport);
    const headersIn = new Headers(request.headers);
    const accept = headersIn.get("accept") || "*/*";
    // This stateless endpoint returns JSON; tolerate JSON-only connector probes.
    if ((accept.includes("application/json") || accept.includes("*/*")) && !accept.includes("text/event-stream")) {
      headersIn.set("accept", "application/json, text/event-stream");
    }
    const response = await transport.handleRequest(new Request(request, { headers: headersIn }));
    const headers = new Headers(response.headers);
    for (const [key, value] of Object.entries(CORS)) headers.set(key, value);
    const body = await response.clone().json().catch(() => null);
    const unauthorized = body?.result?.structuredContent?.error?.code === "UNAUTHENTICATED";
    if (unauthorized) headers.set("WWW-Authenticate", authChallenge(request));
    return new Response(response.body, { status: unauthorized ? 401 : response.status, headers });
  } catch {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32603, message: "MCP request failed. " + AUTH_HELP } }, 500);
  } finally {
    // JSON responses complete before handleRequest resolves; no SSE stream is retained.
    await server.close();
  }
}

function authChallenge(request) {
  return `Bearer resource_metadata="${new URL(request.url).origin}/.well-known/oauth-protected-resource", scope="mcp"`;
}

export const OPTIONS = () => new Response(null, { status: 204, headers: CORS });
export async function GET(request) {
  if (new URL(request.url).searchParams.get("asset") === "bunk-math") {
    return new Response(await readFile(new URL("./lib/bunk-math.js", import.meta.url), "utf8"), {
      headers: { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "public, max-age=300" },
    });
  }
  return await handleOAuth(request) || json({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "Use POST for stateless Streamable HTTP; this endpoint has no standalone SSE stream." } }, 405, { Allow: "POST, OPTIONS", "WWW-Authenticate": authChallenge(request) });
}
export const DELETE = () => json({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "This stateless endpoint has no session to delete." } }, 405, { Allow: "POST, OPTIONS" });

// Vercel's generic Node runtime uses the Web handler object; named methods are also exported.
export default { fetch(request) {
  return ({ GET, POST, DELETE, OPTIONS }[request.method] ?? (() => json({ error: "Method not allowed" }, 405, { Allow: "GET, POST, DELETE, OPTIONS" })))(request);
} };
