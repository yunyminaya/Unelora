import type { Cleanup, Health, Run } from "./computer-care.mjs";
import type { Screen, ScreenCommand } from "./screen-commands.mjs";

type Language = "es" | "en";
/** Which apps agents may see on a lent computer: one, or all again. */
export type PrivacyCommand = { kind: "only_app"; language: Language; app: string } | { kind: "all_apps"; language: Language };
/** What the person tells every agent on a lent computer: notes for one app, or to say what they would do and touch nothing. */
export type RulesCommand =
  | { kind: "note_add"; language: Language; app: string; text: string }
  | { kind: "notes_clear"; language: Language; app: string }
  | { kind: "notes_list"; language: Language }
  | { kind: "rehearse"; language: Language; on: boolean };
/** What a person may ask of a computer by voice and have done with no AI. */
export type ComputerCommand =
  | { kind: "battery" | "health"; language: Language }
  | { kind: "space"; language: Language; confirm: boolean }
  | { kind: "volume"; language: Language; to?: number; by?: number }
  | { kind: "mute"; language: Language; on: boolean }
  | { kind: "open" | "close"; language: Language; app: string }
  | PrivacyCommand
  | RulesCommand
  | ScreenCommand;
export interface InstalledApp { name: string; id: string }
export interface CommandHost {
  platform: NodeJS.Platform;
  apps(): InstalledApp[];
  files(path: string): string;
  batteries(): string[];
  run: Run;
  health(run: Run, signal: AbortSignal): Promise<Health>;
  cleanups(signal: AbortSignal): Promise<Cleanup[]>;
  clean(cleanups: readonly Cleanup[], signal: AbortSignal): Promise<number>;
  now(): number;
  offer: { at: number; cleanups: Cleanup[] } | null;
}
export const thisComputer: CommandHost;
export function desktopEntry(path: string, text: string): InstalledApp[];
export function installedApp(name: string, apps: readonly InstalledApp[]): InstalledApp | undefined;
export function validQuickCommand(command: unknown): command is ComputerCommand;
export function runQuickCommand(command: ComputerCommand, signal: AbortSignal, host?: CommandHost, screen?: Screen): Promise<string>;
