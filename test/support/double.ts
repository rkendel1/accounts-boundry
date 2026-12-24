/** The in-process stand-in described in authority.ts. Status codes and reasons are the ones the real server gives. */
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { TestAuthority } from "./authority.ts";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const hex = (bytes: number) => randomBytes(bytes).toString("hex");
interface Identity { email: string; password: string; verified: boolean; principal: string }
interface Session { email: string; at: number }

export async function double(origin: string, tenant: string): Promise<TestAuthority> {
  const people = new Map<string, Identity>();
  const sessions = new Map<string, Session>();
  const tokens = new Map<string, { email: string; kind: "verify" | "reset" }>();
  const mails: Array<{ email: string; kind: string; link: string }> = [];
  const apps = new Map<string, { project_id: string; owner: string; redirects: string[]; checks: Map<string, { id: string }> }>();
  const codes = new Map<string, { parent: string; app: string; redirect: string; challenge: string }>();
  const appSessions = new Map<string, { parent: string; app: string }>();
  const mail = (email: string, kind: "verify" | "reset") => { const token = hex(24); tokens.set(token, { email, kind }); mails.push({ email, kind, link: `${origin}/account/${kind === "verify" ? "verify-email" : "reset-password"}?token=${token}` }); };
  const endAll = (email: string) => { for (const [id, s] of sessions) if (s.email === email) sessions.delete(id); };
  const alive = (credential: string) => { const s = sessions.get(credential); return s && people.has(s.email) ? { ...s, person: people.get(s.email)! } : null; };

  const answer = (method: string, url: URL, b: any, h: Record<string, any>): [number, object, string?] => {
    const path = url.pathname;
    const bearer = String(h.authorization ?? "").replace(/^Bearer /, "");
    const ours = b.application === "accounts" && b.tenant === tenant && b.connector === "local";
    const denied = (reason: string): [number, object] => [401, { error: "denied", reason, message: reason }];
    if (path === "/health" || path === "/ready") return [200, { status: "ok" }];
    if (path === "/_authboundry/password-policy") return [200, { min_length: 12, max_length: 128 }];
    if (path === "/_authboundry/browser/signup") {
      if (!ours) return [400, { reason: "unknown_application" }];
      if (String(b.password).length < 12) return [400, { reason: "password_rejected", message: "PASSWORD_TOO_SHORT" }];
      const known = people.get(b.username);
      if (known?.verified) return [409, { reason: "account_exists" }];
      if (!known) people.set(b.username, { email: b.username, password: b.password, verified: false, principal: `prn_${hash(`${tenant}|local|${b.username}`).slice(0, 16)}` });
      mail(b.username, "verify");
      return [200, { result: "created" }];
    }
    if (path === "/_authboundry/browser/credentials") {
      const person = people.get(b.username);
      if (!ours || person?.password !== b.password) return denied("authentication_failed");
      if (!person!.verified) return denied("email_not_verified");
      const credential = `ses_${hex(32)}`;
      sessions.set(credential, { email: person!.email, at: Date.now() });
      return [200, { credential }];
    }
    if (path === "/_authboundry/browser/password/forgot") { if (people.has(b.username)) mail(b.username, "reset"); return [202, {}]; }
    if (path === "/_authboundry/browser/email/verification") { if (people.get(b.username)?.verified === false) mail(b.username, "verify"); return [202, {}]; }
    if (path === "/auth/email/verification") {
      const t = tokens.get(b.token);
      if (t?.kind !== "verify") return denied("invalid_token");
      tokens.delete(b.token);
      people.get(t.email)!.verified = true;
      return [200, {}];
    }
    const change = (person: Identity, next: string): [number, object] => {
      if (next.length < 12) return [400, { message: "PASSWORD_TOO_SHORT" }];
      if (next === person.password) return [400, { message: "PASSWORD_REUSED" }];
      person.password = next;
      endAll(person.email);
      return [200, {}];
    };
    if (path === "/auth/password/reset") {
      const t = tokens.get(b.token);
      if (t?.kind !== "reset") return denied("invalid_token");
      const done = change(people.get(t.email)!, b.new_password);
      if (done[0] === 200) tokens.delete(b.token);
      return done;
    }
    if (path === "/auth/password/change") { const s = alive(bearer); return !s || s.person.password !== b.current_password ? denied("invalid credentials") : change(s.person, b.new_password); }
    if (path === "/auth/session") { const s = alive(bearer); return s ? [200, { principal: { id: s.person.principal }, email: s.email, email_verified: s.person.verified, session: { expires_at: Math.floor(s.at / 1000) + 2592000 } }] : denied("invalid_session"); }
    if (path === "/auth/sign-out") { sessions.delete(bearer); return [200, {}]; }
    if (path === "/_authboundry/browser/account/delete") {
      const s = alive(bearer);
      if (!s) return denied(bearer ? "invalid_session" : "missing_credential");
      endAll(s.email);
      people.delete(s.email);
      return [200, { deleted: true, principal_id: s.person.principal, credential_removed: true }];
    }

    if (path.startsWith("/_authboundry/control-plane/")) {
      const owner = alive(String(h["x-authboundry-session"] ?? ""));
      if (!owner) return denied("invalid_session");
      const [, kind, id, what] = /control-plane\/([a-z]+)(?:\/([^/]+))?(?:\/([a-z-]+))?/.exec(path)!;
      if (kind === "organizations") return [200, { id: b.id }];
      if (method === "POST" && !id) { if (apps.has(b.id)) return [409, {}]; apps.set(b.id, { project_id: b.project_id, owner: owner.email, redirects: [], checks: new Map() }); return [200, {}]; }
      const app = apps.get(id!);
      if (app?.owner !== owner.email) return [404, { reason: "application_not_found" }];
      if (!what) return [200, { id, project_id: app.project_id }];
      if (what === "sign-in") { app.redirects = b.redirect_uris; return [200, {}]; }
      if (method === "GET") return [200, { credentials: [...app.checks.values()] }];
      const secret = `abc_${hex(32)}`;
      app.checks.set(secret, { id: hex(8) });
      return [200, { credential: { id: hex(8) }, secret }];
    }
    const q = url.searchParams;
    if (path === "/_authboundry/applications/sign-in") {
      const s = alive(bearer);
      const app = apps.get(q.get("application") ?? "");
      if (!app?.redirects.includes(q.get("redirect_uri") ?? "")) return [400, { reason: "redirect_uri_not_registered" }];
      if (!s) return denied("invalid_session");
      const id = hex(16);
      codes.set(`apc_${id}.${hex(32)}`, { parent: bearer, app: q.get("application")!, redirect: q.get("redirect_uri")!, challenge: q.get("code_challenge")! });
      const code = [...codes.keys()].at(-1)!;
      return [303, {}, `${q.get("redirect_uri")}?code=${code}&state=${encodeURIComponent(q.get("state")!)}`];
    }
    const caller = [...apps].find(([, app]) => app.checks.has(String(h["x-authboundry-check-credential"] ?? "")))?.[0];
    if (!caller) return [401, { error: "unauthenticated", reason: "invalid_check_credential" }];
    const view = (s: { parent: string }) => { const p = alive(s.parent)!.person; return { principal_id: p.principal, email: p.email, email_verified: true }; };
    if (path === "/_authboundry/applications/sign-in/token") {
      const c = codes.get(b.code);
      codes.delete(b.code);
      if (!c || c.app !== caller || c.redirect !== b.redirect_uri || createHash("sha256").update(String(b.code_verifier)).digest("base64url") !== c.challenge || !alive(c.parent)) return [400, { outcome: "INVALID_GRANT", reason: "the code is invalid, expired or already used" }];
      const session = `aps_${/^apc_([0-9a-f]{32})/.exec(b.code)![1]}.${hex(32)}`;
      appSessions.set(session, c);
      return [200, { session, ...view(c) }];
    }
    const secret = String(h["x-authboundry-principal-session"] ?? "");
    const s = appSessions.get(secret);
    if (s && s.app !== caller) return [403, { error: "denied", reason: "principal_session_application_mismatch" }];
    if (!s || !alive(s.parent)) return denied("principal_session_invalid");
    if (path === "/_authboundry/applications/sign-out") { appSessions.delete(secret); return [200, { ended: true }]; }
    if (path === "/_authboundry/applications/session") return [200, view(s)];
    return [404, {}];
  };
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const [status, body, location] = answer(req.method!, new URL(req.url!, "http://x"), raw ? JSON.parse(raw) : {}, req.headers);
      res.writeHead(status, { "content-type": "application/json", ...(location ? { location } : {}) }).end(JSON.stringify(body));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    kind: "double", tenant, url: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
    mailCount: () => mails.length,
    async mailed(email, kind) { const found = mails.findLast((m) => m.email === email && m.kind === kind); if (!found) throw new Error(`no ${kind} mail for ${email}`); return found.link; },
    async stop() { server.closeAllConnections(); await new Promise((r) => server.close(r)); },
  };
}
