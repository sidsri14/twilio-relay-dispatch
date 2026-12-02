import test from "node:test";
import assert from "node:assert/strict";
import { DispatchEngine } from "../src/dispatch-engine.mjs";
import {
  buildVoiceWelcomeTwiml,
  buildVoiceSeverityTwiml,
  buildVoiceDispatchTwiml,
  buildVoiceErrorTwiml,
  runSeverityDispatch,
  severityToDescription,
} from "../src/voice-trial.mjs";
import { createRelayServer } from "../src/server.mjs";

test("buildVoiceWelcomeTwiml gathers a 3-digit unit and posts to the unit action", () => {
  const xml = buildVoiceWelcomeTwiml({ actionUrl: "https://example.ngrok.app/voice/unit" });
  assert.match(xml, /<Gather input="dtmf" numDigits="3"/);
  assert.match(xml, /action="https:\/\/example\.ngrok\.app\/voice\/unit"/);
  assert.match(xml, /<Say /);
});

test("buildVoiceSeverityTwiml gathers a 1-digit selection and escapes values", () => {
  const xml = buildVoiceSeverityTwiml({
    unit: "402",
    building: "Harborview & Lofts",
    actionUrl: "https://example.ngrok.app/voice/severity?unit=402",
  });
  assert.match(xml, /numDigits="1"/);
  assert.match(xml, /action="https:\/\/example\.ngrok\.app\/voice\/severity\?unit=402"/);
  assert.match(xml, /Harborview &amp; Lofts/);
});

test("severityToDescription maps digits and defaults to routine", () => {
  assert.match(severityToDescription("1"), /gas/i);
  assert.match(severityToDescription("2"), /flood|burst/i);
  assert.match(severityToDescription("3"), /heat|furnace/i);
  assert.match(severityToDescription("4"), /general repair|non-emergency/i);
  assert.equal(severityToDescription("9"), severityToDescription("4"));
});

test("runSeverityDispatch: flood for unit 402 -> P0 plumbing, Elena Vance, shutoff", () => {
  const engine = new DispatchEngine();
  const result = runSeverityDispatch(engine, { unit: "402", digit: "2" });
  assert.equal(result.triage.priority, "P0_CRITICAL");
  assert.equal(result.triage.trade, "plumbing");
  assert.equal(result.ticket.technician.name, "Elena Vance");
  assert.equal(result.ticket.unit, "402");
  assert.match(result.shutoffLocation, /under the kitchen sink/);
});

test("runSeverityDispatch: gas for unit 705 -> P0 hvac with evacuate safety instruction", () => {
  const engine = new DispatchEngine();
  const result = runSeverityDispatch(engine, { unit: "705", digit: "1" });
  assert.equal(result.triage.priority, "P0_CRITICAL");
  assert.equal(result.triage.trade, "hvac");
  assert.match(result.triage.safetyInstruction, /Evacuate/);
  assert.equal(result.shutoffLocation, null);
});

test("runSeverityDispatch: hvac (3) is P1, routine (4) is P2", () => {
  const engine = new DispatchEngine();
  const hvac = runSeverityDispatch(engine, { unit: "118", digit: "3" });
  assert.equal(hvac.triage.priority, "P1_URGENT");
  assert.equal(hvac.ticket.technician.name, "Devon Brooks");

  const routine = runSeverityDispatch(engine, { unit: "402", digit: "4" });
  assert.equal(routine.triage.priority, "P2_ROUTINE");
  assert.equal(routine.ticket.technician.name, "Elena Vance");
  assert.equal(routine.ticket.status, "DISPATCHED");
});

test("runSeverityDispatch: falls back to phone lookup when no unit is supplied", () => {
  const engine = new DispatchEngine();
  const result = runSeverityDispatch(engine, { unit: "", digit: "2", from: "+14155550118" });
  assert.equal(result.property.building, "Oakridge Commons");
  assert.equal(result.ticket.unit, "118");
});

test("buildVoiceDispatchTwiml speaks the ticket id, technician and shutoff", () => {
  const engine = new DispatchEngine();
  const result = runSeverityDispatch(engine, { unit: "402", digit: "2" });
  const xml = buildVoiceDispatchTwiml({ result });
  assert.match(xml, /DSP-1001/);
  assert.match(xml, /Elena Vance/);
  assert.match(xml, /under the kitchen sink/);
  assert.match(xml, /<Hangup\/>/);
});

test("buildVoiceErrorTwiml includes a redirect back to the retry url", () => {
  const xml = buildVoiceErrorTwiml({
    message: "We could not find unit 999 on file.",
    retryUrl: "https://example.ngrok.app/voice",
  });
  assert.match(xml, /could not find unit 999/);
  assert.match(xml, /<Redirect method="POST">https:\/\/example\.ngrok\.app\/voice<\/Redirect>/);
});

test("HTTP trial flow end-to-end: /voice -> /voice/unit -> /voice/severity", async () => {
  const { server } = createRelayServer();
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();
  const formPost = (path, body) =>
    fetch(`http://127.0.0.1:${port}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });

  try {
    const welcome = await (await fetch(`http://127.0.0.1:${port}/voice`)).text();
    assert.match(welcome, /numDigits="3"/);
    assert.match(welcome, /\/voice\/unit/);

    const unit = await (await formPost("/voice/unit", "Digits=402")).text();
    assert.match(unit, /numDigits="1"/);
    assert.match(unit, /unit 402/i);

    const dispatched = await (await formPost("/voice/severity?unit=402", "Digits=2")).text();
    assert.match(dispatched, /DSP-1001/);
    assert.match(dispatched, /Elena Vance/);
    assert.match(dispatched, /under the kitchen sink/);

    const unknown = await (await formPost("/voice/unit", "Digits=999")).text();
    assert.match(unknown, /could not find unit 999/);
    assert.match(unknown, /<Redirect/);

    const tickets = await (await fetch(`http://127.0.0.1:${port}/api/tickets`)).json();
    assert.equal(tickets.tickets.length, 1);
    assert.equal(tickets.tickets[0].trade, "plumbing");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
