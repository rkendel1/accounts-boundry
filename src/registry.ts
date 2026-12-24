/**
 * The applications people can have a relationship with. One JSON file per application in `registry/`, reviewed like code and
 * validated in full at boot. Adding an application is adding a file: nothing else in this portal names one.
 */
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";

export const ATTRIBUTES = { email: "Email address", name: "Name" } as const;
export type Attribute = keyof typeof ATTRIBUTES;

export interface Application {
  id: string;
  name: string;
  description: string;
  /** File in `registry/icons/`. */
  icon: string;
  /**
   * `boundry`: people sign in with their Boundry account. `separate`: the application is part of the family but keeps its own
   * accounts (or none); the portal says so and links to where that data is managed.
   */
  identity: "boundry" | "separate";
  /** For `separate`: what the application uses today, in one sentence shown to people. */
  identity_note?: string;
  links: { launch: string; settings?: string; manage_data?: string; support?: string; billing?: string };
  /** What the application receives about a person, each with the reason shown when they connect. */
  attributes: Partial<Record<Attribute, { required: boolean; reason: string }>>;
  /** Exact addresses AuthBoundry may return people to. */
  redirect_uris: string[];
  /** Where deletion and export requests are delivered (docs/INTEGRATION.md). */
  lifecycle?: { url: string; exports: boolean; secret_generation: number };
  /** Policies published somewhere else that the application points people to today. Never presented as ours. */
  external_policies?: Array<{ title: string; url: string }>;
}

export class RegistryError extends Error {}

export class Registry {
  readonly #apps: Map<string, Application>;
  readonly icons: Map<string, Buffer>;
  constructor(apps: Application[], icons = new Map<string, Buffer>()) {
    this.#apps = new Map(apps.map((app) => [app.id, app]));
    this.icons = icons;
  }
  get(id: string): Application | undefined {
    return this.#apps.get(id);
  }
  all(): Application[] {
    return [...this.#apps.values()].sort((a, b) => a.name.localeCompare(b.name));
  }
  /** The only place an application's sign-in may return to: exact match, nothing normalized. */
  redirectAllowed(app: Application, uri: string): boolean {
    return app.redirect_uris.includes(uri);
  }
}

const KEYS = ["id", "name", "description", "icon", "identity", "identity_note", "links", "attributes", "redirect_uris", "lifecycle", "external_policies"];

export function parseApplication(value: unknown, development: boolean): Application {
  const fail = (message: string): never => { throw new RegistryError(message); };
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("must be an object");
  const app = value as Record<string, any>;
  for (const key of Object.keys(app)) if (!KEYS.includes(key)) fail(`unknown field ${key}`);
  const str = (value: unknown, name: string, max: number): string => (typeof value === "string" && value.trim() && value.length <= max && !/[\u0000-\u001f<>]/.test(value) ? value : fail(`${name} must be 1-${max} printable characters`));
  const url = (value: unknown, name: string, exact = false): string => {
    let parsed: URL;
    try { parsed = new URL(String(value)); } catch { return fail(`${name} must be a URL`); }
    const loopback = development && parsed.protocol === "http:" && ["127.0.0.1", "localhost"].includes(parsed.hostname);
    if ((parsed.protocol !== "https:" && !loopback) || parsed.username || parsed.password) fail(`${name} must be https without credentials`);
    if (exact && (parsed.search || parsed.hash || parsed.href !== value)) fail(`${name} must be an exact URL without a query or fragment (${parsed.origin}${parsed.pathname})`);
    return String(value);
  };
  if (typeof app.id !== "string" || !/^[a-z][a-z0-9-]{1,40}$/.test(app.id)) fail("id must be lowercase letters, digits and dashes");
  str(app.name, "name", 60);
  str(app.description, "description", 240);
  if (typeof app.icon !== "string" || !/^[a-z0-9-]+\.(svg|png)$/.test(app.icon)) fail("icon must name an svg or png in registry/icons");
  if (app.identity !== "boundry" && app.identity !== "separate") fail("identity must be boundry or separate");
  if (!app.links || typeof app.links !== "object") fail("links is required");
  for (const [name, link] of Object.entries(app.links)) {
    if (!["launch", "settings", "manage_data", "support", "billing"].includes(name)) fail(`unknown link ${name}`);
    url(link, `links.${name}`);
  }
  if (!app.links.launch) fail("links.launch is required");
  app.attributes ??= {};
  for (const [name, use] of Object.entries(app.attributes as Record<string, any>)) {
    if (!(name in ATTRIBUTES)) fail(`unknown attribute ${name}`);
    if (typeof use?.required !== "boolean") fail(`attributes.${name}.required must be true or false`);
    str(use.reason, `attributes.${name}.reason`, 200);
  }
  if (!Array.isArray((app.redirect_uris ??= []))) fail("redirect_uris must be a list");
  if (app.redirect_uris.length > 8) fail("redirect_uris holds at most 8 addresses");
  for (const uri of app.redirect_uris) url(uri, "redirect_uris", true);
  if (app.lifecycle !== undefined) {
    url(app.lifecycle?.url, "lifecycle.url");
    if (typeof app.lifecycle.exports !== "boolean") fail("lifecycle.exports must be true or false");
    if (!Number.isInteger(app.lifecycle.secret_generation) || app.lifecycle.secret_generation < 1) fail("lifecycle.secret_generation must be 1 or more");
  }
  for (const policy of app.external_policies ?? []) { str(policy?.title, "external_policies.title", 80); url(policy?.url, "external_policies.url"); }
  if (app.identity === "boundry") {
    if (!app.redirect_uris.length) fail("a boundry application needs at least one redirect_uri");
    // Nobody can be connected to an application that has no way to delete what it learns about them.
    if (!app.lifecycle) fail("a boundry application needs a lifecycle endpoint, so that deletion can reach it");
  } else {
    if (app.redirect_uris.length || app.lifecycle || Object.keys(app.attributes).length) fail("a separate application has no redirect_uris, attributes or lifecycle");
    str(app.identity_note, "identity_note", 240);
  }
  return app as Application;
}

export function loadRegistry(dir: string, development: boolean): Registry {
  const icons = new Map<string, Buffer>();
  const apps = readdirSync(dir).filter((name) => name.endsWith(".json")).sort().map((file) => {
    try {
      const app = parseApplication(JSON.parse(readFileSync(join(dir, file), "utf8")), development);
      if (`${app.id}.json` !== file) throw new RegistryError(`id ${app.id} must match the file name`);
      const icon = join(dir, "icons", app.icon);
      if (!existsSync(icon)) throw new RegistryError(`icon ${app.icon} does not exist`);
      icons.set(app.icon, readFileSync(icon));
      return app;
    } catch (error) {
      throw new RegistryError(`registry/${file}: ${(error as Error).message}`);
    }
  });
  return new Registry(apps, icons);
}
