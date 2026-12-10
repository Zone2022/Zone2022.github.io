import {createServer} from "node:http";
import {Readable} from "node:stream";
import {pipeline} from "node:stream/promises";
import {readFileSync} from "node:fs";
import {parseEnv} from "node:util";
import worker from "./worker.mjs";

// Serve just the relay. Jekyll serves the public site separately.
let config = {};
try { config = parseEnv(readFileSync(new URL(".dev.vars", import.meta.url), "utf8")); }
catch (error) { if (error.code !== "ENOENT") throw error; }
const env = {
  DEEPSEEK_API_KEY:process.env.DEEPSEEK_API_KEY || config.DEEPSEEK_API_KEY,
  ALLOWED_ORIGINS:["127.0.0.1", "localhost", "[::1]"].flatMap(host => [8765, 4000].map(port => `http://${host}:${port}`)).join(","),
};
createServer(async (req, res) => {
  const abort = new AbortController();
  res.on("close", () => { if (!res.writableEnded) abort.abort(); });
  try {
    const options = {method:req.method, headers:req.headers, signal:abort.signal};
    if (req.method === "POST") Object.assign(options, {body:Readable.toWeb(req), duplex:"half"});
    const request = new Request("http://127.0.0.1:8787" + req.url, options);
    const result = await worker.fetch(request, env);
    res.writeHead(result.status, Object.fromEntries(result.headers));
    if (result.body) await pipeline(Readable.fromWeb(result.body), res);
    else res.end();
  } catch {
    if (!res.headersSent) res.writeHead(502);
    res.end();
  }
}).listen(8787, "127.0.0.1", () => console.log("Local chat relay on http://127.0.0.1:8787/api/chat"));
