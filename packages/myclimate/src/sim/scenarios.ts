/**
 * Simulator scenarios. Quirks come from community reports (PROTOCOL.md §4); tune them with what
 * prompt 02 learns from real transcripts.
 */

export interface SimQuirks {
  /** Ignore discovery while a session is open (default true: the real module takes one client). */
  singleClient?: boolean;
  /** Only hear unicast discovery (bind UDP to the host address, so broadcasts don't arrive). */
  unicastOnly?: boolean;
  /** Close each session this long after it opens. */
  dropSessionAfterMs?: number;
  /** After a session ends, ignore discovery for this long ("connection table full"). */
  refuseAfterDropMs?: number;
  /** Probability (0–1) of applying a command but not acknowledging it. */
  dropAckRate?: number;
  /** Delay before acknowledging a command. */
  ackDelayMs?: number;
  /** Omit fanSpeed unless the mode uses the fan (crashes naive parsers). */
  omitFanSpeedUnlessFan?: boolean;
  /** Write each outgoing document in several chunks. */
  splitWrites?: boolean;
  /** Send the ack and the following push in one TCP write. */
  coalesceWrites?: boolean;
  /** Push state after each change (default true). */
  pushOnChange?: boolean;
  /** Send <response>discovery</response> on connect (default true). */
  sendDiscoveryResponse?: boolean;
  /** Wait this long after connecting before sending the discovery response (Tim's unit: ~5 s). */
  discoveryResponseDelayMs?: number;
  /** Ignore requests that arrive before the discovery response has been sent. */
  ignoreRequestsBeforeIntroduction?: boolean;
  /**
   * Ignore requests for this long after the discovery response. A model, UNVERIFIED, of Tim's unit
   * on 4 Dec 2026: it often introduced itself early and then left the first request unanswered.
   */
  ignoreRequestsForMsAfterIntroduction?: number;
  /** Wait this long after a discovery datagram before connecting back (Tim's unit: ~1.5 s). */
  connectBackDelayMs?: number;
  /** Probability (0–1) of ignoring a get request. */
  ignoreRequestRate?: number;
  /** roomTemp drifts toward the setpoint while heating or cooling, in °C per minute. */
  thermalRatePerMin?: number;
  /** Report <roomTemp id="N"> for each zone, as the real module does (VERIFIED 2026-11-29). */
  perZoneRoomTemp?: boolean;
}

export interface SimState {
  system: 'on' | 'off';
  type: string;
  mode: string;
  setPoint: number;
  roomTemp: number;
  zoneList: string[];
  fanSpeed?: number;
}

export interface SimScenario {
  name: string;
  description: string;
  installation: {
    appliances: Array<{ type: string; zones: string[] }>;
    zoneNames?: Record<string, string>;
  };
  initialState: SimState;
  quirks: SimQuirks;
  /** Seed for the simulator's random choices, so flaky runs repeat. */
  seed?: number;
}

const HOUSE = {
  appliances: [
    { type: 'heat', zones: ['1', '2', '3', '4'] },
    { type: 'cool', zones: [] },
    { type: 'evap', zones: ['Common'] },
  ],
  zoneNames: { '1': 'Living', '2': 'Bedrooms', '3': 'Study', '4': 'Rumpus' },
};

/** The real system at home (installation response, 29 Nov 2026): heat + refrigerated cool, two zones. */
const TWO_STOREY = {
  appliances: [
    { type: 'heat', zones: ['1', '2'] },
    { type: 'cool', zones: ['1', '2'] },
    { type: 'evap', zones: [] },
  ],
  zoneNames: { '1': 'downstairs', '2': 'upstairs' },
};

const HEATING: SimState = {
  system: 'on',
  type: 'heat',
  mode: 'thermo',
  setPoint: 21,
  roomTemp: 18,
  zoneList: ['1', '2'],
  fanSpeed: 3,
};

export const SCENARIOS: Record<string, SimScenario> = {
  healthy: {
    name: 'healthy',
    description: 'Gas heater with 4 zones plus evap; answers promptly; pushes state on change.',
    installation: HOUSE,
    initialState: HEATING,
    quirks: { singleClient: true, pushOnChange: true, thermalRatePerMin: 0.5 },
  },
  flaky: {
    name: 'flaky',
    description: 'Drops sessions after 8 s, loses 25% of acks, splits TCP writes.',
    installation: HOUSE,
    initialState: HEATING,
    quirks: {
      singleClient: true,
      dropSessionAfterMs: 8_000,
      dropAckRate: 0.25,
      splitWrites: true,
      omitFanSpeedUnlessFan: true,
    },
    seed: 42,
  },
  'unicast-only': {
    name: 'unicast-only',
    description:
      'Only hears discovery sent straight to its IP (broadcasts are lost on the network).',
    installation: HOUSE,
    initialState: HEATING,
    quirks: { singleClient: true, unicastOnly: true },
  },
  'table-full': {
    name: 'table-full',
    description: 'Drops sessions after 5 s and then ignores discovery for 6 s.',
    installation: HOUSE,
    initialState: HEATING,
    quirks: { singleClient: true, dropSessionAfterMs: 5_000, refuseAfterDropMs: 6_000 },
  },
  'slow-acks': {
    name: 'slow-acks',
    description: 'Acknowledges commands after 2.5 s and coalesces ack + push into one write.',
    installation: HOUSE,
    initialState: HEATING,
    quirks: { singleClient: true, ackDelayMs: 2_500, coalesceWrites: true },
  },
  'slow-start': {
    name: 'slow-start',
    description:
      "Like Tim's module on 29 Nov 2026: connects back 1.5 s after discovery, introduces itself 5 s later, and ignores anything sent before that.",
    installation: HOUSE,
    initialState: HEATING,
    quirks: {
      singleClient: true,
      connectBackDelayMs: 1_500,
      discoveryResponseDelayMs: 5_000,
      ignoreRequestsBeforeIntroduction: true,
    },
  },
  'deaf-start': {
    name: 'deaf-start',
    description:
      "Introduces itself 1.4 s after connecting, then ignores requests for 6 s (a model of Tim's unit on 4 Dec 2026, when most first requests went unanswered).",
    installation: TWO_STOREY,
    initialState: HEATING,
    quirks: {
      singleClient: true,
      connectBackDelayMs: 1_500,
      discoveryResponseDelayMs: 1_400,
      ignoreRequestsBeforeIntroduction: true,
      ignoreRequestsForMsAfterIntroduction: 6_000,
      perZoneRoomTemp: true,
    },
  },
  home: {
    name: 'home',
    description:
      'The real system at home (29 Nov 2026): heat + refrigerated cool, zones downstairs and upstairs, heating off at 20 °C, slow to introduce itself, a temperature per zone.',
    installation: TWO_STOREY,
    initialState: {
      system: 'off',
      type: 'heat',
      mode: 'thermo',
      setPoint: 20,
      roomTemp: 21,
      zoneList: ['1', '2'],
      fanSpeed: 3,
    },
    quirks: {
      singleClient: true,
      connectBackDelayMs: 1_500,
      discoveryResponseDelayMs: 5_000,
      ignoreRequestsBeforeIntroduction: true,
      omitFanSpeedUnlessFan: true,
      perZoneRoomTemp: true,
      thermalRatePerMin: 0.5,
    },
  },
  'evap-only': {
    name: 'evap-only',
    description: 'Evaporative cooler only, running at speed 5.',
    installation: {
      appliances: [
        { type: 'heat', zones: [] },
        { type: 'evap', zones: ['Common'] },
      ],
    },
    initialState: {
      system: 'on',
      type: 'evap',
      mode: 'manual',
      setPoint: 0,
      roomTemp: 27,
      zoneList: ['Common'],
      fanSpeed: 5,
    },
    quirks: { singleClient: true, omitFanSpeedUnlessFan: false },
  },
};

export function scenarioNames(): string[] {
  return Object.keys(SCENARIOS);
}
