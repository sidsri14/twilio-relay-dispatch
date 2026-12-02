import test from "node:test";
import assert from "node:assert/strict";
import WebSocket from "ws";
import { DispatchEngine } from "../src/dispatch-engine.mjs";
import { RelaySession, buildConversationRelayTwiml } from "../src/relay-session.mjs";
import { createRelayServer } from "../src/server.mjs";

test("buildConversationRelayTwiml returns valid ConversationRelay TwiML", () => {
  const xml = buildConversationRelayTwiml({ wsUrl: "wss://example.ngrok.app/ws/relay" });
  assert.match(xml, /<ConversationRelay /);
  assert.match(xml, /url="wss:\/\/example\.ngrok\.app\/ws\/relay"/);
  assert.match(xml, /dtmfDetection="true"/);
  assert.match(xml, /interruptible="true"/);
});

test("RelaySession verifies unit via DTMF and dispatches P0 plumbing ticket", async () => {
  const engine = new DispatchEngine();
  const frames = [];
  const session = new RelaySession({ engine, sendFrame: (f) => frames.push(f) });

  await session.handleEvent({ type: "setup", callSid: "CA123", from: "+19999999999" });
  await session.handleEvent({ type: "dtmf", digit: "4" });
  await session.handleEvent({ type: "dtmf", digit: "0" });
  const unitRes = await session.handleEvent({ type: "dtmf", digit: "2" });

  assert.equal(unitRes.event, "unit_verified");
  assert.equal(unitRes.unit, "402");

  const promptRes = await session.handleEvent({
    type: "prompt",
    voicePrompt: "Water is gushing from a burst pipe under my sink!",
  });

  assert.equal(promptRes.event, "dispatched");
  assert.equal(promptRes.ticket.priority, "P0_CRITICAL");
  assert.equal(promptRes.ticket.trade, "plumbing");
  assert.equal(promptRes.ticket.technician.name, "Elena Vance");

  const fullReply = frames
    .filter((f) => f.type === "text")
    .map((f) => f.token)
    .join("");
  assert.match(fullReply, /DSP-1001/);
  assert.match(fullReply, /under the kitchen sink/);
  assert.equal(frames.at(-1).last, true);
});

test("RelaySession handles barge-in interrupt and preserves exact spoken prefix in history", async () => {
  const engine = new DispatchEngine();
  const frames = [];
  const session = new RelaySession({ engine, sendFrame: (f) => frames.push(f) });

  await session.handleEvent({ type: "setup", callSid: "CA999", from: "+14155550118" });
  const interruptRes = await session.handleEvent({
    type: "interrupt",
    utteranceUntilInterrupt: "Close the main water",
    durationUntilInterruptMs: 920,
  });

  assert.equal(interruptRes.event, "interrupted");
  assert.equal(interruptRes.preservedUtterance, "Close the main water");
  assert.equal(session.history.at(-1).role, "assistant");
  assert.match(session.history.at(-1).content, /\[interrupted by caller\]/);
});

test("RelaySession ends call cleanly on goodbye after ticket dispatch", async () => {
  const engine = new DispatchEngine();
  const frames = [];
  const session = new RelaySession({ engine, sendFrame: (f) => frames.push(f) });

  await session.handleEvent({ type: "setup", callSid: "CA705", from: "+14155550705" });
  await session.handleEvent({ type: "prompt", voicePrompt: "I smell gas near the stove." });
  const endRes = await session.handleEvent({ type: "prompt", voicePrompt: "Thanks, goodbye!" });

  assert.equal(endRes.event, "call_ended");
  assert.equal(frames.at(-1).type, "end");
  assert.match(frames.at(-1).handoffData, /DSP-1001/);
});

test("HTTP + WebSocket ConversationRelay server end-to-end flow", async () => {
  const { server } = createRelayServer();
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();

  try {
    const twimlRes = await fetch(`http://127.0.0.1:${port}/twiml`, { method: "POST" });
    assert.equal(twimlRes.status, 200);
    const twimlBody = await twimlRes.text();
    assert.match(twimlBody, /ConversationRelay/);

    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/relay`);
    await new Promise((resolve) => ws.on("open", resolve));

    const received = [];
    ws.on("message", (data) => received.push(JSON.parse(String(data))));

    ws.send(JSON.stringify({ type: "setup", callSid: "CA-E2E", from: "+14155550142" }));
    ws.send(JSON.stringify({ type: "prompt", voicePrompt: "My front door lock snapped and I am locked out." }));

    await new Promise((resolve) => setTimeout(resolve, 150));
    const joined = received.filter((m) => m.type === "text").map((m) => m.token).join("");
    assert.match(joined, /Samira Patel/);

    const ticketsRes = await fetch(`http://127.0.0.1:${port}/api/tickets`);
    const ticketsJson = await ticketsRes.json();
    assert.equal(ticketsJson.tickets.length, 1);
    assert.equal(ticketsJson.tickets[0].trade, "locksmith");

    ws.close();
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
