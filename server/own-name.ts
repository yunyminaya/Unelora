const OPENING = String.raw`(?:(?:oye|oiga|hey|hola|ok|okay|eh|a ver|hi|hello)[\s,.!¡]+)*`;
const folded = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** What was said to a bot without calling it by name: "Pixel, baja la página" or "baja la página, Pixel". After the
 * words, the name needs its comma, since it may be what they are about: "abre Pixel". */
export function withoutOwnName(text: string, name: string | undefined): string {
  const own = name ? folded(name).trim().replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&") : "";
  if (!own) return text;
  const said = text.normalize("NFC");
  const read = folded(said);
  // Positions are only shared while folding keeps every character's length.
  if (read.length !== said.length) return text;
  const start = new RegExp(String.raw`^[\s¡¿]*${OPENING}${own}(?=[\s,:;!]|\.\s|$)[\s,.:;!]*`, "u").exec(read)?.[0].length ?? 0;
  const end = new RegExp(String.raw`\s*,\s*${own}[\s.!?]*$`, "u").exec(read)?.index ?? said.length;
  return said.slice(start, Math.max(start, end)).trim() || text;
}
