/**
 * Deletion and export across applications.
 *
 * A request is a list of steps, one per system that holds something about the person. A step is complete only when that
 * system said so; a request is complete only when every step is. Requests survive restarts, are delivered until answered,
 * and are the same request however many times they are delivered (docs/INTEGRATION.md).
 */
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Authority } from "./authority.ts";
import { AuthorityUnavailable } from "./authority.ts";
import { lifecycleSecret, open, seal, sha256, sign, token } from "./crypto.ts";
import type { Application, Registry } from "./registry.ts";
import type { LifecycleRequest, Step, Store } from "./store.ts";

const MINUTE = 60_000;
/** After an unanswered or unfinished delivery: 1 min, 5 min, 15 min, 1 h, 6 h, then daily, without end. */
const RETRY = [1, 5, 15, 60, 360, 1440].map((minutes) => minutes * MINUTE);
/** Unanswered for this long, a step is shown as needing attention. It keeps being retried. */
export const ATTENTION_AFTER = 7 * 24 * 60 * MINUTE;
export const EXPORT_KEPT = 7 * 24 * 60 * MINUTE;
const MAX_EXPORT_BYTES = 10 * 1024 * 1024;

export interface LifecycleOptions {
  store: Store; registry: Registry; authority: Authority;
  keys: { seal: Buffer; lifecycle: Buffer };
  dataPath: string; fetch?: typeof fetch; now?: () => number;
  log?: (event: string, detail: Record<string, unknown>) => void;
}

const step = (target: string, name: string, now: number): Step => ({ target, name, state: "pending", attempts: 0, next_at: now, detail: "", finished_at: null, retained: [] });
const iso = (at: number) => new Date(at).toISOString();

export class Lifecycle {
  readonly #o: LifecycleOptions;
  #timer: NodeJS.Timeout | null = null;
  #running: Promise<void> | null = null;
  constructor(options: LifecycleOptions) {
    this.#o = options;
  }
  #now = () => (this.#o.now ?? Date.now)();
  #log(event: string, detail: Record<string, unknown>) {
    this.#o.log?.(event, detail);
  }

  start(intervalMs: number) {
    this.#timer = setInterval(() => void this.tick(), intervalMs);
    this.#timer.unref();
  }
  async stop() {
    if (this.#timer) clearInterval(this.#timer);
    await this.#running;
  }

  /** The person's own request of this kind that is not finished. */
  async open(principal: string, type: LifecycleRequest["type"], application?: string) {
    return (await this.#o.store.all("request", { principal, type })).find((r) => (r.status === "in_progress" || r.status === "confirming") && (!application || r.steps.some((s) => s.target === application)));
  }

  /** Remove one application's data. The Boundry account and every other application are not involved. */
  async removeApplication(principal: string, app: Application): Promise<LifecycleRequest> {
    return this.#o.store.exclusive(`person:${principal}`, async () => {
      const existing = await this.open(principal, "app_deletion", app.id);
      if (existing) return existing;
      const connection = await this.#o.store.get("connection", `${principal}:${app.id}`);
      if (!connection) throw new Error("not connected");
      // Its sign-ins end now, whatever the application answers and whenever it does.
      await this.#endGrants(principal, app.id);
      await this.#o.store.put("connection", { ...connection, status: "removing" });
      const request = this.#request("app_deletion", principal, [step(app.id, app.name, this.#now())]);
      await this.#o.store.put("request", request);
      this.#log("app_deletion.requested", { request: request.id, application: app.id });
      return request;
    });
  }

  async requestExport(principal: string): Promise<LifecycleRequest> {
    return this.#o.store.exclusive(`person:${principal}`, async () => {
      const existing = await this.open(principal, "export");
      if (existing) return existing;
      const connections = await this.#o.store.all("connection", { account: principal, status: "active" });
      const steps = connections.map((c) => this.#o.registry.get(c.application)).filter((app) => app?.lifecycle?.exports).map((app) => step(app!.id, app!.name, this.#now()));
      const request = this.#request("export", principal, [{ ...step("accounts", "Boundry Accounts", this.#now()), state: "pending" }, ...steps]);
      await this.#o.store.put("request", request);
      return request;
    });
  }

  /**
   * Delete the whole account. `credential` is from a sign-in made for this request (the person typed their password).
   * AuthBoundry deletes the identity first: from then on nobody can sign in as this person anywhere, and the applications are
   * told by principal id. If AuthBoundry refuses, nothing has been deleted.
   */
  async deleteAccount(principal: string, credential: string): Promise<{ request: LifecycleRequest; receipt: string }> {
    return this.#o.store.exclusive(`person:${principal}`, async () => {
      if (await this.open(principal, "account_deletion")) throw new Error("already being deleted");
      const account = await this.#o.store.get("account", principal);
      if (!account) throw new Error("no such account");
      const receipt = token();
      const now = this.#now();
      const connections = await this.#o.store.all("connection", { account: principal });
      const apps = connections.map((c) => step(c.application, this.#o.registry.get(c.application)?.name ?? c.application, now));
      const request: LifecycleRequest = {
        ...this.#request("account_deletion", principal, [step("identity", "Your sign-in (email address and password)", now), step("accounts", "Boundry Accounts", now), ...apps]),
        status: "confirming", receipt: sha256(receipt), credential: seal(this.#o.keys.seal, "deletion", credential),
      };
      await this.#o.store.put("account", { ...account, status: "deleting" });
      await this.#o.store.put("request", request);
      this.#log("account_deletion.requested", { request: request.id, applications: apps.length });
      await this.#advance(request);
      return { request, receipt };
    });
  }

  async byReceipt(receipt: string): Promise<LifecycleRequest | null> {
    return (await this.#o.store.all("request", { receipt: sha256(receipt) }))[0] ?? null;
  }

  #request(type: LifecycleRequest["type"], principal: string, steps: Step[]): LifecycleRequest {
    return { id: `req_${token(18)}`, type, principal, status: "in_progress", refusal: null, created_at: iso(this.#now()), finished_at: null, receipt: null, credential: null, steps };
  }
  async #endGrants(principal: string, application?: string) {
    for (const grant of await this.#o.store.all("grant", application ? { account: principal, application } : { account: principal })) await this.#o.store.remove("grant", grant.id);
  }

  /** Do everything that is due. Safe to call at any time; one pass runs at a time. */
  async tick(): Promise<void> {
    this.#running ??= (async () => {
      try {
        const open = (await this.#o.store.all("request")).filter((r) => r.status === "in_progress" || r.status === "confirming");
        await Promise.all(open.map((r) => this.#o.store.exclusive(`person:${r.principal}`, async () => {
          const fresh = await this.#o.store.get("request", r.id);
          if (fresh && (fresh.status === "in_progress" || fresh.status === "confirming")) await this.#advance(fresh);
        }).catch((error) => this.#log("lifecycle.error", { request: r.id, error: String(error) }))));
        await this.#sweep();
      } finally {
        this.#running = null;
      }
    })();
    return this.#running;
  }

  async #advance(request: LifecycleRequest): Promise<void> {
    if (request.status === "confirming" && !(await this.#confirmIdentity(request))) return;
    if (request.status !== "in_progress") return;
    const mine = request.steps.find((s) => s.target === "accounts" && s.state !== "completed");
    if (mine) await this.#ownStep(request, mine);
    await Promise.all(request.steps.filter((s) => s.target !== "accounts" && s.target !== "identity" && s.state !== "completed" && s.state !== "failed" && s.next_at <= this.#now()).map((s) => this.#deliver(request, s)));
    if (request.steps.every((s) => s.state === "completed" || s.state === "failed")) {
      request.status = "completed";
      request.finished_at = iso(this.#now());
      this.#log(`${request.type}.completed`, { request: request.id });
    }
    await this.#o.store.put("request", request);
    if (request.type === "app_deletion" && request.status === "completed" && request.principal) await this.#o.store.remove("connection", `${request.principal}:${request.steps[0]!.target}`);
    if (request.type !== "export" && request.status === "completed") {
      // Once the account is gone, its finished requests are records of what was done, no longer of who asked.
      if (!(await this.#o.store.get("account", request.principal))) {
        for (const done of (await this.#o.store.all("request", { principal: request.principal })).filter((r) => r.finished_at)) await this.#o.store.put("request", { ...done, principal: "" });
        request.principal = "";
      }
      await this.#o.store.erase();
    }
  }

  /** Ask AuthBoundry to delete the identity until it answers. True once it is gone. */
  async #confirmIdentity(request: LifecycleRequest): Promise<boolean> {
    const identity = request.steps[0]!;
    if (identity.next_at > this.#now()) return false;
    const credential = request.credential && open(this.#o.keys.seal, "deletion", request.credential);
    let answer: Awaited<ReturnType<Authority["deleteAccount"]>>;
    try {
      answer = credential ? await this.#o.authority.deleteAccount(credential) : { result: "refused", reason: "proof_unreadable" };
      // The first attempt can only be refused or done. `gone` on a later one means an earlier attempt, whose answer was
      // lost, did delete it: this session was minutes old and ends only with the account.
      if (answer.result === "gone" && identity.attempts === 0) answer = { result: "refused", reason: "invalid_session" };
      if (answer.result === "gone" && (await this.#o.authority.session(credential!))) throw new AuthorityUnavailable("contradictory answers");
    } catch (error) {
      if (!(error instanceof AuthorityUnavailable)) throw error;
      identity.attempts += 1;
      identity.next_at = this.#now() + 15_000;
      identity.detail = "The sign-in service has not answered yet. We keep asking.";
      await this.#o.store.put("request", request);
      return false;
    }
    request.credential = null;
    if (answer.result === "refused") {
      request.status = "refused";
      request.refusal = answer.reason;
      request.finished_at = iso(this.#now());
      identity.state = "failed";
      await this.#o.store.put("request", request);
      const account = await this.#o.store.get("account", request.principal);
      if (account) await this.#o.store.put("account", { ...account, status: "active" });
      this.#log("account_deletion.refused", { request: request.id, reason: answer.reason });
      return false;
    }
    Object.assign(identity, { state: "completed", detail: "", finished_at: iso(this.#now()), attempts: identity.attempts + 1 });
    request.status = "in_progress";
    await this.#o.store.put("request", request);
    return true;
  }

  /** What this portal itself holds. */
  async #ownStep(request: LifecycleRequest, own: Step): Promise<void> {
    const { store } = this.#o;
    const principal = request.principal;
    if (request.type === "export") {
      const account = await store.get("account", principal);
      const strip = <T extends object>(record: T, ...keys: string[]) => Object.fromEntries(Object.entries(record).filter(([key]) => ![...keys, "__version"].includes(key)));
      this.#writeExport(request.id, "accounts", {
        account: account && strip(account),
        applications: (await store.all("connection", { account: principal })).map((c) => strip(c, "account")),
        legal_acceptances: (await store.all("acceptance", { account: principal })).map((a) => strip(a, "account")),
        signed_in_browsers: (await store.all("browser_session", { account: principal })).map((s) => strip(s, "account", "credential", "id")),
      });
    } else {
      await this.#endGrants(principal);
      for (const s of await store.all("browser_session", { account: principal })) await store.remove("browser_session", s.id);
      for (const c of await store.all("connection", { account: principal })) await store.remove("connection", c.id);
      for (const r of await store.all("request", { principal, type: "export" })) { this.#dropExport(r.id); await store.remove("request", r.id); }
      // Which terms were accepted, and when, is evidence that is kept, without the address or name, under this request. The
      // same address signing up later gets the same principal id, so it must not stay under that id.
      for (const a of await store.all("acceptance", { account: principal })) {
        await store.put("acceptance", { ...a, id: `${request.id}:${a.document}:${a.version}`, account: request.id });
        await store.remove("acceptance", a.id);
        own.retained = [{ category: "Record of accepted terms", reason: "Which versions were accepted and when, without your name or email address." }];
      }
      await store.remove("account", principal);
    }
    Object.assign(own, { state: "completed", finished_at: iso(this.#now()), attempts: own.attempts + 1 });
  }

  async #deliver(request: LifecycleRequest, s: Step): Promise<void> {
    const app = this.#o.registry.get(s.target);
    s.attempts += 1;
    s.next_at = this.#now() + RETRY[Math.min(s.attempts - 1, RETRY.length - 1)]!;
    if (!app?.lifecycle) {
      s.detail = "This application is no longer registered. We are following up by hand.";
      this.#log("lifecycle.undeliverable", { request: request.id, application: s.target });
      return;
    }
    const isExport = request.type === "export";
    const body = JSON.stringify({
      type: isExport ? "account.export.requested" : "account.deletion.requested",
      request_id: request.id, application: app.id, principal_id: request.principal,
      scope: request.type === "account_deletion" ? "account" : "application",
      requested_at: request.created_at,
    });
    const id = `${request.id}.${app.id}`;
    const timestamp = Math.floor(Date.now() / 1000);
    let status = 0;
    let answer: any = null;
    try {
      const response = await (this.#o.fetch ?? fetch)(app.lifecycle.url, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(15_000), body,
        headers: { "content-type": "application/json", "webhook-id": id, "webhook-timestamp": String(timestamp), "webhook-signature": sign(lifecycleSecret(this.#o.keys.lifecycle, app.id, app.lifecycle.secret_generation), id, timestamp, body) },
      });
      status = response.status;
      const raw = Buffer.from(await response.arrayBuffer());
      if (raw.length <= MAX_EXPORT_BYTES) answer = JSON.parse(raw.toString("utf8"));
    } catch { /* unreachable, slow, or not JSON: no answer */ }
    // Only an answer to this request counts. Any other 200 (a login page, a proxy) is no answer.
    const ours = answer && typeof answer === "object" && answer.request_id === request.id;
    if (status === 200 && ours && answer.status === "completed" && (!isExport || (answer.data && typeof answer.data === "object"))) {
      if (isExport) this.#writeExport(request.id, app.id, answer.data);
      s.retained = (Array.isArray(answer.retained) ? answer.retained : []).slice(0, 20).map((r: any) => ({ category: String(r?.category ?? "").slice(0, 120), reason: String(r?.reason ?? "").slice(0, 400) })).filter((r: { category: string }) => r.category);
      Object.assign(s, { state: "completed", detail: "", finished_at: iso(this.#now()) });
    } else if ((status === 200 || status === 202) && ours && answer.status === "processing") {
      s.state = "processing";
      s.detail = "";
    } else {
      s.detail = `${app.name} has not confirmed yet. We keep asking.`;
      // An export that cannot be complete is still worth having; a deletion is never given up on.
      if (isExport && Date.parse(request.created_at) + ATTENTION_AFTER < this.#now()) Object.assign(s, { state: "failed", detail: `${app.name} did not answer, so its data is not included.`, finished_at: iso(this.#now()) });
      this.#log("lifecycle.unanswered", { request: request.id, application: app.id, status, attempts: s.attempts });
    }
  }

  // Exports are files, not database records, so that removing one removes it.
  #exportDir = (request: string) => join(this.#o.dataPath, "exports", request);
  #writeExport(request: string, target: string, data: unknown) {
    mkdirSync(this.#exportDir(request), { recursive: true, mode: 0o700 });
    writeFileSync(join(this.#exportDir(request), target), seal(this.#o.keys.seal, `export:${request}`, JSON.stringify(data)), { mode: 0o600 });
  }
  #dropExport(request: string) {
    rmSync(this.#exportDir(request), { recursive: true, force: true });
  }
  readExport(request: LifecycleRequest): string | null {
    try {
      const data = Object.fromEntries(readdirSync(this.#exportDir(request.id)).sort().map((name) => [name, JSON.parse(open(this.#o.keys.seal, `export:${request.id}`, readFileSync(join(this.#exportDir(request.id), name), "utf8")) ?? "null")]));
      return JSON.stringify({ request_id: request.id, requested_at: request.created_at, ...data }, null, 2);
    } catch { return null; }
  }

  async #sweep() {
    const now = this.#now();
    for (const r of await this.#o.store.all("request", { type: "export", status: "completed" })) if (Date.parse(r.finished_at!) + EXPORT_KEPT < now) { this.#dropExport(r.id); await this.#o.store.remove("request", r.id); }
    try { for (const name of readdirSync(join(this.#o.dataPath, "exports"))) if (statSync(this.#exportDir(name)).mtimeMs + 4 * EXPORT_KEPT < now) this.#dropExport(name); } catch { /* no exports yet */ }
    for (const g of await this.#o.store.all("grant")) if (g.expires_at * 1000 < now) await this.#o.store.remove("grant", g.id);
    for (const s of await this.#o.store.all("browser_session")) if (s.expires_at * 1000 < now) await this.#o.store.remove("browser_session", s.id);
  }
}
