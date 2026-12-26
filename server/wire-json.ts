const HALF_CHARACTER = /(?<!\\)((?:\\\\)*)(?:\\ud[89ab][0-9a-f]{2}(?!\\ud[c-f])|\\ud[c-f][0-9a-f]{2})/g;

/**
 * JSON.stringify output that strict readers accept. It writes whole characters raw and escapes only half of a
 * surrogate pair; Apple's JSONDecoder rejects the entire document over one such escape.
 */
export function wireJson(json: string): string {
  return json.includes("\\ud") ? json.replace(HALF_CHARACTER, "$1\ufffd") : json;
}
