# RelayDispatch — Twilio ConversationRelay Voice AI Agent

**Track 1: The Voice AI Agent** · Built for the **Twilio Voice AI Hackathon** (`$30,000` prize pool).

RelayDispatch is a real-time emergency maintenance & field-service voice AI dispatcher powered by **Twilio ConversationRelay** (`<Connect><ConversationRelay ... /></Connect>`). It handles live phone calls, DTMF keypad unit verification, safety-critical triage, deterministic technician dispatch, and graceful barge-in (`interrupt`) context rollback.

## Architecture

- **`POST /twiml`** (`src/server.mjs`): Returns TwiML connecting the call to `/ws/relay` with `dtmfDetection="true"` and `interruptible="true"`.
- **`WS /ws/relay`** (`src/relay-session.mjs`): Handles Twilio ConversationRelay WebSocket frames:
  - `setup`: Resolves caller phone number against property records.
  - `dtmf`: Buffers 3-digit unit numbers entered via phone keypad.
  - `prompt`: Extracts unit/issue context, runs `triageSeverity` + `dispatchTechnician`, and streams `text` token frames (`last: false` / `last: true`).
  - `interrupt`: Aborts in-flight token streaming via `AbortController` and preserves the exact `utteranceUntilInterrupt` prefix in conversation history.
- **`DispatchEngine`** (`src/dispatch-engine.mjs`): Deterministic P0/P1/P2 severity triage, shutoff-valve safety instructions, and live technician assignment.
- **Interactive Browser Simulator** (`docs/index.html`): Zero-setup web demo with Web Speech API, DTMF keypad, barge-in simulation, and live ConversationRelay frame trace.

## Quickstart & Tests

```bash
npm install
npm test
npm start
```

Expose locally with `ngrok http 3000` and point your Twilio phone number's Voice webhook to `https://<your-ngrok>/twiml`.

## Trial mode — $0 live demo (no ConversationRelay)

ConversationRelay is **not available on Twilio trial accounts**, but a trial's **75 free voice minutes** support basic Programmable Voice (`<Gather>` / `<Say>`). The trial flow runs the **same `DispatchEngine`** deterministically — no LLM, no WebSocket — so the agent can be demoed live on a `$0` trial:

- **`GET|POST /voice`** → greeting, then `<Gather input="dtmf" numDigits="3">` for the unit number (auto-routes to the menu if the caller's `From` matches a property).
- **`POST /voice/unit`** → looks up the unit and presents the severity menu (`numDigits="1"`).
- **`POST /voice/severity?unit=…`** → runs `triageSeverity` + `dispatchTechnician`, then `<Say>`s the ticket, technician, ETA, safety instruction and (for plumbing) the shutoff location.

Severity menu: **1** gas/CO (P0 HVAC, evacuate), **2** flooding (P0 plumbing + shutoff hint), **3** HVAC (P1), **4** routine (P2).

### Live runbook (no spend)

```bash
npm start                         # serves /voice alongside /twiml
ngrok http 3000                   # public HTTPS tunnel -> copy the https URL
# Twilio Console → Phone Numbers → your trial number → Voice config:
#   "A call comes in" → Webhook → https://<ngrok>/voice → HTTP POST
# Verify your own phone as a caller ID, then dial the trial number.
```

Smoke-test locally without a phone:

```bash
curl http://localhost:3000/voice
curl -X POST -d "Digits=402" http://localhost:3000/voice/unit
curl -X POST -d "Digits=2"  "http://localhost:3000/voice/severity?unit=402"   # -> DSP ticket, Elena Vance, shutoff
curl http://localhost:3000/api/tickets
```

> The ConversationRelay path (`/twiml` + `/ws/relay`) remains the production-grade agent but requires an **upgraded** Twilio account; `/voice` is the trial-compatible equivalent for a `$0` live demo.
