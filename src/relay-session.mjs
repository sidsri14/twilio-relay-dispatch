/**
 * Twilio ConversationRelay session state machine.
 * Handles: setup, prompt, interrupt (with exact utterance rollback), dtmf, and tool-calling.
 */

export function buildConversationRelayTwiml({ wsUrl, voice = "Google.en-US-Chirp3-HD-Aoede", welcomeGreeting }) {
  const greetingAttr = welcomeGreeting
    ? ` welcomeGreeting="${escapeXml(welcomeGreeting)}"`
    : ` welcomeGreeting="RelayDispatch emergency maintenance line. Please state your unit number or enter it on your keypad, and tell me what happened."`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect>
    <ConversationRelay url="${escapeXml(wsUrl)}" voice="${escapeXml(voice)}" dtmfDetection="true" interruptible="true"${greetingAttr} />
  </Connect>
</Response>`;
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export class RelaySession {
  constructor({ engine, sendFrame, llmStream = null }) {
    this.engine = engine;
    this.sendFrame = sendFrame;
    this.llmStream = llmStream;
    this.callSid = null;
    this.from = null;
    this.unit = null;
    this.property = null;
    this.dtmfBuffer = "";
    this.history = [];
    this.toolTrace = [];
    this.activeAbort = null;
    this.inFlightAssistantText = "";
    this.activeTicket = null;
  }

  async handleEvent(msg) {
    if (!msg || typeof msg !== "object") return;

    switch (msg.type) {
      case "setup": {
        this.callSid = msg.callSid || "SIM-CALL";
        this.from = msg.from || "";
        if (this.from) {
          const prop = this.engine.lookupProperty({ phone: this.from });
          if (prop.found) {
            this.property = prop;
            this.unit = prop.unit;
            this.recordTool("lookupProperty", { phone: this.from }, prop);
          }
        }
        return { event: "setup_ack", callSid: this.callSid, unit: this.unit };
      }

      case "dtmf": {
        const digit = String(msg.digit || "");
        if (digit === "#") {
          const candidate = this.dtmfBuffer;
          this.dtmfBuffer = "";
          if (candidate) {
            return this.processCallerTurn(`My unit number is ${candidate}.`);
          }
          return null;
        }
        this.dtmfBuffer += digit;
        if (this.dtmfBuffer.length === 3) {
          const prop = this.engine.lookupProperty({ unit: this.dtmfBuffer });
          this.recordTool("lookupProperty", { unit: this.dtmfBuffer }, prop);
          if (prop.found) {
            this.property = prop;
            this.unit = prop.unit;
            this.dtmfBuffer = "";
            await this.streamResponse(
              `Got it, unit ${prop.unit} at ${prop.building}. What issue are you experiencing right now?`
            );
            return { event: "unit_verified", unit: prop.unit };
          }
        }
        return { event: "dtmf_buffered", buffer: this.dtmfBuffer };
      }

      case "interrupt": {
        if (this.activeAbort) {
          this.activeAbort.abort();
          this.activeAbort = null;
        }
        const spokenPrefix = typeof msg.utteranceUntilInterrupt === "string"
          ? msg.utteranceUntilInterrupt.trim()
          : this.inFlightAssistantText;

        if (spokenPrefix) {
          this.history.push({
            role: "assistant",
            content: `${spokenPrefix} [interrupted by caller]`,
          });
        }
        this.inFlightAssistantText = "";
        return {
          event: "interrupted",
          preservedUtterance: spokenPrefix,
          durationMs: msg.durationUntilInterruptMs ?? null,
        };
      }

      case "prompt": {
        const voicePrompt = String(msg.voicePrompt || "").trim();
        if (!voicePrompt) return null;
        return this.processCallerTurn(voicePrompt);
      }

      case "error": {
        return { event: "error_logged", description: msg.description || "unknown" };
      }

      default:
        return null;
    }
  }

  async processCallerTurn(text) {
    this.history.push({ role: "user", content: text });

    // Extract unit number if mentioned in speech
    if (!this.unit) {
      const unitMatch = text.match(/\b(?:unit|apt|apartment|suite|#)?\s*(\d{3})\b/i);
      if (unitMatch) {
        const prop = this.engine.lookupProperty({ unit: unitMatch[1] });
        this.recordTool("lookupProperty", { unit: unitMatch[1] }, prop);
        if (prop.found) {
          this.property = prop;
          this.unit = prop.unit;
        } else {
          this.unit = unitMatch[1];
        }
      }
    }

    if (/thank|bye|goodbye|that'?s all/i.test(text) && this.activeTicket) {
      const reply = `You're all set. Ticket ${this.activeTicket.ticketId} is confirmed with ${this.activeTicket.technician.name}. Stay safe, goodbye.`;
      await this.streamResponse(reply);
      this.sendFrame({ type: "end", handoffData: JSON.stringify({ ticketId: this.activeTicket.ticketId }) });
      return { event: "call_ended", ticketId: this.activeTicket.ticketId };
    }

    // Check if caller described an issue
    const triage = this.engine.triageSeverity({ description: text });
    const hasIssueSignal =
      triage.priority !== "P2_ROUTINE" ||
      /\b(broken|leak|water|heat|cold|lock|power|outage|repair|fix|noise|pipe|sink|toilet|door)\b/i.test(text);

    if (!this.unit && !hasIssueSignal) {
      const reply = "I can dispatch someone right away. Could you tell me your 3-digit unit number or enter it on your keypad, and describe the issue?";
      await this.streamResponse(reply);
      return { event: "clarify_unit_and_issue" };
    }

    if (!this.unit && hasIssueSignal) {
      const safetyLead = triage.safetyInstruction
        ? `${triage.safetyInstruction} `
        : "";
      const reply = `${safetyLead}What is your 3-digit unit number so I can dispatch a ${triage.trade} technician?`;
      await this.streamResponse(reply);
      return { event: "clarify_unit" };
    }

    if (this.unit && !hasIssueSignal && !this.activeTicket) {
      const buildingPart = this.property ? ` at ${this.property.building}` : "";
      const reply = `Thanks, I have unit ${this.unit}${buildingPart}. What maintenance or emergency issue are you calling about?`;
      await this.streamResponse(reply);
      return { event: "clarify_issue" };
    }

    // Both unit and issue known -> triage & dispatch!
    this.recordTool("triageSeverity", { description: text }, triage);
    const ticket = this.engine.dispatchTechnician({
      unit: this.unit,
      issueSummary: text,
      trade: triage.trade,
      priority: triage.priority,
      safetyInstruction: triage.safetyInstruction,
    });
    this.activeTicket = ticket;
    this.recordTool("dispatchTechnician", { unit: this.unit, trade: triage.trade, priority: triage.priority }, ticket);

    let reply = "";
    if (this.llmStream) {
      reply = await this.llmStream({
        history: this.history,
        property: this.property,
        triage,
        ticket,
      });
    } else {
      const shutoffHint =
        triage.trade === "plumbing" && this.property?.shutoffLocation
          ? ` Your water shutoff valve is ${this.property.shutoffLocation}.`
          : "";
      const safetyPart = triage.safetyInstruction ? `${triage.safetyInstruction}${shutoffHint} ` : "";
      reply =
        `${safetyPart}I have created ${ticket.priority.replace("_", " ")} ticket ${ticket.ticketId} for unit ${ticket.unit}. ` +
        `${ticket.technician.name} is dispatched and will arrive in about ${ticket.technician.etaMinutes} minutes. Is there anything else I can help with?`;
    }

    await this.streamResponse(reply);
    return { event: "dispatched", ticket };
  }

  recordTool(name, input, output) {
    this.toolTrace.push({
      timestamp: new Date().toISOString(),
      name,
      input,
      output,
    });
  }

  async streamResponse(fullText) {
    if (this.activeAbort) {
      this.activeAbort.abort();
    }
    const controller = new AbortController();
    this.activeAbort = controller;
    this.inFlightAssistantText = "";

    const words = fullText.split(/(\s+)/);
    for (let i = 0; i < words.length; i += 4) {
      if (controller.signal.aborted) {
        return false;
      }
      const chunk = words.slice(i, i + 4).join("");
      const isLast = i + 4 >= words.length;
      this.inFlightAssistantText += chunk;
      this.sendFrame({
        type: "text",
        token: chunk,
        last: isLast,
      });
    }

    if (!controller.signal.aborted) {
      this.history.push({ role: "assistant", content: fullText });
      this.inFlightAssistantText = "";
      this.activeAbort = null;
      return true;
    }
    return false;
  }
}
