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
