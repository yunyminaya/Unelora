// Reads one public page with the Obscura this image carries, through a real egress gate. `--boxed` fails without bubblewrap.
import { openGate } from "../server/browser/egress/gate.ts";
import { installedWebReader, readerProxy } from "../server/browser/reader/reader.ts";

const warnings = [];
console.warn = (line) => warnings.push(line);
const reader = installedWebReader();
if (!reader) throw new Error("this install carries no Obscura");
if (process.argv.includes("--boxed") && warnings.length > 0) throw new Error(warnings.join("\n"));

const names = [];
const gate = await openGate({ refuseName: ({ host }) => { names.push(host); return host === "example.org" ? "refused" : null; }, decide: async () => null });
const read = (url) => reader.call("smoke", readerProxy(`socks5://127.0.0.1:${gate.port}`), { arguments: { url } });
try {
  const page = await read("https://example.com/");
  if (page.isError || !page.content[0].text.includes("domain")) throw new Error(`the page was not read: ${page.content[0].text}`);
  const refused = await read("https://example.org/");
  if (!refused.isError) throw new Error("a name the gate refuses was read");
  if (!names.includes("example.com") || !names.includes("example.org")) throw new Error(`the gate did not see the names: ${names}`);
  console.log(`web reader: ok, ${warnings.length > 0 ? "without its own box" : "boxed"}`);
} finally {
  await gate.close();
}
