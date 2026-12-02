import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { DispatchEngine } from "./dispatch-engine.mjs";
import { RelaySession, buildConversationRelayTwiml } from "./relay-session.mjs";
import {
  buildVoiceWelcomeTwiml,
  buildVoiceSeverityTwiml,
  buildVoiceDispatchTwiml,
  buildVoiceErrorTwiml,
  runSeverityDispatch,
} from "./voice-trial.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DOCS_DIR = path.resolve(__dirname, "..", "docs");

function readBody(req) {
  return new Promise((resolve) => {
    let data = "";
    req.on("data", (chunk) => (data += chunk));
    req.on("end", () => resolve(data));
  });
}

function parseForm(body) {
  const out = {};
  for (const pair of String(body || "").split("&")) {
    if (!pair) continue;
    const [k, v] = pair.split("=");
    out[decodeURIComponent(k)] = decodeURIComponent((v || "").replace(/\+/g, " "));
  }
  return out;
}

function baseUrl(req) {
  if (process.env.PUBLIC_BASE_URL) return process.env.PUBLIC_BASE_URL.replace(/\/$/, "");
  const proto = req.headers["x-forwarded-proto"] === "https" ? "https" : "http";
  const host = req.headers.host || "localhost:3000";
  return `${proto}://${host}`;
}

export function createRelayServer({ engine = new DispatchEngine() } = {}) {
  const server = http.createServer(async (req, res) => {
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

    // --- Trial-compatible Programmable Voice (TwiML) flow, $0 / 75 free minutes ---
    if ((req.method === "GET" || req.method === "POST") && url.pathname === "/voice") {
      const params = req.method === "POST" ? parseForm(await readBody(req)) : Object.fromEntries(url.searchParams);
      const from = params.From || params.from || "";
      const prop = from ? engine.lookupProperty({ phone: from }) : { found: false };
      res.writeHead(200, { "Content-Type": "application/xml" });
      if (prop.found) {
        res.end(
          buildVoiceSeverityTwiml({
            unit: prop.unit,
            building: prop.building,
            actionUrl: `${baseUrl(req)}/voice/severity?unit=${encodeURIComponent(prop.unit)}`,
          })
        );
      } else {
        res.end(buildVoiceWelcomeTwiml({ actionUrl: `${baseUrl(req)}/voice/unit` }));
      }
      return;
    }

    if ((req.method === "GET" || req.method === "POST") && url.pathname === "/voice/unit") {
      const params = req.method === "POST" ? parseForm(await readBody(req)) : Object.fromEntries(url.searchParams);
      const digits = String(params.Digits || params.digits || "").replace(/\D/g, "");
      const prop = digits ? engine.lookupProperty({ unit: digits }) : { found: false };
      res.writeHead(200, { "Content-Type": "application/xml" });
      if (prop.found) {
        res.end(
          buildVoiceSeverityTwiml({
            unit: prop.unit,
            building: prop.building,
            actionUrl: `${baseUrl(req)}/voice/severity?unit=${encodeURIComponent(prop.unit)}`,
          })
        );
      } else {
        res.end(
          buildVoiceErrorTwiml({
            message: `We could not find unit ${digits || "you entered"} on file. Let us try again.`,
            retryUrl: `${baseUrl(req)}/voice`,
          })
        );
      }
      return;
    }

    if ((req.method === "GET" || req.method === "POST") && url.pathname === "/voice/severity") {
      const params = req.method === "POST" ? parseForm(await readBody(req)) : Object.fromEntries(url.searchParams);
      const unit = url.searchParams.get("unit") || params.unit || "";
      const digit = String(params.Digits || params.digits || url.searchParams.get("digit") || "").replace(/\D/g, "");
      const result = runSeverityDispatch(engine, { unit, digit, from: params.From || "" });
      res.writeHead(200, { "Content-Type": "application/xml" });
      res.end(buildVoiceDispatchTwiml({ result }));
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
