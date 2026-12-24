/** Configuration, read once from the environment. Anything missing or unsafe stops the process: it never starts half-configured. */
import { hkdfSync } from "node:crypto";
import { fileURLToPath } from "node:url";

export interface Config {
  /** The origin people see, e.g. https://accounts.boundry.company. */
  publicUrl: string;
  secure: boolean;
  host: string;
  port: number;
  dataPath: string;
  registryDir: string;
  legalDir: string;
  /** AuthBoundry's base URL as this server reaches it. Browsers never see it. */
  authorityUrl: string;
  tenant: string;
  /** The id AuthBoundry registered this portal under (its relying application). */
  relyingApplication: string;
  /** The path registered there as the portal's return path. */
  relyingReturnPath: string;
  supportEmail: string;
  privacyEmail: string;
  /** Take the client address from the last X-Forwarded-For entry. Only behind a proxy that sets it. */
  trustProxy: boolean;
  /** Slowest-path floor, so an answer's timing does not tell whether an address has an account. */
  responseFloorMs: number;
  /** How often the lifecycle worker looks for due work. */
  workerIntervalMs: number;
  /** Lets app lifecycle endpoints be http on loopback. Never on with an https public URL. */
  development: boolean;
  keys: { seal: Buffer; lifecycle: Buffer };
}

const root = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const isLoopback = (url: URL) => ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);

export function deriveKeys(secret: string): Config["keys"] {
  const key = (purpose: string) => Buffer.from(hkdfSync("sha256", secret, "boundry-accounts", purpose, 32));
  return { seal: key("seal"), lifecycle: key("lifecycle") };
}

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const problems: string[] = [];
  const need = (name: string) => {
    const value = env[name]?.trim();
    if (!value) problems.push(`${name} is required`);
    return value ?? "";
  };
  const origin = (name: string) => {
    const value = need(name);
    if (!value) return null;
    try {
      const url = new URL(value);
      if (url.pathname !== "/" || url.search || url.hash || url.username || !/^https?:$/.test(url.protocol)) throw 0;
      return url;
    } catch {
      problems.push(`${name} must be an origin such as https://accounts.example`);
      return null;
    }
  };
  const publicUrl = origin("ACCOUNTS_PUBLIC_URL");
  if (publicUrl && publicUrl.protocol !== "https:" && !isLoopback(publicUrl)) problems.push("ACCOUNTS_PUBLIC_URL must be https (http only on loopback, for development)");
  const authority = origin("AUTHBOUNDRY_URL");
  const secret = need("ACCOUNTS_SECRET");
  if (secret && secret.length < 32) problems.push("ACCOUNTS_SECRET must be at least 32 characters (openssl rand -hex 32)");
  const email = (name: string) => {
    const value = need(name);
    if (value && !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(value)) problems.push(`${name} must be an email address`);
    return value;
  };
  const supportEmail = email("ACCOUNTS_SUPPORT_EMAIL");
  const privacyEmail = env.ACCOUNTS_PRIVACY_EMAIL?.trim() ? email("ACCOUNTS_PRIVACY_EMAIL") : supportEmail;
  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 0 || port > 65535) problems.push("PORT must be a port number");
  const tenant = need("AUTHBOUNDRY_TENANT");
  if (problems.length) throw new Error(`Boundry Accounts is not configured:\n  - ${problems.join("\n  - ")}`);
  return {
    publicUrl: publicUrl!.origin,
    secure: publicUrl!.protocol === "https:",
    host: env.HOST ?? "127.0.0.1",
    port,
    dataPath: env.ACCOUNTS_DATA_PATH ?? root("data"),
    registryDir: env.ACCOUNTS_REGISTRY_DIR ?? root("registry"),
    legalDir: env.ACCOUNTS_LEGAL_DIR ?? root("legal"),
    authorityUrl: authority!.origin,
    tenant,
    relyingApplication: env.AUTHBOUNDRY_RELYING_APPLICATION ?? "accounts",
    relyingReturnPath: env.AUTHBOUNDRY_RETURN_PATH ?? "/overview",
    supportEmail,
    privacyEmail,
    trustProxy: env.ACCOUNTS_TRUST_PROXY === "1",
    responseFloorMs: 700,
    workerIntervalMs: 15_000,
    development: publicUrl!.protocol === "http:",
    keys: deriveKeys(secret),
  };
}
