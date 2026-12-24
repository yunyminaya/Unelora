import { existsSync } from "node:fs";

export const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

/** The page's scripts reach the egress gate and nothing else, and read the system's libraries and their own scratch folder. */
const PROFILE = `(version 1)
(deny default)
(allow process-exec (literal (param "BINARY")))
(allow file-read-metadata)
(allow file-read* (literal (param "BINARY")) (subpath (param "HOME")) (literal "/")
  (subpath "/usr/lib") (subpath "/usr/share") (subpath "/System/Library") (subpath "/System/Volumes/Preboot/Cryptexes")
  (subpath "/private/etc/ssl") (literal "/dev/null") (literal "/dev/random") (literal "/dev/urandom"))
(allow file-write* (subpath (param "HOME")) (literal "/dev/null"))
(allow sysctl-read)
(allow network-outbound (remote tcp (param "GATE")))`;

/** Both paths must be real ones: the sandbox compares them after links are followed. */
export function macBoxArgs(binary: string, home: string, gatePort: string): string[] {
  return ["-D", `BINARY=${binary}`, "-D", `HOME=${home}`, "-D", `GATE=localhost:${gatePort}`, "-p", PROFILE, binary];
}

export const macBoxAvailable = (platform = process.platform): boolean => platform === "darwin" && existsSync(SANDBOX_EXEC);
