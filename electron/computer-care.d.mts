export type Run = (command: string, args: string[], signal: AbortSignal, timeoutMs?: number) => Promise<string>;
export interface Health { freeBytes: number; totalBytes: number; memoryFree?: number; /** Absent on Windows, which keeps none. */ load?: number; upSeconds: number }
export interface Cleanup { name: string; bytes: number; idleBefore: number; whole: boolean; items: { path: string; bytes: number; changed: number }[] }
export function lowDisk(health: Pick<Health, "freeBytes" | "totalBytes">): boolean;
/** How much of the memory can still be handed out, 0 to 1. */
export function memoryFree(platform: NodeJS.Platform, text: string): number | undefined;
export function readHealth(platform: NodeJS.Platform, run: Run, signal: AbortSignal): Promise<Health>;
export function findCleanups(platform: NodeJS.Platform, signal: AbortSignal, now?: number, home?: string): Promise<Cleanup[]>;
/** Removes what was found and is still idle; returns the bytes that went. */
export function clean(cleanups: readonly Cleanup[], signal: AbortSignal): Promise<number>;
