/**
 * AuthBoundry, spoken over HTTP. It is the only identity authority: it holds identities, passwords, email verification,
 * sessions and sign-in codes. This portal holds none of those, and every answer here is AuthBoundry's own.
 * Unreachable, slow or malformed is `AuthorityUnavailable`, never a "yes" and never a "no".
 */
export class AuthorityUnavailable extends Error {}

export interface AuthorityOptions {
  url: string;
  tenant: string;
  application: string;
  returnPath: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}
export interface Answer { status: number; body: Record<string, unknown>; location: string | null }
export interface Person { principal: string; email: string; expiresAt: number }

export const CHECK_HEADER = "x-authboundry-check-credential";
export const SESSION_HEADER = "x-authboundry-principal-session";
export const FRONTED = ["/_authboundry/applications/sign-in/token", "/_authboundry/applications/session", "/_authboundry/applications/sign-out"];
export const SIGN_IN_PATH = "/_authboundry/applications/sign-in";

const text = (value: unknown) => (typeof value === "string" && value ? value : null);

export class Authority {
  readonly #o: AuthorityOptions;
  constructor(options: AuthorityOptions) {
    this.#o = options;
  }

  async call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Answer> {
    let response: Response;
    let raw: string;
    try {
      response = await (this.#o.fetch ?? fetch)(new URL(path, this.#o.url), {
        method,
        redirect: "manual",
        signal: AbortSignal.timeout(this.#o.timeoutMs ?? 10_000),
        headers: { accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      raw = await response.text();
    } catch {
      throw new AuthorityUnavailable(`AuthBoundry did not answer ${path}`);
    }
    if (response.status >= 500) throw new AuthorityUnavailable(`AuthBoundry answered ${response.status} to ${path}`);
    let parsed: unknown = null;
    try { parsed = JSON.parse(raw); } catch { /* not JSON */ }
    return { status: response.status, body: parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}, location: response.headers.get("location") };
  }

  #account(path: string, body: Record<string, unknown>, headers?: Record<string, string>) {
    return this.call("POST", path, { application: this.#o.application, connector: "local", tenant: this.#o.tenant, ...body }, headers);
  }
  #bearer = (credential: string) => ({ authorization: `Bearer ${credential}` });

  /** "created" also when an unverified account is waiting; "exists" is for this server only and is never shown to a visitor. */
  async signUp(email: string, password: string): Promise<{ result: "created" | "exists" } | { result: "password_rejected"; code: string } | { result: "failed" }> {
    const { status, body } = await this.#account("/_authboundry/browser/signup", { username: email, email, password });
    if (status === 200) return { result: "created" };
    if (body.reason === "account_exists") return { result: "exists" };
    if (body.reason === "password_rejected") return { result: "password_rejected", code: String(body.message) };
    return { result: "failed" };
  }

  async signIn(email: string, password: string): Promise<{ credential: string } | { refused: "email_not_verified" | "password_expired" | "authentication_failed" }> {
    const { status, body } = await this.#account("/_authboundry/browser/credentials", { username: email, password, return_to: this.#o.returnPath });
    const credential = text(body.credential);
    if (status === 200 && credential) return { credential };
    if (status === 401) return { refused: body.reason === "email_not_verified" || body.reason === "password_expired" ? body.reason : "authentication_failed" };
    throw new AuthorityUnavailable(`AuthBoundry refused this portal: ${String(body.reason ?? status)}`);
  }

  /** Who the credential belongs to now, or null when AuthBoundry no longer accepts it. */
  async session(credential: string): Promise<Person | null> {
    const { status, body } = await this.call("GET", "/auth/session", undefined, this.#bearer(credential));
    if (status === 401) return null;
    const principal = body.principal as { id?: unknown } | string | undefined;
    const id = text(typeof principal === "string" ? principal : principal?.id);
    const session = body.session as { expires_at?: unknown } | undefined;
    const email = text(body.email);
    if (status !== 200 || !id || typeof session?.expires_at !== "number") throw new AuthorityUnavailable("AuthBoundry's session answer was not understood");
    // This portal only signs in verified addresses, so a session without one is not one of ours.
    if (!email || body.email_verified !== true) return null;
    return { principal: id, email, expiresAt: session.expires_at };
  }

  async signOut(credential: string): Promise<void> {
    await this.call("POST", "/auth/sign-out", {}, this.#bearer(credential));
  }
  async forgotPassword(email: string): Promise<void> {
    await this.#account("/_authboundry/browser/password/forgot", { username: email });
  }
  async resendVerification(email: string): Promise<void> {
    await this.#account("/_authboundry/browser/email/verification", { username: email });
  }
  async verifyEmail(token: string): Promise<boolean> {
    return (await this.call("POST", "/auth/email/verification", { token })).status < 300;
  }
  async resetPassword(token: string, password: string): Promise<{ ok: true } | { ok: false; code: string | null }> {
    return this.#passwordAnswer(await this.call("POST", "/auth/password/reset", { token, new_password: password }));
  }
  /** Ends every session of the identity, this one included. */
  async changePassword(credential: string, email: string, current: string, next: string): Promise<{ ok: true } | { ok: false; code: string | null }> {
    return this.#passwordAnswer(await this.call("POST", "/auth/password/change", { tenant: this.#o.tenant, connector: "local", username: email, current_password: current, new_password: next }, this.#bearer(credential)));
  }
  #passwordAnswer({ status, body }: Answer): { ok: true } | { ok: false; code: string | null } {
    return status < 300 ? { ok: true } : { ok: false, code: /PASSWORD_[A-Z_]+/.exec(JSON.stringify(body))?.[0] ?? null };
  }

  /** Whether this AuthBoundry can delete an account at its holder's request. An older one has no such route (404). */
  async supportsDeletion(): Promise<boolean> {
    return (await this.#account("/_authboundry/browser/account/delete", {})).status === 401;
  }
  /** Delete the account the (freshly issued) credential belongs to. `gone`: AuthBoundry no longer knows the session. */
  async deleteAccount(credential: string): Promise<{ result: "deleted" | "gone" } | { result: "refused"; reason: string }> {
    const { status, body } = await this.#account("/_authboundry/browser/account/delete", {}, this.#bearer(credential));
    if (status === 200 && body.deleted === true) return { result: "deleted" };
    if (status === 401) return { result: "gone" };
    return { result: "refused", reason: String(body.reason ?? `http_${status}`) };
  }

  /** AuthBoundry's own application sign-in, performed for the signed-in person. Returns the URL the browser goes to next. */
  async authorize(credential: string, query: URLSearchParams): Promise<{ location: string } | { refused: string }> {
    const { status, body, location } = await this.call("GET", `${SIGN_IN_PATH}?${query}`, undefined, this.#bearer(credential));
    if (status === 303 && location && /^https?:/.test(location)) return { location };
    return { refused: String(body.reason ?? `http_${status}`) };
  }
}
