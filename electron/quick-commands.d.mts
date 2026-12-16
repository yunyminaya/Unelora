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
/** Local wall time with no zone, as "2026-12-31T15:00". */
type LocalTime = string;
/** The person's own Calendar, Reminders, Contacts and Notes on a Mac, behind the permission macOS asks them for. */
export type PersonalCommand =
  | { kind: "agenda"; language: Language; when: "today" | "tomorrow" | "week" }
  | { kind: "event_add"; language: Language; title: string; at: LocalTime }
  | { kind: "reminders_list"; language: Language }
  | { kind: "reminder_add"; language: Language; title: string; at?: LocalTime }
  | { kind: "contact_find"; language: Language; name: string }
  | { kind: "mac_note_add" | "mac_notes_find"; language: Language; text: string };
export type StartupCommand = { kind: "startup_add" | "startup_remove"; language: Language; app: string } | { kind: "startup_list"; language: Language };
/** Minutes per app, counted on a lent computer only after its person asks. */
export type UsageCommand =
  | { kind: "usage"; language: Language; when: "today" | "yesterday" | "week" }
  | { kind: "usage_count"; language: Language; on: boolean }
  | { kind: "usage_clear"; language: Language };
/** What a person may ask of a computer by voice and have done with no AI. */
export type ComputerCommand =
  | { kind: "battery" | "health"; language: Language }
  | { kind: "space"; language: Language; confirm: boolean }
  | { kind: "volume"; language: Language; to?: number; by?: number }
  | { kind: "mute"; language: Language; on: boolean }
  | { kind: "draft"; language: Language; to: string }
  | { kind: "open" | "close"; language: Language; app: string }
  | PersonalCommand
  | StartupCommand
  | UsageCommand
  | PrivacyCommand
  | RulesCommand
  | ScreenCommand;
export interface InstalledApp { name: string; id: string }
export interface CommandHost {
  platform: NodeJS.Platform;
  apps(): InstalledApp[];
  files(path: string): string;
  batteries(): string[];
  /** The files in a folder, none when it cannot be read. */
  listed(folder: string): string[];
  /** The folder of the desktop entries Linux opens at sign-in. */
  autostart: string;
  entry(id: string): string | undefined;
  run: Run;
  health(run: Run, signal: AbortSignal): Promise<Health>;
  cleanups(signal: AbortSignal): Promise<Cleanup[]>;
  clean(cleanups: readonly Cleanup[], signal: AbortSignal): Promise<number>;
  now(): number;
  offer: { at: number; cleanups: Cleanup[] } | null;
}
export const thisComputer: CommandHost;
export function desktopEntry(path: string, text: string): InstalledApp[];
export function websiteAddress(name: string): string | undefined;
export function installedApp(name: string, apps: readonly InstalledApp[]): InstalledApp | undefined;
export function validQuickCommand(command: unknown): command is ComputerCommand;
export function runQuickCommand(command: ComputerCommand, signal: AbortSignal, host?: CommandHost, screen?: Screen): Promise<string>;
