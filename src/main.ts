import { Authority } from "./authority.ts";
import { loadConfig, type Config } from "./config.ts";
import { loadLegal } from "./legal.ts";
import { Lifecycle } from "./lifecycle.ts";
import { Portal } from "./portal.ts";
import { loadRegistry } from "./registry.ts";
import { createPortalServer } from "./server.ts";
import { Store } from "./store.ts";

/** One JSON line per event. Never an address, a name, a token or a credential. */
export const jsonLog = (event: string, detail: Record<string, unknown> = {}) => console.log(JSON.stringify({ at: new Date().toISOString(), event, ...detail }));

export async function start(config: Config, log = jsonLog) {
  const registry = loadRegistry(config.registryDir, config.development);
  const legal = loadLegal(config.legalDir, { applications: registry.all().map((app) => app.id) });
  const authority = new Authority({ url: config.authorityUrl, tenant: config.tenant, application: config.relyingApplication, returnPath: config.relyingReturnPath });
  const store = await Store.open(config.dataPath);
  const lifecycle = new Lifecycle({ store, registry, authority, keys: config.keys, dataPath: config.dataPath, log });
  const portal = new Portal({ config, store, authority, registry, legal, lifecycle });
  const server = createPortalServer(portal, log);
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(config.port, config.host, resolve));
  lifecycle.start(config.workerIntervalMs);
  void lifecycle.tick();
  const { port } = server.address() as { port: number };
  log("started", { port, applications: registry.all().map((app) => app.id), sign_up: legal.ready() ? "open" : "closed: no Boundry-wide terms and privacy policy in force" });
  return { portal, server, port, async stop() {
    // Let answers in progress finish, for a while; then the worker; then the database.
    const cut = setTimeout(() => server.closeAllConnections(), 10_000);
    await new Promise((r) => server.close(r));
    clearTimeout(cut);
    await lifecycle.stop();
    await store.close();
  } };
}

if (import.meta.main) {
  try {
    const running = await start(loadConfig(process.env));
    for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, () => void running.stop().then(() => process.exit(0)));
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
}
