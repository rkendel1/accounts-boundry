import type { IncomingMessage, ServerResponse } from "node:http";

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
export interface Reply { status?: number; headers?: Record<string, string | string[]>; body?: string | Buffer; type?: string }

export const redirect = (location: string, headers: Record<string, string | string[]> = {}): Reply => ({ status: 303, headers: { location, ...headers }, body: "" });

export async function readBody(req: IncomingMessage, limit = 64 * 1024): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new HttpError(413, "That is more than this page accepts.");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function cookie(req: IncomingMessage, name: string): string | null {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return null;
}

/** A path on this site to continue to, or the fallback. Never another origin, whatever a link says. */
export function localPath(value: string | null | undefined, fallback: string): string {
  if (!value || !value.startsWith("/") || /^\/[/\\]|[\\\u0000-\u0020\u007f]/.test(value) || value.length > 3000) return fallback;
  const url = new URL(value, "https://local.invalid");
  return url.origin === "https://local.invalid" ? url.pathname + url.search : fallback;
}

/** The browser and system, in words a person recognizes. Never the raw header. */
export function describeDevice(userAgent: string | undefined): string {
  const ua = userAgent ?? "";
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\/|FxiOS/.test(ua) ? "Firefox" : /Chrome\/|CriOS/.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "A browser";
  const system = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : null;
  return system ? `${browser} on ${system}` : browser;
}

export function send(res: ServerResponse, reply: Reply, security: Record<string, string>) {
  const body = reply.body ?? "";
  res.writeHead(reply.status ?? 200, { ...security, "cache-control": "no-store", "content-type": reply.type ?? "text/html; charset=utf-8", "content-length": Buffer.byteLength(body), ...reply.headers });
  res.end(res.req.method === "HEAD" ? undefined : body);
}
