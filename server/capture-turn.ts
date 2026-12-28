import type { CaptureTurn } from "./memory-capture.ts";
import type { Message } from "./store.ts";
import { extractTurnImages } from "./turn-images.ts";

/** One turn of a chat with its person: everything they said for it, also what they added while the bot worked or what
 * an interrupted answer left, and the reply. Null when another bot asked or nobody spoke. */
export function captureChatTurn(path: readonly Message[], turnId: string): CaptureTurn | null {
  const ofTurn = (message: Message) => message.role === "bot" && message.turnId === turnId;
  const replyAt = path.findLastIndex((message) => ofTurn(message) && message.kind === "text");
  const end = replyAt >= 0 ? replyAt : path.findLastIndex(ofTurn);
  if (end < 0) return null;
  const answeredAt = path.slice(0, end).findLastIndex((message) => message.role === "bot" && message.kind === "text" && message.turnId !== turnId);
  const asked = path.slice(answeredAt + 1, end).filter((message) => message.role === "user" && message.kind === "text" && !message.aside);
  if (!asked.length || asked.at(-1)!.peerAsk) return null;
  const theirs = asked.filter((message) => !message.peerAsk);
  return {
    person: theirs.map((message) => extractTurnImages(message.text ?? "").text).filter((text) => text.trim()).join("\n"),
    bot: replyAt >= 0 ? path[replyAt]!.text ?? "" : "",
    owner: theirs.every((message) => !message.sender),
    turnId,
  };
}
