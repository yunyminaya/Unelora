const HUSH = new Set(["para", "espera", "alto", "basta", "silencio", "callate", "stop", "wait", "quiet"]);

const plain = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** The person's own words in what the microphone heard while the bot was being read aloud, or "" while it hears only
 * the bot. `from` is the word they start at, for the same speech once the recognizer has revised it. */
export function cutInWords(heard: string, said: string): { text: string; from: number } {
  const spoken = plain(said);
  const known = new Set(spoken);
  const pairs = new Set(spoken.slice(1).map((word, at) => `${spoken[at]} ${word}`));
  const words = heard.trim().split(/\s+/).filter(Boolean);
  const bare = words.map((word) => plain(word).join(""));
  let from = 0;
  for (let at = 0; at < bare.length; at += 1) {
    if (pairs.has(`${bare[at]} ${bare[at + 1]}`)) from = at + 2;
    else if (at === from && known.has(bare[at]!)) from = at + 1;
  }
  const own = bare.slice(from).filter((word) => word && !known.has(word));
  const cutsIn = own.length >= 2 || own.some((word) => HUSH.has(word));
  return cutsIn ? { text: words.slice(from).join(" "), from } : { text: "", from };
}

export const wordsFrom = (heard: string, from: number): string => heard.trim().split(/\s+/).slice(from).join(" ");

/** Words that only ask for quiet: the reading has already stopped, and nothing is left to send. */
export function onlyAsksForQuiet(text: string): boolean {
  const words = plain(text);
  return words.length > 0 && words.every((word) => HUSH.has(word));
}
