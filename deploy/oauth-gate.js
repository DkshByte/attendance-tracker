import { allowedRedirect, authorizationParams, clientLabel } from "./oauth-policy.js";

const $ = id => document.getElementById(id);
let supabase, session, request, nativeDetails, rawKey = "", busy = false;
let search = window.location.search;
try {
  const saved = sessionStorage.getItem("bunkr_oauth_params");
  const incoming = new URLSearchParams(search);
  if (saved && sessionStorage.getItem("bunkr_oauth_login_pending") && (!search || incoming.has("code") || location.hash)) search = saved;
} catch {}
const params = new URLSearchParams(search);
const returnTo = location.origin + "/oauth.html" + search;
const resource = location.origin + "/api/mcp";

function feedback(message, ok = false) {
  $("feedback").textContent = message;
  $("feedback").hidden = !message;
  $("feedback").dataset.kind = ok ? "ok" : "error";
}

function state(name) {
  $("gate").dataset.state = name;
  $("gate").setAttribute("aria-busy", String(name === "loading" || name === "approving"));
  for (const id of ["loading", "signin", "consent", "fallback"]) {
    $(id).hidden = id !== ({ unauthenticated: "signin", manual_fallback: "fallback", error: "fallback", approving: "consent" }[name] || name);
  }
  $("switchAccount").hidden = !session || name === "approving";
  $("accountName").textContent = session?.user.email || "Sign in to continue";
  $("approve").disabled = name === "approving";
  $("cancel").disabled = name === "approving";
}

function preserve() {
  sessionStorage.setItem("bunkr_oauth_params", search);
}

function fallback(message) {
  if (message) $("fallbackMessage").textContent = message;
  state(message ? "error" : "manual_fallback");
}

async function api(path, body, token) {
  const response = await fetch(path, { ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) } });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error_description || "The gate is unavailable. Try connecting again.");
  return data;
}

function clientName(name, redirect) {
  const label = clientLabel(params.get("client_id") || "", redirect, name || params.get("client_name") || "");
  $("clientName").textContent = label;
  $("clientHost").textContent = new URL(redirect).host;
  const mark = ({ ChatGPT: "chatgpt", Claude: "claude", Cursor: "cursor" })[label];
  $("clientLogo").toggleAttribute("hidden", !mark);
  $("approve").textContent = "Authorize & Connect " + label;
  if (mark) {
    $("clientLogo").querySelector("use").setAttribute("href", "/icons/connector-logos.svg#" + mark);
    $("approve").prepend($("clientLogo").cloneNode(true));
    $("approve").querySelector("svg").removeAttribute("id");
    $("approve").querySelector("svg").removeAttribute("hidden");
  }
}

function finish(url) {
  if (!allowedRedirect(url)) throw new Error("The client returned an untrusted callback address.");
  const target = new URL(url);
  const registered = new URL(request?.redirect_uri || nativeDetails?.redirect_uri || nativeDetails?.redirect_url || url);
  if (target.origin !== registered.origin || target.pathname !== registered.pathname) throw new Error("The callback changed. Reconnect from your AI client.");
  sessionStorage.removeItem("bunkr_oauth_params");
  sessionStorage.removeItem("bunkr_oauth_login_pending");
  location.assign(target.href);
}

async function load() {
  feedback(""); state("loading"); request = null; nativeDetails = null;
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  session = data.session;
  if (session) {
    const verified = await supabase.auth.getUser();
    if (verified.error || !verified.data.user) throw new Error("Your Bunkr session expired. Switch accounts or sign in again.");
    session.user = verified.data.user;
    if (sessionStorage.getItem("bunkr_oauth_login_pending")) {
      history.replaceState(null, "", "/oauth.html" + search);
      sessionStorage.removeItem("bunkr_oauth_login_pending");
    }
  }
  const authorizationId = params.get("authorization_id");
  if (authorizationId) {
    if (params.getAll("authorization_id").length !== 1 || !/^[A-Za-z0-9_-]{8,256}$/.test(authorizationId)) return fallback("This native authorization request is invalid. Reconnect from your AI client.");
    if (!session) { preserve(); state("unauthenticated"); return; }
    const { data: details, error: nativeError } = await supabase.auth.oauth.getAuthorizationDetails(authorizationId);
    if (nativeError) throw nativeError;
    const callback = details?.redirect_uri || details?.redirect_url;
    if (!allowedRedirect(callback) || (details.user && details.user.id !== session.user.id)) return fallback("The requesting client or account could not be verified.");
    nativeDetails = details;
    clientName(details.client?.name, callback);
    state("consent"); return;
  }
  if (!params.has("redirect_uri")) { fallback(); return; }
  try { request = authorizationParams(params, resource); }
  catch (error) { fallback(error.message); return; }
  const meta = await api("/api/oauth/client?" + new URLSearchParams({ ...Object.fromEntries(params), resource }));
  clientName(meta.client_name, request.redirect_uri);
  if (!session) { preserve(); state("unauthenticated"); return; }
  state("consent");
}

async function action(button, label, fn) {
  if (busy) return;
  busy = true; feedback("");
  const text = button.textContent;
  button.disabled = true; button.textContent = label;
  try { await fn(); } catch (error) { feedback(error.message || "Something went wrong. Try again."); }
  finally { busy = false; button.disabled = false; button.textContent = text; }
}

async function login() {
  if (!$("email").reportValidity() || !$("password").reportValidity()) return;
  await action($("signIn"), "Signing in…", async () => {
    preserve();
    const { error } = await supabase.auth.signInWithPassword({ email: $("email").value.trim(), password: $("password").value });
    if (error) throw error;
    $("password").value = "";
    await load();
  });
}

$("signInForm").addEventListener("submit", event => { event.preventDefault(); login(); });
$("signIn").addEventListener("click", login);
$("signInForm").addEventListener("keydown", event => { if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); login(); } });
$("google").addEventListener("click", () => action($("google"), "Opening Google…", async () => {
  preserve(); sessionStorage.setItem("bunkr_oauth_login_pending", "1");
  const { data, error } = await supabase.auth.signInWithOAuth({ provider: "google", options: { redirectTo: returnTo, skipBrowserRedirect: true } });
  if (error) throw error;
  location.assign(data.url);
}));
$("magic").addEventListener("click", () => {
  if (!$("email").reportValidity()) return;
  action($("magic"), "Sending link…", async () => {
    preserve(); sessionStorage.setItem("bunkr_oauth_login_pending", "1");
    const { error } = await supabase.auth.signInWithOtp({ email: $("email").value.trim(), options: { emailRedirectTo: returnTo, shouldCreateUser: false } });
    if (error) throw error;
    feedback("Check your email. Open the sign-in link in this browser to return to the gate.", true);
  });
});
$("switchAccount").addEventListener("click", () => action($("switchAccount"), "Signing out…", async () => {
  preserve();
  const { error } = await supabase.auth.signOut({ scope: "local" });
  if (error) throw error;
  localStorage.removeItem("adgips-profile");
  session = null; rawKey = ""; $("manualValue").value = ""; $("manualOutput").hidden = true;
  state("unauthenticated");
}));
$("approve").addEventListener("click", async () => {
  if (busy || !session) return;
  busy = true; state("approving"); feedback(""); $("approve").textContent = "Opening Corridor Gate…";
  try {
    if (nativeDetails) {
      const out = nativeDetails.redirect_url ? { data: nativeDetails } : await supabase.auth.oauth.approveAuthorization(params.get("authorization_id"), { skipBrowserRedirect: true });
      if (out.error) throw out.error;
      finish(out.data.redirect_url);
    } else {
      const { data, error } = await supabase.auth.getSession();
      if (error || !data.session) throw new Error("Your session expired. Sign in again.");
      const out = await api("/api/oauth/authorize", Object.fromEntries(params), data.session.access_token);
      finish(out.redirect_url);
    }
  } catch (error) { state("consent"); clientName(nativeDetails?.client?.name, request?.redirect_uri || nativeDetails?.redirect_uri || nativeDetails?.redirect_url); feedback(error.message); }
  finally { busy = false; }
});
$("cancel").addEventListener("click", () => action($("cancel"), "Cancelling…", async () => {
  if (nativeDetails) {
    const { data, error } = await supabase.auth.oauth.denyAuthorization(params.get("authorization_id"), { skipBrowserRedirect: true });
    if (error) throw error;
    finish(data.redirect_url);
  } else if (request) {
    const url = new URL(request.redirect_uri);
    url.searchParams.set("error", "access_denied");
    if (request.state !== null) url.searchParams.set("state", request.state);
    finish(url.href);
  }
}));
$("manualKey").addEventListener("click", () => {
  if (!session) { state("unauthenticated"); return; }
  action($("manualKey"), "Creating key…", async () => {
    if (rawKey) { $("manualValue").focus(); return; }
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    const key = "bunkr_" + Array.from(bytes, n => n.toString(16).padStart(2, "0")).join("");
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
    const key_hash = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, "0")).join("");
    const { error } = await supabase.from("mcp_api_keys").insert({ user_id: session.user.id,
      name: "Personal AI Key", key_prefix: key.slice(0, 14) + "…", key_hash });
    if (error) throw new Error("Could not create a key. Check your connection and try again.");
    rawKey = key; $("manualValue").value = resource + "?key=" + key;
    $("manualOutput").hidden = false;
    feedback("Key created. Copy it now; only its hash was stored.", true);
  });
});
$("copyManual").addEventListener("click", () => action($("copyManual"), "Copying…", async () => {
  try { await navigator.clipboard.writeText($("manualValue").value); feedback("Key URL copied.", true); }
  catch { $("manualValue").focus(); $("manualValue").select(); feedback("Select and copy the key URL from the field above."); }
}));
window.addEventListener("pagehide", () => { rawKey = ""; $("manualValue").value = ""; });

try {
  const config = await api("/api/oauth/config");
  supabase = window.supabase.createClient(config.supabase_url, config.supabase_anon_key, {
    auth: { storageKey: "adgips-sess", flowType: "pkce", persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });
  await load();
} catch (error) { fallback(error.message || "The gate could not be loaded. Return to Bunkr and try again."); $("manualKey").disabled = !supabase; }
