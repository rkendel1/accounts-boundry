/**
 * What this portal itself is responsible for remembering, in its own embedded FeltDB. Identities, passwords and verified
 * addresses are AuthBoundry's and are not here; application data is each application's and is not here either.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { createFeltDB } from "@feltdb/core";
import type { Acceptance } from "./legal.ts";
import type { Attribute } from "./registry.ts";

/** One person's relationship with Boundry. The id is AuthBoundry's principal id. */
export interface Account { id: string; email: string; name: string; status: "active" | "deleting"; created_at: string }
/** A signed-in browser. The id is the SHA-256 of the cookie; the AuthBoundry credential is sealed. */
export interface BrowserSession { id: string; account: string; credential: string; device: string; created_at: string; seen_at: string; expires_at: number }
/** One person's connection to one application. */
export interface Connection { id: string; account: string; application: string; status: "active" | "removing"; share: Attribute[]; connected_at: string; last_sign_in_at: string }
/** One application sign-in: ties AuthBoundry's application session to the connection it was made under. */
export interface Grant { id: string; account: string; application: string; created_at: string; expires_at: number }
export interface AcceptanceRecord extends Acceptance { id: string; account: string; title: string }
export type StepState = "pending" | "processing" | "completed" | "failed";
export interface Step {
  /** An application id, or "identity" (AuthBoundry) or "accounts" (this portal). */
  target: string;
  name: string;
  state: StepState;
  attempts: number;
  next_at: number;
  detail: string;
  finished_at: string | null;
  /** What the application says it must keep, in its own words. */
  retained: Array<{ category: string; reason: string }>;
}
export interface LifecycleRequest {
  id: string;
  type: "app_deletion" | "account_deletion" | "export";
  principal: string;
  /** "confirming": AuthBoundry has not yet answered the identity deletion. "refused": nothing was deleted. */
  status: "confirming" | "in_progress" | "completed" | "refused";
  refusal: string | null;
  created_at: string;
  finished_at: string | null;
  /** SHA-256 of the link that shows a deletion's progress once there is no account to sign in to. */
  receipt: string | null;
  /** Sealed proof of the fresh sign-in, only while AuthBoundry's answer is outstanding. */
  credential: string | null;
  steps: Step[];
}

interface Tables {
  account: Account; browser_session: BrowserSession; connection: Connection; grant: Grant; acceptance: AcceptanceRecord; request: LifecycleRequest;
}
type Db = Awaited<ReturnType<typeof createFeltDB>>;

export class Store {
  readonly #db: Db;
  readonly #locks = new Map<string, Promise<unknown>>();
  private constructor(db: Db) {
    this.#db = db;
  }
  static async open(path: string): Promise<Store> {
    mkdirSync(path, { recursive: true, mode: 0o700 });
    const db = await createFeltDB({ mode: "local", namespace: "boundry-accounts", path: join(path, "feltdb") });
    // FELTDB_* variables in the environment must never send people's data to another database.
const { storage, durable } = (db as any).runtimeInfo ?? {};
    if (storage !== "file" || durable !== true) throw new Error(`the store must be a local file database, not ${storage}`);
    return new Store(db);
  }
  #table(name: string): any {
    return this.#db.collection(name);
  }
  async get<K extends keyof Tables>(table: K, id: string): Promise<Tables[K] | null> {
    return (await this.#table(table).get(id)) ?? null;
  }
  async put<K extends keyof Tables>(table: K, record: Tables[K]): Promise<void> {
    const { __version, ...value } = record as Tables[K] & { __version?: number };
    await this.#table(table).put(value, value.id);
  }
  async remove(table: keyof Tables, id: string): Promise<void> {
    // FeltDB refuses to delete what is not there; removing twice is not an error here.
    if (await this.#table(table).get(id)) await this.#table(table).delete(id);
  }
  async all<K extends keyof Tables>(table: K, match: Partial<Tables[K]> = {}): Promise<Tables[K][]> {
    const wanted = Object.entries(match);
    return ((await this.#table(table).all()) as Tables[K][]).filter((record) => wanted.every(([key, value]) => (record as any)[key] === value));
  }
  /** Run one at a time per key. This process is the database's only writer, so this is enough for read-then-write. */
  async exclusive<T>(key: string, work: () => Promise<T>): Promise<T> {
    const before = this.#locks.get(key) ?? Promise.resolve();
    const run = before.catch(() => {}).then(work);
    const settled = run.catch(() => {});
    this.#locks.set(key, settled);
    try { return await run; } finally { if (this.#locks.get(key) === settled) this.#locks.delete(key); }
  }
  /**
   * Make deletions physical. FeltDB keeps an operation history, which would still hold a deleted person's address; this drops
   * the history and rewrites the files. Twice, because the first pass leaves the previous journal behind.
   */
  async erase(): Promise<void> {
    await this.exclusive("erase", async () => { for (let i = 0; i < 2; i++) await this.#db.compact({ retainOperations: 0 }); });
  }
  async close(): Promise<void> {
    await this.#db.close();
  }
}
