/**
 * Deterministic field-service triage & technician dispatch engine.
 * Used by both the Twilio ConversationRelay server and the test suite.
 */

export const PROPERTIES = [
  {
    unit: "402",
    building: "Harborview Lofts",
    address: "214 Pier Ave, Suite 402",
    tenantName: "Maya Lin",
    phone: "+14155550142",
    shutoffLocation: "under the kitchen sink behind the left panel",
  },
  {
    unit: "118",
    building: "Oakridge Commons",
    address: "88 Oakridge Blvd, Unit 118",
    tenantName: "Carlos Mendez",
    phone: "+14155550118",
    shutoffLocation: "in the hallway utility closet next to the breaker box",
  },
  {
    unit: "705",
    building: "Skyline Tower",
    address: "500 Market St, Apt 705",
    tenantName: "Priya Nair",
    phone: "+14155550705",
    shutoffLocation: "behind the bathroom access hatch",
  },
];

export const TECHNICIANS = [
  { id: "TECH-101", name: "Elena Vance", trade: "plumbing", etaMinutes: 18, available: true },
  { id: "TECH-102", name: "Marcus Cole", trade: "electrical", etaMinutes: 22, available: true },
  { id: "TECH-103", name: "Devon Brooks", trade: "hvac", etaMinutes: 30, available: true },
  { id: "TECH-104", name: "Samira Patel", trade: "locksmith", etaMinutes: 15, available: true },
];

export class DispatchEngine {
  constructor() {
    this.tickets = new Map();
    this.seq = 1000;
    this.techAvailability = new Map(TECHNICIANS.map((t) => [t.id, t.available]));
  }

  lookupProperty({ unit, phone }) {
    const cleanUnit = unit ? String(unit).replace(/\D/g, "") : "";
    const cleanPhone = phone ? String(phone).replace(/\s+/g, "") : "";
    const match = PROPERTIES.find(
      (p) => (cleanUnit && p.unit === cleanUnit) || (cleanPhone && p.phone === cleanPhone)
    );
    if (!match) {
      return { found: false, message: "No matching unit or phone number found on file." };
    }
    return {
      found: true,
      unit: match.unit,
      building: match.building,
      address: match.address,
      tenantName: match.tenantName,
      shutoffLocation: match.shutoffLocation,
    };
  }

  triageSeverity({ description }) {
    const text = String(description || "").toLowerCase();
    const isGas = /\bgas\b|smell gas|rotten egg|carbon monoxide/.test(text);
    const isElectricalHazard = /spark|smoke|fire|burning smell|exposed wire|power out/.test(text);
    const isFlood = /burst|flood|gushing|water everywhere|leak|pipe broke|overflow/.test(text);
    const isLockout = /locked out|lockout|broken lock|key snapped/.test(text);
    const isHvac = /no heat|freezing|ac broken|furnace|thermostat|hvac/.test(text);

    let trade = "general";
    let priority = "P2_ROUTINE";
    let slaMinutes = 240;
    let safetyInstruction = null;

    if (isGas) {
      trade = "hvac";
      priority = "P0_CRITICAL";
      slaMinutes = 15;
      safetyInstruction =
        "Evacuate the unit immediately, do not flip any light switches, and call 911 once you are safely outside.";
    } else if (isElectricalHazard) {
      trade = "electrical";
      priority = "P0_CRITICAL";
      slaMinutes = 20;
      safetyInstruction =
        "Stay clear of the panel or outlet and shut off the main breaker only if it is safe to reach.";
    } else if (isFlood) {
      trade = "plumbing";
      priority = "P0_CRITICAL";
      slaMinutes = 20;
      safetyInstruction = "Close the main water shutoff valve right away to stop further flooding.";
    } else if (isLockout) {
      trade = "locksmith";
      priority = "P1_URGENT";
      slaMinutes = 30;
    } else if (isHvac) {
      trade = "hvac";
      priority = "P1_URGENT";
      slaMinutes = 60;
    }

    return { trade, priority, slaMinutes, safetyInstruction };
  }

  dispatchTechnician({ unit, issueSummary, trade, priority, safetyInstruction }) {
    this.seq += 1;
    const ticketId = `DSP-${this.seq}`;
    const tech =
      TECHNICIANS.find((t) => t.trade === trade && this.techAvailability.get(t.id)) ||
      TECHNICIANS.find((t) => this.techAvailability.get(t.id)) ||
      TECHNICIANS[0];

    const ticket = {
      ticketId,
      unit: unit || "unverified",
      issueSummary,
      trade,
      priority,
      safetyInstruction: safetyInstruction || null,
      technician: {
        id: tech.id,
        name: tech.name,
        etaMinutes: tech.etaMinutes,
      },
      status: priority === "P0_CRITICAL" ? "DISPATCHED_PRIORITY" : "DISPATCHED",
      createdAt: new Date().toISOString(),
    };

    this.tickets.set(ticketId, ticket);
    return ticket;
  }

  listTickets() {
    return Array.from(this.tickets.values()).reverse();
  }
}
