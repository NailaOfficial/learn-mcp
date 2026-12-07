/**
 * The three small pages a person sees while connecting Claude or ChatGPT:
 *   /sign-in         create an account or sign in (email and password)
 *   /select-company  pick the company this connection is for
 *   /accept-invitation?id=...  sign in and join a company you were invited to
 *   /consent         allow or deny the AI app's access
 *
 * Better Auth's authorize endpoint sends the browser here with a *signed* copy
 * of the OAuth request in the query string. Each page sends that signed query
 * back (as `oauth_query`) with its form, which is how Better Auth knows which
 * authorization to continue. The script below does what Better Auth's browser
 * client plugin does, without a build step.
 *
 * Nothing from the URL is written into the HTML on the server; the script puts
 * values on the page with textContent only, so they can't inject markup.
 */

const SHARED_SCRIPT = /* js */ `
function oauthQuery() {
  const p = new URLSearchParams(location.search);
  if (!p.has("sig")) return undefined;
  const names = new Set(p.getAll("ba_param"));
  if (names.size === 0) return undefined;
  const out = new URLSearchParams();
  for (const [k, v] of p) if (k === "sig" || k === "ba_param" || names.has(k)) out.append(k, v);
  return out.toString();
}
async function call(method, path, body) {
  const init = { method, credentials: "same-origin", headers: {} };
  if (method !== "GET") {
    init.headers["content-type"] = "application/json";
    init.body = JSON.stringify({ ...(body || {}), oauth_query: oauthQuery() });
  }
  const res = await fetch("/api/auth" + path, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || data.error_description || data.error || ("Error " + res.status));
  return data;
}
function follow(data) {
  if (data && typeof data.url === "string") { location.href = data.url; return true; }
  return false;
}
function showError(e) {
  const el = document.getElementById("error");
  el.textContent = e instanceof Error ? e.message : String(e);
  el.hidden = false;
}
`;

const STYLE = /* css */ `
:root { color-scheme: light dark; font-family: system-ui, sans-serif; }
[hidden] { display: none !important; }
body { max-width: 26rem; margin: 3rem auto; padding: 0 1rem; line-height: 1.45; }
h1 { font-size: 1.35rem; margin-bottom: .25rem; }
p.lead { margin-top: 0; opacity: .8; }
label { display: block; margin: .75rem 0 .25rem; font-weight: 600; }
input { width: 100%; box-sizing: border-box; padding: .55rem; font-size: 1rem; }
button { margin-top: 1rem; padding: .6rem 1rem; font-size: 1rem; cursor: pointer; }
button.secondary { background: transparent; }
.row { display: flex; gap: .5rem; }
.choice { display: block; width: 100%; text-align: left; }
#error { color: #c62828; margin-top: 1rem; }
ul { padding-left: 1.2rem; }
small { opacity: .7; }
`;

function page(title: string, body: string, script: string, nonce: string): Response {
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Stockroom Inventory</title>
<style nonce="${nonce}">${STYLE}</style></head>
<body>${body}
<p id="error" role="alert" hidden></p>
<script nonce="${nonce}">${SHARED_SCRIPT}${script}</script>
</body></html>`;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      // Only our own inline code may run; the page may not be framed (this
      // stops a site from hiding our Allow button under its own UI).
      "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
      "x-frame-options": "DENY",
      "referrer-policy": "no-referrer",
      "cache-control": "no-store",
    },
  });
}

function newNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes));
}

export function signInPage(): Response {
  const body = `
<h1>Stockroom Inventory</h1>
<p class="lead">Sign in to connect your inventory to your AI assistant.</p>
<form id="form">
  <label for="name" id="name-label" hidden>Your name</label>
  <input id="name" name="name" autocomplete="name" maxlength="80" hidden>
  <label for="email">Email</label>
  <input id="email" name="email" type="email" autocomplete="email" required maxlength="254">
  <label for="password">Password <small>(at least 10 characters)</small></label>
  <input id="password" name="password" type="password" autocomplete="current-password" required minlength="10" maxlength="128">
  <div class="row">
    <button type="submit" id="submit">Sign in</button>
    <button type="button" class="secondary" id="toggle">New here? Create an account</button>
  </div>
</form>`;
  const script = /* js */ `
let creating = false;
const toggle = document.getElementById("toggle");
toggle.addEventListener("click", () => {
  creating = !creating;
  document.getElementById("name").hidden = !creating;
  document.getElementById("name-label").hidden = !creating;
  document.getElementById("name").required = creating;
  document.getElementById("submit").textContent = creating ? "Create account" : "Sign in";
  toggle.textContent = creating ? "I already have an account" : "New here? Create an account";
  document.getElementById("password").autocomplete = creating ? "new-password" : "current-password";
});
document.getElementById("form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const email = document.getElementById("email").value.trim();
  const password = document.getElementById("password").value;
  try {
    const data = creating
      ? await call("POST", "/sign-up/email", { name: document.getElementById("name").value.trim() || email.split("@")[0], email, password })
      : await call("POST", "/sign-in/email", { email, password });
    if (follow(data)) return;
    // No redirect in the answer: ask Better Auth to carry on with the sign-in flow.
    if (oauthQuery()) { follow(await call("POST", "/oauth2/continue", creating ? { created: true } : { selected: true })); return; }
    document.getElementById("form").innerHTML = "<p>You are signed in. You can close this tab.</p>";
  } catch (e) { showError(e); }
});`;
  return page("Sign in", body, script, newNonce());
}

export function selectCompanyPage(): Response {
  const body = `
<h1>Choose a company</h1>
<p class="lead">This connection will only see inventory data of the company you choose. To use another company later, connect again.</p>
<div id="list"><p>Loading your companies…</p></div>`;
  const script = /* js */ `
(async () => {
  const list = document.getElementById("list");
  try {
    const companies = await call("GET", "/organization/list");
    list.textContent = "";
    if (!Array.isArray(companies) || companies.length === 0) { list.textContent = "You are not in any company yet."; return; }
    for (const c of companies) {
      const b = document.createElement("button");
      b.className = "choice";
      b.textContent = c.name;
      b.addEventListener("click", async () => {
        try {
          await call("POST", "/organization/set-active", { organizationId: c.id });
          follow(await call("POST", "/oauth2/continue", { postLogin: true }));
        } catch (e) { showError(e); }
      });
      list.appendChild(b);
    }
  } catch (e) { list.textContent = ""; showError(e); }
})();`;
  return page("Choose a company", body, script, newNonce());
}

export function consentPage(): Response {
  const body = `
<h1>Allow access?</h1>
<p class="lead"><strong id="client">An AI app</strong> wants to use your Stockroom Inventory data in the company you chose.</p>
<p>After you answer, you go back to <strong id="return-to">the app</strong>. <small>Only allow apps you started connecting yourself.</small></p>
<p>It will be able to:</p>
<ul id="scopes"></ul>
<div class="row">
  <button id="allow">Allow</button>
  <button id="deny" class="secondary">Deny</button>
</div>
<p><small>You can disconnect it at any time from the AI app's connector settings.</small></p>`;
  const script = /* js */ `
const LABELS = {
  openid: "Know who you are",
  profile: "See your name",
  email: "See your email address",
  offline_access: "Stay connected without asking you to sign in again",
  inventory: "Read your company's stock and purchase orders, and record stock changes and purchase orders",
};
const q = new URLSearchParams(location.search);
const clientId = q.get("client_id") || "";
// An app chooses its own name, so we also show where it sends you back to:
// that address was registered with the app and can't be faked here.
try { document.getElementById("return-to").textContent = new URL(q.get("redirect_uri") || "").hostname; } catch {}
call("GET", "/oauth2/public-client?client_id=" + encodeURIComponent(clientId))
  .then((c) => { if (c && c.client_name) document.getElementById("client").textContent = c.client_name; })
  .catch(() => { try { if (clientId.startsWith("https://")) document.getElementById("client").textContent = new URL(clientId).hostname; } catch {} });
const ul = document.getElementById("scopes");
for (const s of (q.get("scope") || "").split(" ").filter(Boolean)) {
  const li = document.createElement("li");
  li.textContent = LABELS[s] || s;
  ul.appendChild(li);
}
async function answer(accept) {
  try { follow(await call("POST", "/oauth2/consent", { accept })); } catch (e) { showError(e); }
}
document.getElementById("allow").addEventListener("click", () => answer(true));
document.getElementById("deny").addEventListener("click", () => answer(false));`;
  return page("Allow access", body, script, newNonce());
}

/**
 * The invitation link an admin gets from invite_member and forwards to the
 * invitee. Better Auth accepts only if the signed-in email is the invited one,
 * so the link alone is not enough, and the email alone is not enough either
 * (the random invitation ID is only in the link).
 */
export function acceptInvitationPage(): Response {
  const body = `
<h1>Join a company</h1>
<p class="lead">Sign in with the email address you were invited with to join the company.</p>
<form id="form">
  <label for="email">Email</label>
  <input id="email" type="email" autocomplete="username" required>
  <label for="password">Password</label>
  <input id="password" type="password" autocomplete="current-password" minlength="10" required>
  <button type="submit">Sign in and join</button>
</form>
<p><small>No account yet? Connect Stockroom from Claude or ChatGPT once to create one, then open this link again.</small></p>`;
  const script = /* js */ `
document.getElementById("form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const id = new URLSearchParams(location.search).get("id") || "";
  try {
    await call("POST", "/sign-in/email", { email: document.getElementById("email").value.trim(), password: document.getElementById("password").value });
    const joined = await call("POST", "/organization/accept-invitation", { invitationId: id });
    document.getElementById("form").textContent = "";
    const p = document.createElement("p");
    p.textContent = "You joined the company as " + ((joined.member && joined.member.role) || "member") +
      ". In Claude or ChatGPT, disconnect Stockroom and connect again, and choose the company.";
    document.getElementById("form").appendChild(p);
  } catch (e) { showError(e); }
});`;
  return page("Join a company", body, script, newNonce());
}
