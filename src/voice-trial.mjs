/**
 * Trial-compatible TwiML (Programmable Voice) dispatcher.
 *
 * ConversationRelay is NOT available on Twilio trial accounts, but a trial's
 * 75 free voice minutes DO support basic <Gather>/<Say> Programmable Voice.
 * This module provides a deterministic, no-LLM call flow that runs the same
 * DispatchEngine as the ConversationRelay path, so the agent can be demoed live
 * on a $0 trial account:
 *
 *   greeting -> 3-digit unit (DTMF) -> severity menu (DTMF) -> triage + dispatch -> spoken ticket
 *
 * TwiML is stateless; the verified unit is carried forward as a query parameter
 * on the <Gather> action URL.
 */

export const SEVERITY_MENU = {
  "1": { label: "a gas smell or carbon monoxide", description: "I smell gas, a rotten egg smell in the unit" },
  "2": { label: "flooding or a burst pipe", description: "water is flooding everywhere, a burst pipe is gushing" },
  "3": { label: "no heat or an air conditioning problem", description: "there is no heat, the furnace is not working" },
  "4": { label: "another non-emergency issue", description: "general repair needed, minor noise" },
};

export const VOICE = "Polly.Joanna";

export function severityToDescription(digit) {
  const key = String(digit);
  return (SEVERITY_MENU[key] || SEVERITY_MENU["4"]).description;
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

const XML_HEADER = '<?xml version="1.0" encoding="UTF-8"?>';

export function buildVoiceWelcomeTwiml({ actionUrl }) {
  return `${XML_HEADER}
<Response>
  <Gather input="dtmf" numDigits="3" timeout="8" action="${escapeXml(actionUrl)}" method="POST">
    <Say voice="${VOICE}">Thank you for calling RelayDispatch emergency maintenance. Please enter your three digit unit number on your keypad.</Say>
  </Gather>
  <Say voice="${VOICE}">We did not receive a unit number. If this is an emergency, please hang up and dial again. Goodbye.</Say>
  <Hangup/>
</Response>`;
}

export function buildVoiceSeverityTwiml({ unit, building, actionUrl }) {
  const where = building ? ` at ${building}` : "";
  const menu =
    "Press 1 for a gas smell or carbon monoxide. " +
    "Press 2 for flooding or a burst pipe. " +
    "Press 3 for a heating or air conditioning problem. " +
    "Or press 4 for any other non-emergency issue.";
  return `${XML_HEADER}
<Response>
  <Gather input="dtmf" numDigits="1" timeout="8" action="${escapeXml(actionUrl)}" method="POST">
    <Say voice="${VOICE}">Unit ${escapeXml(unit)}${escapeXml(where)} confirmed. To route a technician, ${escapeXml(menu)}</Say>
  </Gather>
  <Say voice="${VOICE}">We did not receive a selection. Please call back and try again. Goodbye.</Say>
  <Hangup/>
</Response>`;
}

export function buildVoiceDispatchTwiml({ result }) {
  const { ticket, triage, shutoffLocation } = result;
  const safety = triage.safetyInstruction ? `${triage.safetyInstruction} ` : "";
  const shut = shutoffLocation ? `Your water shutoff valve is ${shutoffLocation}. ` : "";
  const priorityWords = ticket.priority.replace(/_/g, " ").toLowerCase();
  const spoken =
    `${safety}${shut}` +
    `I have created ${priorityWords} ticket ${ticket.ticketId} for unit ${ticket.unit}. ` +
    `${ticket.technician.name} is dispatched and will arrive in about ${ticket.technician.etaMinutes} minutes. ` +
    `Thank you for calling RelayDispatch. Goodbye.`;
  return `${XML_HEADER}
<Response>
  <Say voice="${VOICE}">${escapeXml(spoken)}</Say>
  <Hangup/>
</Response>`;
}

export function buildVoiceErrorTwiml({ message, retryUrl }) {
  const tail = retryUrl
    ? `<Redirect method="POST">${escapeXml(retryUrl)}</Redirect>`
    : `<Hangup/>`;
  return `${XML_HEADER}
<Response>
  <Say voice="${VOICE}">${escapeXml(message)}</Say>
  ${tail}
</Response>`;
}

/**
 * Resolve the caller's property and run the real DispatchEngine triage + dispatch.
 * Prefers an explicit unit; falls back to a phone match if no unit is supplied.
 */
export function runSeverityDispatch(engine, { unit, digit, from } = {}) {
  let property = null;
  let resolvedUnit = unit ? String(unit).replace(/\D/g, "") : "";

  if (resolvedUnit) {
    property = engine.lookupProperty({ unit: resolvedUnit });
  } else if (from) {
    property = engine.lookupProperty({ phone: from });
  }
  if (property && property.found) {
    resolvedUnit = property.unit;
  }

  const description = severityToDescription(digit);
  const triage = engine.triageSeverity({ description });
  const ticket = engine.dispatchTechnician({
    unit: resolvedUnit || "unverified",
    issueSummary: description,
    trade: triage.trade,
    priority: triage.priority,
    safetyInstruction: triage.safetyInstruction,
  });
  const shutoffLocation =
    triage.trade === "plumbing" && property?.found ? property.shutoffLocation || null : null;

  return {
    property: property?.found ? property : null,
    triage,
    ticket,
    shutoffLocation,
  };
}
