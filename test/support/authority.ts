/**
 * An AuthBoundry for the tests to sign in against.
 *
 * `AUTHBOUNDRY_SERVER` (path to a built `authboundry-server`) and `AUTHBOUNDRY_DIR` (the checkout it came from, for its
 * FeltDB bridge) run the whole suite against the real authority. Without them an in-process double answers the same requests
 * with the answers observed from the real one, so the suite also runs where the private binary is not available. The double
 * proves this portal's behaviour, not AuthBoundry's: a release is tested against the real server.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer as net } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { double } from "./double.ts";

export interface TestAuthority {
  kind: "real" | "double";
  url: string;
  tenant: string;
  /** The newest link of this kind mailed to the address, once one newer than `after` arrives. */
  mailed(email: string, kind: "verify" | "reset"): Promise<string>;
  mailCount(): number;
  stop(): Promise<void>;
}
export const REAL = Boolean(process.env.AUTHBOUNDRY_SERVER && process.env.AUTHBOUNDRY_DIR);
export const freePort = () => new Promise<number>((resolve) => { const s = net(); s.listen(0, "127.0.0.1", () => { const { port } = s.address() as { port: number }; s.close(() => resolve(port)); }); });

export async function startAuthority(accountsOrigin: string, tenant = "consumers"): Promise<TestAuthority> {
  return REAL ? real(accountsOrigin, tenant) : double(accountsOrigin, tenant);
}

async function real(accountsOrigin: string, tenant: string): Promise<TestAuthority> {
  const dir = mkdtempSync(join(tmpdir(), "authboundry-"));
  const mail = join(dir, "mail");
  mkdirSync(mail);
  const port = await freePort();
  // A clean environment: FELTDB_* set for other work on this machine must not reach the test authority.
  const child: ChildProcess = spawn(process.env.AUTHBOUNDRY_SERVER!, [], {
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      PATH: `${join(process.execPath, "..")}:${process.env.PATH}`, HOME: dir, BINDADDR: `127.0.0.1:${port}`, FELTDB_DEPLOYMENT: "local", FELTDB_PATH: join(dir, "data"),
      AUTHBOUNDRY_TENANTS: tenant, AUTHBOUNDRY_ACCOUNTS_ORIGIN: accountsOrigin, AUTHBOUNDRY_DEVELOPMENT_MAIL_DIR: mail,
      AUTHBOUNDRY_PUBLIC_URL: `http://127.0.0.1:${port}`, AUTHBOUNDRY_FELTDB_BRIDGE: join(process.env.AUTHBOUNDRY_DIR!, "bridge/feltdb-store.cjs"), SESSION_TTL_SECONDS: "2592000",
    },
  });
  process.once("exit", () => child.kill());
  let log = "";
  child.stdout!.on("data", (c) => (log += c));
  child.stderr!.on("data", (c) => (log += c));
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    if (child.exitCode !== null || i > 300) throw new Error(`AuthBoundry did not start:\n${log}`);
    if (await fetch(`${url}/ready`).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const files = () => readdirSync(mail).sort();
  return {
    kind: "real", url, tenant,
    mailCount: () => files().length,
    async mailed(email, kind) {
      const path = kind === "verify" ? "/account/verify-email" : "/account/reset-password";
      for (let i = 0; i < 50; i++) {
        for (const file of files().reverse()) {
          const text = readFileSync(join(mail, file), "utf8");
          const link = text.includes(email) ? new RegExp(`https?://[^\\s"'<>\\\\]+${path}\\?token=[^\\s"'<>\\\\]+`).exec(text)?.[0] : undefined;
          if (link) return link.replaceAll("&amp;", "&");
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error(`no ${kind} mail for ${email} in ${files().join(", ")}`);
    },
    async stop() { child.kill(); await new Promise((r) => child.once("exit", r)); rmSync(dir, { recursive: true, force: true }); },
  };
}
