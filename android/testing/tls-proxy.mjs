// HTTPS in front of the isolated Unelora fixture, for the emulator tests only. The app dials HTTPS or Tailscale and
// nothing else, so the emulator reaches the fixture through this proxy with a certificate made for the run.
// Usage: node tls-proxy.mjs KEY.pem CERT.pem LISTEN_PORT UPSTREAM_URL
import { readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";

const [keyFile, certFile, listenPort, upstream] = process.argv.slice(2);
const target = new URL(upstream);

https
  .createServer({ key: readFileSync(keyFile), cert: readFileSync(certFile) }, (req, res) => {
    // Paths only: no headers or bodies, so no pairing code or token reaches the log.
    console.log(`${new Date().toISOString()} ${req.method} ${req.url.split("?")[0]}`);
    const proxied = http.request(
      { host: target.hostname, port: target.port, method: req.method, path: req.url, headers: { ...req.headers, host: target.host } },
      (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      },
    );
    proxied.on("error", () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    req.pipe(proxied);
    res.on("close", () => proxied.destroy());
  })
  .on("tlsClientError", (error) => console.log(`${new Date().toISOString()} TLS error: ${error.message}`))
  .listen(Number(listenPort), "0.0.0.0", () => console.log(`tls proxy on ${listenPort} -> ${target.origin}`));
