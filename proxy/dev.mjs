// Ejecuta el Worker en tu PC con Node 18+ (sin instalar nada): node proxy/dev.mjs  ->  http://127.0.0.1:8787
import http from "node:http";
import worker from "./worker.js";

const port = process.env.PORT || 8787;
const env = { ALLOWED_ORIGINS: "*", ...process.env };
http.createServer(async (req, res) => {
  const out = await worker.fetch(new Request(`http://127.0.0.1:${port}${req.url}`, { method: req.method, headers: req.headers }), env);
  res.writeHead(out.status, Object.fromEntries(out.headers));
  res.end(Buffer.from(await out.arrayBuffer()));
}).listen(port, "127.0.0.1", () => console.log(`proxy en http://127.0.0.1:${port}`));
