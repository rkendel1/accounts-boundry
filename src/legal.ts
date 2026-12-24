/**
 * The legal documents: files in `legal/<document>/`, one `document.json` and one Markdown file per version.
 *
 * A published version never changes. Its digest is pinned in `legal/published.json`, and the portal does not start when a
 * published text and its pin disagree: a correction is a new version. Drafts are never served. An acceptance records the
 * document, the version and the digest of the text that was shown.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "./crypto.ts";

export type Kind = "terms" | "privacy" | "cookies" | "acceptable-use" | "disclosure";
export type Status = "current" | "scheduled" | "archived";
export interface Version {
  version: string;
  /** Dates are UTC days, YYYY-MM-DD. */
  published: string;
  effective: string;
  /** A material change: people who accepted an earlier version are asked again. */
  material: boolean;
  summary: string;
  /** Where the approved text came from. */
  source: string;
  body: string;
  digest: string;
}
export interface Document {
  id: string;
  title: string;
  kind: Kind;
  /** "all": every Boundry consumer application. Otherwise the applications it supplements. */
  applies_to: "all" | string[];
  /** Whether people must accept it, or are only shown it. */
  acceptance: "required" | "notice";
  /** Newest first. */
  versions: Version[];
}
export interface Acceptance { document: string; version: string; digest: string; accepted_at: string; application: string | null }

export class LegalError extends Error {}
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const isDay = (value: string) => DAY.test(value) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);

export function parseVersion(source: string): Omit<Version, "digest"> & { status: "draft" | "published" } {
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]+)$/.exec(source.replaceAll("\r\n", "\n"));
  if (!match) throw new LegalError("needs front matter between --- lines, then the text");
  const meta: Record<string, string> = {};
  for (const line of match[1]!.split("\n")) {
    const at = line.indexOf(":");
    if (at < 1) throw new LegalError(`front matter line is not "name: value": ${line}`);
    meta[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  for (const name of ["version", "status", "published", "effective", "material", "summary", "source"]) if (!meta[name]) throw new LegalError(`${name} is required`);
  if (!/^[0-9A-Za-z][0-9A-Za-z.-]{0,30}$/.test(meta.version!)) throw new LegalError("version is letters, digits, dots and dashes");
  if (meta.status !== "draft" && meta.status !== "published") throw new LegalError("status is draft or published");
  if (!isDay(meta.published!) || !isDay(meta.effective!)) throw new LegalError("published and effective are dates (YYYY-MM-DD)");
  if (meta.material !== "true" && meta.material !== "false") throw new LegalError("material is true or false");
  return { version: meta.version!, status: meta.status, published: meta.published!, effective: meta.effective!, material: meta.material === "true", summary: meta.summary!, source: meta.source!, body: match[2]!.trim() };
}

/** Everything a person relies on is in the digest: the text and the dates and flags that decide how it applies. */
export const digestOf = (document: string, v: Omit<Version, "digest" | "summary" | "source">) =>
  sha256(JSON.stringify([document, v.version, v.published, v.effective, v.material, v.body]));

export class Legal {
  readonly documents: Document[];
  constructor(documents: Document[]) {
    this.documents = documents;
  }
  get(id: string) {
    return this.documents.find((document) => document.id === id);
  }
  /** The version in force: the latest one already effective. */
  current(document: Document, now = new Date()): Version | undefined {
    const today = now.toISOString().slice(0, 10);
    return document.versions.find((v) => v.effective <= today);
  }
  status(document: Document, version: Version, now = new Date()): Status {
    const current = this.current(document, now);
    if (current === version) return "current";
    return version.effective > now.toISOString().slice(0, 10) ? "scheduled" : "archived";
  }
  /** Boundry-wide documents, plus those of one application when given. */
  applying(application?: string): Document[] {
    return this.documents.filter((d) => d.applies_to === "all" || (application !== undefined && d.applies_to.includes(application)));
  }
  supplements(application: string): Document[] {
    return this.documents.filter((d) => d.applies_to !== "all" && d.applies_to.includes(application));
  }
  /** Sign-up opens only when Boundry-wide terms and a privacy policy are in force. */
  ready(now = new Date()): boolean {
    return (["terms", "privacy"] as const).every((kind) => this.documents.some((d) => d.kind === kind && d.applies_to === "all" && this.current(d, now)));
  }
  /**
   * What a person still has to accept. Accepted: a version as new as the latest material one in force, with the text it had.
   */
  outstanding(acceptances: Acceptance[], application?: string, now = new Date()): Array<{ document: Document; version: Version; renewed: boolean }> {
    const list = [];
    for (const document of this.applying(application)) {
      if (document.acceptance !== "required") continue;
      const version = this.current(document, now);
      if (!version) continue;
      const mine = acceptances.filter((a) => a.document === document.id);
      const at = document.versions.indexOf(version);
      const material = document.versions.findIndex((v, i) => i >= at && v.material);
      const floor = material === -1 ? document.versions.length - 1 : material;
      const accepted = document.versions.some((v, i) => i <= floor && mine.some((a) => a.version === v.version && a.digest === v.digest));
      if (!accepted) list.push({ document, version, renewed: mine.length > 0 });
    }
    return list;
  }
}

export function loadLegal(dir: string, options: { applications?: string[]; pins?: "check" | "ignore" } = {}): Legal {
  const pinFile = join(dir, "published.json");
  const pins: Record<string, string> = existsSync(pinFile) ? JSON.parse(readFileSync(pinFile, "utf8")) : {};
  const seen = new Set<string>();
  const documents: Document[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
    const fail = (message: string): never => { throw new LegalError(`legal/${entry.name}: ${message}`); };
    if (!/^[a-z][a-z0-9-]{1,60}$/.test(entry.name)) fail("directory names are lowercase letters, digits and dashes");
    const meta = JSON.parse(readFileSync(join(dir, entry.name, "document.json"), "utf8"));
    if (typeof meta.title !== "string" || !meta.title) fail("title is required");
    if (!["terms", "privacy", "cookies", "acceptable-use", "disclosure"].includes(meta.kind)) fail("unknown kind");
    if (meta.acceptance !== "required" && meta.acceptance !== "notice") fail("acceptance is required or notice");
    if (meta.applies_to !== "all" && !(Array.isArray(meta.applies_to) && meta.applies_to.length)) fail('applies_to is "all" or a list of application ids');
    if (options.applications && meta.applies_to !== "all") for (const id of meta.applies_to) if (!options.applications.includes(id)) fail(`applies to ${id}, which is not in the registry`);
    const versions: Version[] = [];
    for (const file of readdirSync(join(dir, entry.name)).filter((name) => name.endsWith(".md")).sort()) {
      let parsed;
      try { parsed = parseVersion(readFileSync(join(dir, entry.name, file), "utf8")); } catch (error) { return fail(`${file}: ${(error as Error).message}`); }
      const { status, ...version } = parsed;
      if (`${version.version}.md` !== file) fail(`${file}: version ${version.version} must match the file name`);
      if (status === "draft") continue;
      const digest = digestOf(entry.name, version);
      const key = `${entry.name}@${version.version}`;
      seen.add(key);
      if (options.pins !== "ignore" && pins[key] !== digest) fail(`${file} ${pins[key] ? "was changed after it was published; publish a new version instead" : "is not pinned in published.json (npm run legal:lock)"}`);
      versions.push({ ...version, digest });
    }
    versions.sort((a, b) => b.effective.localeCompare(a.effective) || b.published.localeCompare(a.published) || b.version.localeCompare(a.version, "en", { numeric: true }));
    documents.push({ id: entry.name, title: meta.title, kind: meta.kind, applies_to: meta.applies_to, acceptance: meta.acceptance, versions });
  }
  // A published version is history people may have accepted: it cannot disappear either.
  if (options.pins !== "ignore") for (const key of Object.keys(pins)) if (!seen.has(key)) throw new LegalError(`legal: ${key} was published and is now missing`);
  return new Legal(documents);
}

export const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The Markdown legal texts use: headings, paragraphs, lists, bold, and https or mailto links. Everything else is text. */
export function renderText(body: string): string {
  const inline = (text: string) => escapeHtml(text)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/\[([^\]]+)\]\((https:\/\/[^\s)]+|mailto:[^\s)]+|\/[^\s)]*)\)/g, '<a href="$2">$1</a>');
  return body.split(/\n{2,}/).map((block) => {
    const heading = /^(#{2,3}) (.+)$/.exec(block);
    if (heading) {
      const id = heading[2]!.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      return `<h${heading[1]!.length} id="${id}">${inline(heading[2]!)}</h${heading[1]!.length}>`;
    }
    const lines = block.split("\n");
    if (lines.every((line) => line.startsWith("- "))) return `<ul>${lines.map((line) => `<li>${inline(line.slice(2))}</li>`).join("")}</ul>`;
    return `<p>${inline(lines.join(" "))}</p>`;
  }).join("\n");
}
