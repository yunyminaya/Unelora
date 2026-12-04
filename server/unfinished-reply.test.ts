import { describe, expect, it } from "vitest";
import { KEEP_GOING_NOTE, KeepGoing, leftUnfinished } from "./unfinished-reply.ts";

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
});
