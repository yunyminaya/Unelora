import { describe, expect, it } from "vitest";
import { EMPTY_REPLY_NOTE, KEEP_GOING_MAX, KEEP_GOING_NOTE, KeepGoing, leftUnfinished, VERIFY_NOTE } from "./unfinished-reply.ts";

describe("leftUnfinished", () => {
  it.each([
    "Voy a corregir la voz y añadir subtítulos claros para que se entienda lo que dice el video.",
    "Acabo de probar otra ficha y tampoco mostró los detalles del producto. Todavía no he terminado el nuevo video.",
    "Me detuve porque cerré la respuesta al encontrar otro error. Voy a continuar la búsqueda en la pestaña Browser.",
    "Encontré una licuadora parecida, pero la ficha dio error. Aún no he hecho el video.",
    "Revisé tres videos y ninguno coincide. Sigo buscando uno del mismo modelo.",
    "Ya tengo la narración. Ahora prepararé las escenas en vertical.",
    "I found the page but it failed to load. I haven't finished the report yet.",
    "The first build failed. Let me check the logs.",
    "El formulario dice ¿Confirmar? Sigo preparando la entrega.",
    'El cuadro muestra «¿Confirmar?». Voy a verificar el informe.',
    'The form says "Continue?". Let me check the logs.',
  ])("sees work left undone in %j", (reply) => {
    expect(leftUnfinished(reply)).toBe(true);
  });

  it.each([
    "Ya está listo tu video vertical para TikTok: dura 15 segundos. [Descargar el video](./video.mp4)",
    "Envíame un video del producto o un enlace donde pueda verlo y lo editaré con audio.",
    "Te espero: inicia sesión en TikTok en la pestaña Browser.",
    "Aún no he preparado el video para TikTok. Envíame un video del producto y lo edito.",
    "Sí, ya quedó abierta tu cuenta de TikTok.",
    "No tengo sentimientos como una persona, pero puedo reconocer mis errores y corregirlos.",
    "¿Quieres que lo haga vertical o cuadrado? Voy a esperar tu respuesta.",
    "Borrado. Si quieres uno nuevo, dime y lo rehago.",
    "Done: the report is in report.md.",
    "",
  ])("lets a finished or waiting reply end: %j", (reply) => {
    expect(leftUnfinished(reply)).toBe(false);
  });
});

describe("KeepGoing", () => {
  it("continues an unfinished reply at most three times in a row, and starts counting again after a finished one", () => {
    const keepGoing = new KeepGoing();
    const unfinished = "Todavía no he terminado el video.";
    expect([1, 2, 3, 4].map(() => keepGoing.note("t1", unfinished))).toEqual([KEEP_GOING_NOTE, KEEP_GOING_NOTE, KEEP_GOING_NOTE, undefined]);
    expect(keepGoing.note("t1", "Ya está listo.")).toBeUndefined();
    expect(keepGoing.note("t1", unfinished)).toBe(KEEP_GOING_NOTE);
    expect(keepGoing.note("t2", undefined)).toBeUndefined();
  });

  it("keeps sending a bot that works on, until the work is done or the ceiling is reached", () => {
    const keepGoing = new KeepGoing();
    const unfinished = "Todavía no he terminado el video.";
    const working = () => { keepGoing.sawTool("t1", "Bash", { command: "ffmpeg" }); return keepGoing.note("t1", unfinished); };
    expect(Array.from({ length: 10 }, working).every((note) => note === KEEP_GOING_NOTE)).toBe(true);
    expect(keepGoing.note("t1", "Listo: el video está en video.mp4.")).toBe(VERIFY_NOTE);
    expect(keepGoing.note("t1", "Listo: el video está en video.mp4.")).toBeUndefined();
    const sends = Array.from({ length: KEEP_GOING_MAX + 1 }, working);
    expect(sends.slice(0, KEEP_GOING_MAX).every((note) => note === KEEP_GOING_NOTE)).toBe(true);
    expect(sends[KEEP_GOING_MAX]).toBeUndefined();
  });

  it("checks a request's finished work once, only after real work, and again for the next request", () => {
    const keepGoing = new KeepGoing();
    keepGoing.sawTool("t1", "Bash", { command: "ls" });
    expect(keepGoing.note("t1", "Listo.")).toBeUndefined();
    keepGoing.sawTool("t1", "Bash", { command: "a" });
    keepGoing.sawTool("t1", "Bash", { command: "b" });
    expect(keepGoing.note("t1", "¿Lo publico?")).toBeUndefined();
    expect(keepGoing.note("t1", "Listo.")).toBe(VERIFY_NOTE);
    keepGoing.sawTool("t1", "Bash", { command: "test" });
    expect(keepGoing.note("t1", "Listo, comprobado.")).toBeUndefined();
    keepGoing.newRequest("t1");
    for (const command of ["a", "b", "c"]) keepGoing.sawTool("t1", "Bash", { command });
    expect(keepGoing.note("t1", "Hecho.")).toBe(VERIFY_NOTE);
  });

  it("stops sending a bot that only says what it will do, three times in a row, even after working", () => {
    const keepGoing = new KeepGoing();
    const unfinished = "Voy a revisar los archivos.";
    keepGoing.sawTool("t1", "Bash", { command: "ls" });
    expect(keepGoing.note("t1", unfinished)).toBe(KEEP_GOING_NOTE);
    expect([1, 2, 3, 4].map(() => keepGoing.note("t1", unfinished))).toEqual([KEEP_GOING_NOTE, KEEP_GOING_NOTE, KEEP_GOING_NOTE, undefined]);
  });

  it("marks a bot that came back without working as stuck, until it works or finishes", () => {
    const keepGoing = new KeepGoing();
    keepGoing.sawTool("t1", "Bash", { command: "ls" });
    keepGoing.note("t1", "Voy a revisar los archivos.");
    expect(keepGoing.stuck("t1")).toBe(false);
    keepGoing.note("t1", "Voy a revisar los archivos.");
    expect(keepGoing.stuck("t1")).toBe(true);
    keepGoing.sawTool("t1", "Bash", { command: "cat a" });
    keepGoing.note("t1", "Voy a revisar los archivos.");
    expect(keepGoing.stuck("t1")).toBe(false);
    keepGoing.note("t1", "Listo.");
    expect(keepGoing.stuck("t1")).toBe(false);
  });

  it("sends a turn that used tools and ended with no visible answer back to finish and answer, and lets a quiet turn without tools end", () => {
    const keepGoing = new KeepGoing();
    expect(keepGoing.note("t1", "")).toBeUndefined();
    keepGoing.sawTool("t1", "Bash", { command: "ls" });
    expect(keepGoing.note("t1", "   ")).toBe(EMPTY_REPLY_NOTE);
    expect(keepGoing.note("t1", "Listo: el video está en video.mp4.")).toBeUndefined();
  });

  it("adds nothing to a turn something else sends on", () => {
    const keepGoing = new KeepGoing();
    keepGoing.sawTool("t1", "TodoWrite", "- [ ] publicar");
    expect(keepGoing.note("t1", "Todavía no he terminado el video.", true)).toBeUndefined();
    expect(keepGoing.note("t1", "Ya está.")).toBeUndefined();
  });
});

describe("KeepGoing with a checklist", () => {
  const MARK: Record<string, string> = { completed: "x", in_progress: "~", pending: " " };
  const list = (...steps: Array<[string, string]>) => steps.map(([content, status]) => `- [${MARK[status]}] ${content}`).join("\n");

  it("sends the conversation on while a step is left, naming it, and lets it end once every step is done", () => {
    const keepGoing = new KeepGoing();
    keepGoing.sawTool("t1", "TodoWrite", list(["buscar el video", "completed"], ["editar en vertical", "in_progress"]));
    expect(keepGoing.note("t1", "Ya tengo el video.")).toContain('"editar en vertical"');
    keepGoing.sawTool("t1", "TodoWrite", list(["buscar el video", "completed"], ["editar en vertical", "completed"]));
    expect(keepGoing.note("t1", "Ya está listo.")).toBeUndefined();
  });

  it("lets a reply that asks the person end, and ignores other tools and unreadable lists", () => {
    const keepGoing = new KeepGoing();
    keepGoing.sawTool("t1", "TodoWrite", list(["publicar", "pending"]));
    expect(keepGoing.note("t1", "¿Lo publico en TikTok?")).toBeUndefined();
    expect(keepGoing.note("t1", "Ya está el resumen nuevo.")).toBeUndefined();
    keepGoing.sawTool("t2", "Bash", list(["x", "pending"]));
    keepGoing.sawTool("t2", "TodoWrite", "{not json");
    expect(keepGoing.note("t2", "Listo.")).toBeUndefined();
  });

  it("drops a pending checklist when a turn fails or a new request starts", () => {
    const keepGoing = new KeepGoing();
    keepGoing.sawTool("t1", "TodoWrite", list(["publicar", "pending"]));
    expect(keepGoing.note("t1", undefined)).toBeUndefined();
    expect(keepGoing.note("t1", "Listo.")).toBeUndefined();

    keepGoing.sawTool("t1", "TodoWrite", list(["publicar", "pending"]));
    keepGoing.reset("t1");
    expect(keepGoing.note("t1", "Listo.")).toBeUndefined();
  });

  it("drops a checklist the bot left open after three sends in a row without touching a tool", () => {
    const keepGoing = new KeepGoing();
    keepGoing.sawTool("t1", "TodoWrite", list(["publicar", "pending"]));
    expect([1, 2, 3, 4, 5].map(() => Boolean(keepGoing.note("t1", "Listo.")))).toEqual([true, true, true, true, false]);
    expect(keepGoing.note("t1", "Listo.")).toBeUndefined();
  });
});
