import { Context, type Fiber } from "@deepseek-ai/cordis";
import { Kernel, fingerprint, type StateLayout } from "../kernel/kernel.ts";
import { DOMAIN_REGISTRY, type WorldProfile, type Command, type Json } from "../sdk/index.ts";
import { PREPARED_REGISTRY, type PreparedTicket } from "../sdk/services/prepared.ts";
import type { GroupRequest, GroupTicket } from "../sdk/services/atomic-group.ts";

/** Profile order is explicit, like Harness bundles; Cordis is the only plugin host. */
export async function boot(profile: WorldProfile, path = ":memory:", layout?: StateLayout) {
  const ids = new Set<string>();
  const services = new Set([DOMAIN_REGISTRY, PREPARED_REGISTRY]);
  for (const { module } of profile.plugins) {
    if (!module.id || !module.version || ids.has(module.id)) throw new Error("plugin_identity_conflict");
    ids.add(module.id);
    if (module.inject.some(name => !services.has(name))) throw new Error("plugin_dependency_missing");
    for (const name of module.provides) {
      if (services.has(name)) throw new Error("service_conflict");
      services.add(name);
    }
  }
  const identity = fingerprint({ id: profile.id, plugins: profile.plugins.map(({ module, config }) => ({ id: module.id, version: module.version, config })) });
  const kernel = new Kernel(path, identity, layout);
  const ctx = new Context();
  const fibers: Fiber[] = [];
  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    const failures: unknown[] = [];
    try { for (const fiber of fibers.reverse()) { try { await fiber.dispose(); } catch (error) { failures.push(error); } } }
    finally { kernel.close(); }
    if (failures.length) throw new AggregateError(failures, "plugin_cleanup_failed");
  }
  try {
    const root = ctx.plugin(child => { child.provide(DOMAIN_REGISTRY, kernel.registry); child.provide(PREPARED_REGISTRY, kernel.preparedRegistry); });
    fibers.push(root); await root.await();
    for (const { module, config } of profile.plugins) {
      const fiber = ctx.plugin({ inject: [...module.inject], apply: child => module.apply(child, structuredClone(config)) });
      fibers.push(fiber); await fiber.await();
      for (const name of module.provides) if (ctx.get(name) === undefined) throw new Error("declared_service_missing");
    }
    kernel.seal();
    return { execute: kernel.execute.bind(kernel), history: kernel.history.bind(kernel),
      latestSequence: kernel.latestSequence.bind(kernel), historySince: kernel.historySince.bind(kernel),
      prepareGroup(request: GroupRequest, signal?: AbortSignal) { if (closed) throw Error("host_closed"); return kernel.prepareGroup(request, signal); },
      executeGroup(ticket: GroupTicket, candidates: readonly Json[]) { if (closed) throw Error("host_closed"); return kernel.executeGroup(ticket, candidates); },
      cancelGroup(ticket: GroupTicket) { if (closed) throw Error("host_closed"); return kernel.cancelGroup(ticket); },
      prepare(command: Command, signal?: AbortSignal) { if (closed) throw new Error("host_closed"); return kernel.prepare(command, signal); },
      executePrepared(ticket: PreparedTicket, candidate: Json) { if (closed) throw new Error("host_closed"); return kernel.executePrepared(ticket, candidate); },
      cancelPrepared(ticket: PreparedTicket) { if (closed) throw new Error("host_closed"); return kernel.cancelPrepared(ticket); },
      service<T>(name: string): T | undefined { if (closed) throw new Error("host_closed"); return ctx.get(name) as T | undefined; }, close };
  } catch (error) {
    try { await close(); } catch (cleanup) { throw new AggregateError([error, cleanup], "composition_start_failed"); }
    throw error;
  }
}
