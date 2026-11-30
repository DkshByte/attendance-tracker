// Shared by the consent screen and server. Redirects never accept credentials or fragments.
export function allowedRedirect(value) {
  try {
    if (typeof value !== "string" || value.length > 2048 || /[\\\s]/.test(value)) return false;
    const url = new URL(value);
    if (url.username || url.password || url.hash) return false;
    const local = ["localhost", "127.0.0.1"].includes(url.hostname);
    const trusted = ["chatgpt.com", "openai.com", "claude.ai", "cursor.com", "cursor.sh"]
      .some(host => url.hostname === host || url.hostname.endsWith("." + host));
    return (url.protocol === "https:" && trusted) || (url.protocol === "http:" && local);
  } catch { return false; }
}

export function clientLabel(clientId = "", redirect = "", name = "") {
  let host = "";
  try { host = new URL(redirect).hostname; } catch {}
  if (/(^|\.)(chatgpt|openai)\.com$/.test(host)) return "ChatGPT";
  if (/(^|\.)claude\.ai$/.test(host)) return "Claude";
  if (/(^|\.)cursor\.(com|sh)$/.test(host) || clientId.toLowerCase() === "cursor") return "Cursor";
  return (name || clientId || "AI client").slice(0, 80);
}

export function authorizationParams(params, resource) {
  for (const field of ["response_type", "client_id", "redirect_uri", "state", "code_challenge", "code_challenge_method", "scope", "resource"]) {
    if (params.getAll(field).length > 1) throw new Error("The authorization request contains duplicate parameters.");
  }
  const redirect = params.get("redirect_uri");
  if (!allowedRedirect(redirect)) throw new Error("This callback address is not trusted. Start from ChatGPT, Claude, Cursor, or a local desktop client.");
  const clientId = params.get("client_id");
  if (!clientId || clientId.length > 256 || params.get("response_type") !== "code") throw new Error("The client must request an authorization code with its client_id.");
  const challenge = params.get("code_challenge") || "";
  const method = params.get("code_challenge_method") || "S256";
  if (!(method === "S256" ? /^[A-Za-z0-9_-]{43}$/.test(challenge) : method === "plain" && /^[A-Za-z0-9._~-]{43,128}$/.test(challenge))) {
    throw new Error("A valid PKCE challenge is required. Reconnect from your AI client.");
  }
  if (params.get("scope") && params.get("scope") !== "mcp") throw new Error("This gate supports the mcp scope only.");
  if (params.get("resource") && params.get("resource") !== resource) throw new Error("The requested MCP resource does not match this Bunkr server.");
  return { client_id: clientId, redirect_uri: new URL(redirect).href, code_challenge: challenge,
    code_challenge_method: method, state: params.get("state"), resource };
}
