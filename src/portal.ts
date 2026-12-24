/**
 * What a person can do here, independent of pages: sessions, connections, agreements and the application sign-in that this
 * portal puts in front of AuthBoundry's.
 */
import type { IncomingHttpHeaders } from "node:http";
import { Authority, CHECK_HEADER, SESSION_HEADER, type Person } from "./authority.ts";
import type { Config } from "./config.ts";
import { open, seal, sha256, token } from "./crypto.ts";
import { describeDevice } from "./http.ts";
import type { Legal } from "./legal.ts";
import type { Lifecycle } from "./lifecycle.ts";
import type { Application, Attribute, Registry } from "./registry.ts";
import type { Account, BrowserSession, Connection, Grant, Store } from "./store.ts";

export interface SignedIn { account: Account; person: Person; session: BrowserSession; credential: string }
export interface SignInQuery { application: Application; redirectUri: string; query: URLSearchParams }
export interface PepAnswer { status: number; body: Record<string, unknown> }

export class Portal {
  readonly config: Config;
  readonly store: Store;
  readonly authority: Authority;
  readonly registry: Registry;
  readonly legal: Legal;
  readonly lifecycle: Lifecycle;
  constructor(parts: { config: Config; store: Store; authority: Authority; registry: Registry; legal: Legal; lifecycle: Lifecycle }) {
    this.config = parts.config;
    this.store = parts.store;
    this.authority = parts.authority;
    this.registry = parts.registry;
    this.legal = parts.legal;
    this.lifecycle = parts.lifecycle;
  }

  // --- the signed-in browser ---------------------------------------------------------------------------------------------

  /** Open a browser session for a credential AuthBoundry just issued. Returns the cookie value, or why there is none. */
  async startSession(credential: string, userAgent: string | undefined): Promise<{ cookie: string; expiresAt: number } | { refused: "being_deleted" | "not_yours" }> {
    const person = await this.authority.session(credential);
    if (!person) return { refused: "not_yours" };
    return this.store.exclusive(`person:${person.principal}`, async () => {
      const existing = await this.store.get("account", person.principal);
      // The same address gets the same principal id again, so a new account waits until every removal under it is finished.
      const deleting = (await this.lifecycle.open(person.principal, "account_deletion")) ?? (existing ? undefined : await this.lifecycle.open(person.principal, "app_deletion"));
      // The address and the principal belong together for good. An answer that pairs them differently is not trusted.
      const mismatch = existing && existing.email !== person.email;
      if (deleting || mismatch) {
        await this.authority.signOut(credential).catch(() => {});
        return { refused: deleting ? "being_deleted" as const : "not_yours" as const };
      }
      if (!existing) await this.store.put("account", { id: person.principal, email: person.email, name: "", status: "active", created_at: new Date().toISOString() });
      const cookie = token();
      const now = new Date().toISOString();
      const id = sha256(cookie);
      await this.store.put("browser_session", { id, account: person.principal, credential: seal(this.config.keys.seal, `session:${id}`, credential), device: describeDevice(userAgent), created_at: now, seen_at: now, expires_at: person.expiresAt });
      return { cookie, expiresAt: person.expiresAt };
    });
  }

  /** Who this cookie belongs to now. AuthBoundry is asked every time, so ending a session there ends it here. */
  async signedIn(cookie: string | null): Promise<SignedIn | null> {
    if (!cookie) return null;
    const session = await this.store.get("browser_session", sha256(cookie));
    const credential = session && open(this.config.keys.seal, `session:${session.id}`, session.credential);
    if (!session || !credential) return null;
    const person = await this.authority.session(credential);
    const account = person && (await this.store.get("account", person.principal));
    if (!person || !account || account.id !== session.account || account.email !== person.email || account.status !== "active") {
      if (!person) await this.store.remove("browser_session", session.id);
      return null;
    }
    if (Date.now() - Date.parse(session.seen_at) > 5 * 60_000) await this.store.put("browser_session", { ...session, seen_at: new Date().toISOString() });
    return { account, person, session, credential };
  }

  /** End one of this person's browser sessions, at AuthBoundry too: the application sign-ins made from it end with it. */
  async endSession(account: string, id: string): Promise<boolean> {
    const session = await this.store.get("browser_session", id);
    if (!session || session.account !== account) return false;
    const credential = open(this.config.keys.seal, `session:${id}`, session.credential);
    if (credential) await this.authority.signOut(credential);
    await this.store.remove("browser_session", id);
    return true;
  }
  sessions(account: string): Promise<BrowserSession[]> {
    return this.store.all("browser_session", { account }).then((list) => list.sort((a, b) => b.seen_at.localeCompare(a.seen_at)));
  }
  /** After a password change or reset AuthBoundry has ended every session; forget ours. */
  async forgetSessions(account: string) {
    for (const s of await this.sessions(account)) await this.store.remove("browser_session", s.id);
  }

  // --- agreements --------------------------------------------------------------------------------------------------------

  acceptances(account: string) {
    return this.store.all("acceptance", { account }).then((list) => list.sort((a, b) => b.accepted_at.localeCompare(a.accepted_at)));
  }
  async outstanding(account: string, application?: string) {
    return this.legal.outstanding(await this.acceptances(account), application);
  }
  /** Record acceptance of exactly what was shown: `shown` lists document@version@digest, and all of it must still be current. */
  async accept(account: string, shown: string[], application: string | null): Promise<boolean> {
    const due = await this.outstanding(account, application ?? undefined);
    if (due.some(({ document, version }) => !shown.includes(`${document.id}@${version.version}@${version.digest}`))) return false;
    for (const { document, version } of due) {
      await this.store.put("acceptance", { id: `${account}:${document.id}:${version.version}`, account, document: document.id, title: document.title, version: version.version, digest: version.digest, accepted_at: new Date().toISOString(), application });
    }
    return true;
  }

  // --- connections -------------------------------------------------------------------------------------------------------

  connection(account: string, application: string) {
    return this.store.get("connection", `${account}:${application}`);
  }
  connections(account: string): Promise<Connection[]> {
    return this.store.all("connection", { account });
  }
  async connect(account: string, app: Application, share: Attribute[]) {
    const now = new Date().toISOString();
    await this.store.exclusive(`person:${account}`, async () => {
      if (await this.connection(account, app.id)) return;
      await this.store.put("connection", { id: `${account}:${app.id}`, account, application: app.id, status: "active", share: this.shared(app, share), connected_at: now, last_sign_in_at: now });
    });
  }
  /** What the application may receive: what it requires, and the optional things the person allows. Nothing it did not ask for. */
  shared(app: Application, chosen: Attribute[]): Attribute[] {
    return (Object.keys(app.attributes) as Attribute[]).filter((name) => app.attributes[name]!.required || chosen.includes(name));
  }

  // --- application sign-in, in front of AuthBoundry's ----------------------------------------------------------------------

  /** An application's sign-in request, if it names a registered application and one of its exact return addresses. */
  signInRequest(query: URLSearchParams): SignInQuery | { refused: string } {
    const one = (name: string) => (query.getAll(name).length === 1 ? query.get(name)! : "");
    const application = this.registry.get(one("application"));
    if (!application || application.identity !== "boundry") return { refused: "This application is not registered with Boundry Accounts." };
    const redirectUri = one("redirect_uri");
    if (!this.registry.redirectAllowed(application, redirectUri)) return { refused: `${application.name} asked to send you to an address it has not registered.` };
    if (one("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(one("code_challenge")) || !one("state") || one("state").length > 256) return { refused: `The sign-in link from ${application.name} is incomplete.` };
    return { application, redirectUri, query: new URLSearchParams(["application", "redirect_uri", "state", "code_challenge", "code_challenge_method"].map((name) => [name, one(name)])) };
  }

  /** Have AuthBoundry issue the one-use code, and remember which connection it was issued under. */
  async authorize(who: SignedIn, request: SignInQuery): Promise<{ location: string } | { refused: string }> {
    const answer = await this.authority.authorize(who.credential, request.query);
    if ("refused" in answer) return answer;
    const target = new URL(answer.location);
    const id = /^apc_([0-9a-f]{32})\./.exec(target.searchParams.get("code") ?? "")?.[1];
    // AuthBoundry keeps its own allowlist; its answer still has to be the address checked here.
    if (`${target.origin}${target.pathname}` !== request.redirectUri || target.searchParams.get("state") !== request.query.get("state") || !id) return { refused: "unexpected_return_address" };
    const now = new Date();
    return this.store.exclusive(`person:${who.account.id}`, async () => {
      // Checked again under the lock: a removal requested a moment ago wins.
      const connection = await this.connection(who.account.id, request.application.id);
      if (connection?.status !== "active" || (await this.store.get("account", who.account.id))?.status !== "active") return { refused: "not_connected" };
      await this.store.put("connection", { ...connection, last_sign_in_at: now.toISOString() });
      const grant: Grant = { id, account: who.account.id, application: request.application.id, created_at: now.toISOString(), expires_at: Math.floor(now.getTime() / 1000) + 12 * 3600 };
      await this.store.put("grant", grant);
      return { location: answer.location };
    });
  }

  /**
   * An application's server asking about a sign-in: redeem, check or end. AuthBoundry authenticates the application and the
   * session; this portal then answers only for connections that still exist, and only with what the person agreed to share.
   */
  async applicationCall(path: string, body: unknown, headers: IncomingHttpHeaders): Promise<PepAnswer> {
    const pass: Record<string, string> = {};
    for (const name of [CHECK_HEADER, SESSION_HEADER]) if (typeof headers[name] === "string") pass[name] = headers[name];
    const answer = await this.authority.call("POST", path, body ?? {}, pass);
    if (path.endsWith("/sign-out")) {
      const id = /^aps_([0-9a-f]{32})\./.exec(pass[SESSION_HEADER] ?? "")?.[1];
      if (answer.status === 200 && id) await this.store.remove("grant", id);
      return { status: answer.status, body: answer.body };
    }
    if (answer.status !== 200) return { status: answer.status, body: answer.body };
    const secret = path.endsWith("/token") ? String(answer.body.session ?? "") : pass[SESSION_HEADER] ?? "";
    const id = /^aps_([0-9a-f]{32})\./.exec(secret)?.[1];
    const grant = id ? await this.store.get("grant", id) : null;
    const connection = grant && (await this.connection(grant.account, grant.application));
    const account = grant && (await this.store.get("account", grant.account));
    const app = grant && this.registry.get(grant.application);
    if (!grant || !app || connection?.status !== "active" || account?.status !== "active" || grant.account !== answer.body.principal_id) {
      if (secret) await this.authority.call("POST", "/_authboundry/applications/sign-out", {}, { ...pass, [SESSION_HEADER]: secret }).catch(() => {});
      return path.endsWith("/token")
        ? { status: 400, body: { outcome: "INVALID_GRANT", reason: "the code is invalid, expired or already used" } }
        : { status: 401, body: { error: "denied", reason: "principal_session_invalid", message: "principal session is unknown, expired or revoked" } };
    }
    const shared = this.shared(app, connection.share);
    const { email, email_verified, ...rest } = answer.body;
    return { status: 200, body: { ...rest, ...(shared.includes("email") && email ? { email, email_verified } : {}), ...(shared.includes("name") && account.name ? { name: account.name } : {}) } };
  }
}
