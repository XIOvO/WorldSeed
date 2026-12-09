export type WorldMaintenanceServiceName = `world.maintenance.${string}.v1`;

/** Optional application work on committed facts, after world settlement and before evidence. */
export interface WorldMaintenanceService {
  /** May be called again after failure or reopening. Honor the signal and make retries safe. */
  run(signal: AbortSignal): Promise<{ pending: boolean }> | { pending: boolean };
}
