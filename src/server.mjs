import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { DispatchEngine } from "./dispatch-engine.mjs";
import { RelaySession, buildConversationRelayTwiml } from "./relay-session.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DOCS_DIR = path.resolve(__dirname, "..", "docs");

export function createRelayServer({ engine = new DispatchEngine() } = {}) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

    if (req.method === "GET" && url.pathname === "/api/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, service: "relay-dispatch", tickets: engine.listTickets().length }));
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/tickets") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ tickets: engine.listTickets() }));
      return;
    }

    if (url.pathname === "/twiml" && (req.method === "POST" || req.method === "GET")) {
      const proto = req.headers["x-forwarded-proto"] === "https" ? "wss" : "ws";
      const host = req.headers.host || "localhost:3000";
      const wsUrl = process.env.RELAY_WS_URL || `${proto}://${host}/ws/relay`;
      const twiml = buildConversationRelayTwiml({ wsUrl });
      res.writeHead(200, { "Content-Type": "application/xml" });
      res.end(twiml);
      return;
    }

    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      const indexPath = path.join(DOCS_DIR, "index.html");
      if (fs.existsSync(indexPath)) {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        fs.createReadStream(indexPath).pipe(res);
        return;
      }
    }

    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Not found" }));
  });

  const wss = new WebSocketServer({ server, path: "/ws/relay" });

  wss.on("connection", (ws) => {
    const session = new RelaySession({
      engine,
      sendFrame: (frame) => {
        if (ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify(frame));
        }
      },
    });

    ws.on("message", async (raw) => {
      try {
        const msg = JSON.parse(String(raw));
        await session.handleEvent(msg);
      } catch (err) {
        if (ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify({ type: "error", description: err.message }));
        }
      }
    });
  });

  return { server, wss, engine };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3000);
  const { server } = createRelayServer();
  server.listen(port, () => {
    console.log(`RelayDispatch listening on http://localhost:${port}`);
  });
}
