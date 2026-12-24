/**
 * Operator commands:
 *
 *   node src/cli.ts validate                 check the registry and the legal documents (CI runs this)
 *   node src/cli.ts legal-lock               pin the digest of newly published versions
 *   node src/cli.ts app-secret <app>         print the secret an application verifies deletion and export requests with
 *   node src/cli.ts register <app>           register an application's sign-in at AuthBoundry, and issue its check credential
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Authority } from "./authority.ts";
import { loadConfig } from "./config.ts";
import { lifecycleSecret } from "./crypto.ts";
import { loadLegal } from "./legal.ts";
import { loadRegistry, type Application } from "./registry.ts";

const dir = (name: "registry" | "legal") => process.env[`ACCOUNTS_${name.toUpperCase()}_DIR`] ?? join(import.meta.dirname, "..", name);

/** The AuthBoundry project every consumer application is registered under. */
const PROJECT = { id: "boundry-consumer-applications", name: "Boundry consumer applications" };

/**
 * Register an application at AuthBoundry as its owner: the project, the application, its return addresses, and, unless one is
 * already active, a check credential. Safe to run again; the credential is returned only when it was issued just now.
 */
export async function register(authority: Authority, tenant: string, session: string, app: Application, rotate = false): Promise<{ secret: string | null }> {
  const call = async (method: string, path: string, body?: unknown, accept = [200, 201]) => {
    const answer = await authority.call(method, `/_authboundry/control-plane/${path}?tenant=${encodeURIComponent(tenant)}`, body, { "x-authboundry-session": session });
    if (!accept.includes(answer.status)) throw new Error(`AuthBoundry refused ${method} ${path}: ${String(answer.body.reason ?? answer.status)} ${String(answer.body.message ?? "")}`);
    return answer;
  };
  await call("POST", "organizations", { ...PROJECT, authority_tenant_id: tenant }, [200, 201, 409]);
  await call("POST", "applications", { id: app.id, project_id: PROJECT.id, name: app.name, production_url: new URL(app.links.launch).origin, environment: "production" }, [200, 201, 409]);
  // Answered only to the owner: an application of the same id held by somebody else stops here.
  const found = await call("GET", `applications/${app.id}`);
  if (found.body.project_id !== PROJECT.id) throw new Error(`AuthBoundry's application ${app.id} belongs to another project`);
  await call("POST", `applications/${app.id}/sign-in`, { redirect_uris: app.redirect_uris });
  const existing = await call("GET", `applications/${app.id}/check-credentials`);
  const active = (Array.isArray(existing.body.credentials) ? existing.body.credentials : []).some((c: { revoked_at?: unknown }) => !c.revoked_at);
  if (active && !rotate) return { secret: null };
  const issued = await call("POST", `applications/${app.id}/check-credentials`, { label: `${app.name} sign-in through Boundry Accounts` });
  if (typeof issued.body.secret !== "string") throw new Error("AuthBoundry did not return a check credential");
  return { secret: issued.body.secret };
}

async function main([command, id, flag]: string[]) {
  const registry = loadRegistry(dir("registry"), false);
  const application = () => {
    const app = registry.get(id ?? "");
    if (!app) throw new Error(`no application ${id ?? ""} in the registry`);
    if (app.identity !== "boundry") throw new Error(`${app.name} does not use Boundry accounts (identity: separate)`);
    return app;
  };
  if (command === "validate") {
    const legal = loadLegal(dir("legal"), { applications: registry.all().map((app) => app.id) });
    console.log(`${registry.all().length} applications: ${registry.all().map((app) => `${app.id} (${app.identity})`).join(", ")}`);
    for (const d of legal.documents) console.log(`${d.id}: ${d.versions.length ? d.versions.map((v) => `${v.version} ${legal.status(d, v)}`).join(", ") : "nothing published"}`);
    console.log(legal.ready() ? "Sign-up: open" : "Sign-up: closed until Boundry-wide terms and a privacy policy are in force");
  } else if (command === "legal-lock") {
    const file = join(dir("legal"), "published.json");
    const pins: Record<string, string> = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
    for (const d of loadLegal(dir("legal"), { pins: "ignore" }).documents) for (const v of d.versions) {
      const key = `${d.id}@${v.version}`;
      if (pins[key] && pins[key] !== v.digest) throw new Error(`${key} was changed after it was published. Restore it and publish a new version.`);
      if (!pins[key]) console.log(`pinned ${key}`);
      pins[key] = v.digest;
    }
    writeFileSync(file, `${JSON.stringify(Object.fromEntries(Object.entries(pins).sort()), null, 2)}\n`);
  } else if (command === "app-secret") {
    const app = application();
    console.log(lifecycleSecret(loadConfig(process.env).keys.lifecycle, app.id, app.lifecycle!.secret_generation));
  } else if (command === "register") {
    const app = application();
    const config = loadConfig(process.env);
    const [email, password] = [process.env.OPERATOR_EMAIL, process.env.OPERATOR_PASSWORD];
    if (!email || !password) throw new Error("set OPERATOR_EMAIL and OPERATOR_PASSWORD: the account that owns the consumer applications project");
    const authority = new Authority({ url: config.authorityUrl, tenant: config.tenant, application: config.relyingApplication, returnPath: config.relyingReturnPath });
    const session = await authority.signIn(email, password);
    if ("refused" in session) throw new Error(`AuthBoundry did not accept the operator: ${session.refused}`);
    try {
      const { secret } = await register(authority, config.tenant, session.credential, app, flag === "--new-credential");
      console.log(secret ? `Registered ${app.id}. Its check credential, shown once:\n${secret}` : `Registered ${app.id}. It already has an active check credential (--new-credential issues another).`);
    } finally {
      await authority.signOut(session.credential).catch(() => {});
    }
  } else throw new Error("commands: validate, legal-lock, app-secret <app>, register <app> [--new-credential]");
}
if (import.meta.main) main(process.argv.slice(2)).catch((error) => { console.error((error as Error).message); process.exit(1); });
