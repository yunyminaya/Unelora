type Language = "es" | "en";
export type ShortcutName = "next_tab" | "previous_tab" | "zoom_in" | "zoom_out" | "undo" | "find" | "back" | "forward" | "reload" | "new_tab"
  | "close_tab" | "reopen_tab" | "top" | "bottom" | "copy" | "paste" | "select_all" | "save" | "redo" | "cut" | "full_screen" | "minimize"
  | "enter" | "escape" | "tab" | "space" | "arrow_up" | "arrow_down" | "arrow_left" | "arrow_right";
export type ScreenCommand =
  | { kind: "scroll"; language: Language; direction: "up" | "down"; pages: number | "half" | "little" }
  | { kind: "shortcut"; language: Language; name: ShortcutName }
  | { kind: "click"; language: Language; name: string }
  | { kind: "pointer"; language: Language; button: "left" | "right" | "double" }
  | { kind: "keys"; language: Language; modifiers: Array<"cmd" | "ctrl" | "alt" | "shift">; key: string }
  | { kind: "type"; language: Language; text: string };
/** One computer-control call: its structured answer, or a rejection when it did not act. */
export type Screen = (tool: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
export function isBrowser(app: string): boolean;
export function isScreenCommand(command: unknown): command is ScreenCommand;
export function screenCommandFields(command: Record<string, unknown>): string[] | null;
export function screenAnswer(result: unknown): Record<string, unknown>;
export function runScreenCommand(command: ScreenCommand, screen: Screen, platform: NodeJS.Platform): Promise<string>;
