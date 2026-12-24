/** A whole deployment for a test: AuthBoundry, this portal over HTTP, applications with their own servers, and browsers. */
import { createHash, randomBytes } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Authority } from "../../src/authority.ts";
import { register } from "../../src/cli.ts";
import { loadConfig } from "../../src/config.ts";
import { lifecycleSecret, verify } from "../../src/crypto.ts";
import { loadLegal } from "../../src/legal.ts";
import { start } from "../../src/main.ts";
import type { Application } from "../../src/registry.ts";
import { freePort, startAuthority } from "./authority.ts";

export const PASSWORD = "correct horse battery";
const SECRET = "test-secret-".repeat(4);

export interface AppServer {
  id: string; origin: string; /** AuthBoundry returns people to https addresses only, so this one is never actually opened here. */ callback: string; secret: string; webhook: string;
  /** What the application holds, by principal id. */
  data: Map<string, unknown>;
  received: any[];
  answer: (event: any) => { status: number; body: unknown };
  close(): Promise<void>;
}
async function appServer(id: string): Promise<AppServer> {
  const app: AppServer = { id, origin: "", callback: `https://${id}.example/callback`, secret: "", webhook: "", data: new Map(), received: [], close: async () => {}, answer: (event) => {
    if (event.type === "account.export.requested") return { status: 200, body: { request_id: event.request_id, status: "completed", data: { items: app.data.get(event.principal_id) ?? [] } } };
    app.data.delete(event.principal_id);
    return { status: 200, body: { request_id: event.request_id, status: "completed" } };
  } };
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      if (req.url !== "/boundry/lifecycle" || !verify(app.webhook, req.headers, raw)) return void res.writeHead(401).end("{}");
      const event = JSON.parse(raw);
      app.received.push(event);
      const { status, body } = app.answer(event);
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  app.origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  app.close = async () => { server.closeAllConnections(); await new Promise((r) => server.close(r)); };
  return app;
}

export class Browser {
  cookie = "";
  readonly base: string;
  constructor(base: string) { this.base = base; }
  async #send(path: string, init: RequestInit) {
    const response = await fetch(new URL(path, this.base), { redirect: "manual", ...init, headers: { ...(this.cookie ? { cookie: this.cookie } : {}), ...(init.headers as Record<string, string>) } });
    for (const set of response.headers.getSetCookie()) this.cookie = /Max-Age=0/.test(set) ? "" : set.split(";")[0]!;
    return { status: response.status, headers: response.headers, location: response.headers.get("location"), html: await response.text() };
  }
  get(path: string) { return this.#send(path, {}); }
  post(path: string, form: Record<string, string | string[]> = {}, headers: Record<string, string> = {}) {
    return this.#send(path, { method: "POST", headers: { origin: this.base, "content-type": "application/x-www-form-urlencoded", ...headers }, body: new URLSearchParams(Object.entries(form).flatMap(([k, v]) => [v].flat().map((x) => [k, x]))).toString() });
  }
  /** Submit the form at `path` that posts to `action`, with its hidden values, as a browser would. */
  async submit(path: string, action: string, form: Record<string, string | string[]> = {}) {
    const page = await this.get(path);
    const body = page.html.split("<form").slice(1).map((f) => f.split("</form>")[0]!).find((f) => f.includes(`action="${action}"`));
    if (!body) throw new Error(`no form for ${action} at ${path} (${page.status} ${page.location ?? ""})`);
    const hidden: Record<string, string[]> = {};
    const plain = (v: string) => v.replace(/&#(\d+);/g, (_, code) => String.fromCharCode(code)).replaceAll("&quot;", '"').replaceAll("&amp;", "&");
    for (const [tag] of body.matchAll(/<input[^>]*type="hidden"[^>]*>/g)) (hidden[/name="([^"]*)"/.exec(tag)![1]!] ??= []).push(plain(/value="([^"]*)"/.exec(tag)![1]!));
    return this.post(action, { ...hidden, ...form });
  }
}

export async function world(options: { legal?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "accounts-"));
  const [registryDir, legalDir, data] = [join(dir, "registry"), join(dir, "legal"), join(dir, "data")];
  mkdirSync(join(registryDir, "icons"), { recursive: true });
  cpSync(new URL("../../registry/icons/color-anything.svg", import.meta.url), join(registryDir, "icons", "app.svg"));
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const authority = await startAuthority(url);
  const paint = await appServer("paint");
  const notes = await appServer("notes");
  const file = (path: string, value: string | object) => { mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value)); };
  const manifest = (app: AppServer, name: string, attributes: Application["attributes"]) => ({ id: app.id, name, description: `${name}, for tests.`, icon: "app.svg", identity: "boundry", links: { launch: `${app.origin}/` }, attributes, redirect_uris: [app.callback], lifecycle: { url: `${app.origin}/boundry/lifecycle`, exports: true, secret_generation: 1 } });
  file(join(registryDir, "paint.json"), manifest(paint, "Paint", { email: { required: true, reason: "To send your prints." }, name: { required: false, reason: "To sign your pictures." } }));
  file(join(registryDir, "notes.json"), manifest(notes, "Notes", { email: { required: false, reason: "To share notes." } }));
  file(join(registryDir, "island.json"), { id: "island", name: "Island", description: "Keeps its own accounts.", icon: "app.svg", identity: "separate", identity_note: "Island has its own accounts.", links: { launch: "https://island.example/" } });
  const publish = (id: string, version: string, title: string, applies: "all" | string[], text: string, material = true) => {
    file(join(legalDir, id, "document.json"), { title, kind: id.includes("privacy") ? "privacy" : "terms", applies_to: applies, acceptance: "required" });
    file(join(legalDir, id, `${version}.md`), `---\nversion: ${version}\nstatus: published\npublished: ${version}\neffective: ${version}\nmaterial: ${material}\nsummary: ${text}\nsource: written for this test\n---\n${text}\n`);
    const pins = Object.fromEntries(loadLegal(legalDir, { pins: "ignore" }).documents.flatMap((d) => d.versions.map((v) => [`${d.id}@${v.version}`, v.digest])));
    file(join(legalDir, "published.json"), pins);
  };
  mkdirSync(legalDir);
  file(join(legalDir, "published.json"), {});
  if (options.legal !== false) {
    publish("test-terms", "2026-01-01", "Test Terms", "all", "First terms.");
    publish("test-privacy", "2026-01-01", "Test Privacy", "all", "First privacy.");
    publish("paint-terms", "2026-01-01", "Paint Terms", ["paint"], "Paint terms.");
  }
  const config = {
    ...loadConfig({ ACCOUNTS_PUBLIC_URL: url, AUTHBOUNDRY_URL: authority.url, AUTHBOUNDRY_TENANT: authority.tenant, ACCOUNTS_SECRET: SECRET, ACCOUNTS_SUPPORT_EMAIL: "support@boundry.example", ACCOUNTS_PRIVACY_EMAIL: "privacy@boundry.example", PORT: String(port), HOST: "127.0.0.1", ACCOUNTS_DATA_PATH: data, ACCOUNTS_REGISTRY_DIR: registryDir, ACCOUNTS_LEGAL_DIR: legalDir }),
    responseFloorMs: 0, workerIntervalMs: 3_600_000,
  };
  const logs: any[] = [];
  const log = (event: string, detail: Record<string, unknown> = {}) => void logs.push({ event, ...detail });
  let running = await start(config, log);
  for (const app of [paint, notes]) app.webhook = lifecycleSecret(config.keys.lifecycle, app.id, 1);

  const w = {
    url, dir, data, registryDir, legalDir, authority, paint, notes, logs, publish, config,
    get portal() { return running.portal; },
    browser: () => new Browser(url),
    // The pause lets fetch notice that its idle connections were closed.
    async restart() { await running.stop(); running = await start(config, log); await new Promise((r) => setTimeout(r, 50)); },
    async signUp(email: string, browser = new Browser(url)) {
      const sent = await browser.post("/signup", { email, password: PASSWORD });
      if (sent.status !== 303) throw new Error(`sign-up: ${sent.status} ${sent.html}`);
      const token = new URL(await authority.mailed(email, "verify")).searchParams.get("token")!;
      const entered = await browser.post("/account/verify-email", { token, email, password: PASSWORD });
      if (entered.location !== "/overview") throw new Error(`verify: ${entered.status} ${entered.html}`);
      return browser;
    },
    /** Signed up, and the Boundry-wide terms accepted. */
    async person(email: string) {
      const browser = await w.signUp(email);
      const accepted = await browser.submit("/agreements", "/agreements", { agree: "yes" });
      if (accepted.location !== "/overview") throw new Error(`agreements: ${accepted.status}`);
      return browser;
    },
    signIn: async (email: string, password = PASSWORD) => { const browser = new Browser(url); await browser.post("/signin", { email, password }); return browser; },
    /** Register the applications at AuthBoundry, as an operator does with `node src/cli.ts register`. */
    async registerApps() {
      await w.signUp("operator@boundry.example");
      const client = new Authority({ url: authority.url, tenant: authority.tenant, application: "accounts", returnPath: "/overview" });
      const session = await client.signIn("operator@boundry.example", PASSWORD);
      if ("refused" in session) throw new Error(session.refused);
      for (const app of [paint, notes]) app.secret = (await register(client, authority.tenant, session.credential, running.portal.registry.get(app.id)!)).secret!;
      return { client, session: session.credential };
    },
    startSignIn(app: AppServer, change: Record<string, string> = {}) {
      const verifier = randomBytes(32).toString("base64url");
      const query = new URLSearchParams({ application: app.id, redirect_uri: app.callback, state: randomBytes(8).toString("hex"), code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", ...change });
      return { verifier, path: `/_authboundry/applications/sign-in?${query}`, state: query.get("state")! };
    },
    async appCall(app: AppServer, path: "sign-in/token" | "session" | "sign-out", body: unknown = {}, session = "", secret = app.secret) {
      const r = await fetch(`${url}/_authboundry/applications/${path}`, { method: "POST", headers: { "content-type": "application/json", "x-authboundry-check-credential": secret, ...(session ? { "x-authboundry-principal-session": session } : {}) }, body: JSON.stringify(body) });
      return { status: r.status, body: (await r.json()) as any };
    },
    /** The whole sign-in: from the application, through the portal (connecting the first time), back with a code, redeemed. */
    async connect(browser: Browser, app: AppServer, share: string[] = []) {
      const { path, verifier, state } = w.startSignIn(app);
      let step = await browser.get(path);
      if (step.location?.startsWith("/connect")) { step = await browser.submit(step.location, "/connect", { share, agree: "yes" }); if (!step.location) throw new Error(`connect: ${step.status} ${/<main[^]*main>/.exec(step.html)}`); step = await browser.get(step.location!); }
      const back = new URL(step.location ?? "http://none/");
      if (back.origin + back.pathname !== app.callback || back.searchParams.get("state") !== state) throw new Error(`sign-in to ${app.id}: ${step.status} ${step.location} ${step.html}`);
      const redeemed = await w.appCall(app, "sign-in/token", { code: back.searchParams.get("code"), code_verifier: verifier, redirect_uri: app.callback });
      if (redeemed.status !== 200) throw new Error(`redeem: ${redeemed.status} ${JSON.stringify(redeemed.body)}`);
      return { session: redeemed.body.session as string, identity: redeemed.body, code: back.searchParams.get("code")!, verifier };
    },
    /** Everything this portal has on disk, as text. */
    disk() { const out: string[] = []; const walk = (d: string) => { for (const e of readdir(d)) e.isDirectory() ? walk(join(d, e.name)) : out.push(readFileSync(join(d, e.name), "latin1")); }; walk(data); return out.join("\n"); },
    async stop() { await running.stop(); await Promise.all([paint.close(), notes.close(), authority.stop()]); rmSync(dir, { recursive: true, force: true }); },
  };
  return w;
}
import { readdirSync } from "node:fs";
const readdir = (d: string) => readdirSync(d, { withFileTypes: true });
export type World = Awaited<ReturnType<typeof world>>;
export const until = async (what: string, check: () => boolean | Promise<boolean>) => { for (let i = 0; i < 100; i++) { if (await check()) return; await new Promise((r) => setTimeout(r, 50)); } throw new Error(`never: ${what}`); };
