/**
 * Types for the MyClimate v1 local protocol. See docs/PROTOCOL.md for the source of each fact
 * and its status (KNOWN / VERIFY / VERIFIED).
 */

export type Verb = 'get' | 'post' | 'response' | 'delete';
export const VERBS: ReadonlySet<string> = new Set<Verb>(['get', 'post', 'response', 'delete']);

export type ApplianceType = 'heat' | 'cool' | 'evap';
export const APPLIANCE_TYPES: readonly ApplianceType[] = ['heat', 'cool', 'evap'];

export function isApplianceType(value: unknown): value is ApplianceType {
  return typeof value === 'string' && (APPLIANCE_TYPES as readonly string[]).includes(value);
}

/** A parsed XML element (the protocol is flat, so trees stay shallow). */
export interface XmlNode {
  name: string;
  text: string;
  attrs: Record<string, string>;
  children: XmlNode[];
}

/** One `<myclimate>…</myclimate>` document. */
export interface Message {
  verb: Verb;
  /** Text of the verb element, e.g. `discovery`, `installation`, `getzoneinfo`, `postzoneinfo`, `connection`. */
  name: string;
  /**
   * Leaf children of the root (excluding the verb element) as text. Nested elements are flattened
   * as `parent.child`; repeated names get `#2`, `#3`… suffixes.
   */
  fields: Record<string, string>;
  /** Children of the root element in document order, for decoders that need structure. */
  nodes: XmlNode[];
  /** The raw document as received or sent. */
  raw: string;
}

export interface InstalledAppliance {
  type: string;
  zones: string[];
}

/**
 * What the module says about itself in `<response>discovery</response>` (PROTOCOL.md §3.2).
 * VERIFIED 2026-11-29: ip, serial, version, port, status. Anything else lands in `extra`.
 */
export interface ModuleInfo {
  ip?: string;
  serial?: string;
  version?: string;
  /** Advertised TCP port (10002 on Tim's unit). Purpose UNVERIFIED. */
  port?: number;
  /** "router" on Tim's unit (presumably: joined to the home Wi-Fi). UNVERIFIED meaning. */
  status?: string;
  extra: Record<string, string>;
}

export interface Installation {
  /** Appliances with a non-empty zone list (an empty list means "not installed"). */
  appliances: InstalledAppliance[];
  /** zone id → display name. VERIFIED 2026-11-29: `<zoneName id="1">downstairs</zoneName>`. */
  zoneNames: Record<string, string>;
  /** Fields we don't interpret yet (e.g. firmware version). */
  extra: Record<string, string>;
}

export interface ZoneInfo {
  system?: 'on' | 'off';
  type?: string;
  mode?: string;
  /** Whole degrees Celsius. */
  setPoint?: number;
  /** Navigator reading, whole degrees Celsius (zone 1's when the module reports per zone). */
  roomTemp?: number;
  /**
   * zone id → temperature, from `<roomTemp id="N">` (VERIFIED 2026-11-29). On Tim's one-Navigator
   * system both zones read the same; whether they can differ is UNVERIFIED.
   */
  zoneTemps?: Record<string, number>;
  zoneList?: string[];
  fanSpeed?: number;
  /** Fields we don't interpret yet. */
  extra: Record<string, string>;
}

/** Writable fields of `postzoneinfo`. Every write goes through CommandGate. */
export interface Command {
  system?: 'on' | 'off';
  type?: ApplianceType;
  mode?: string;
  setPoint?: number;
  zoneList?: string[];
  fanSpeed?: number;
}

export const COMMAND_FIELDS = [
  'system',
  'type',
  'mode',
  'zoneList',
  'setPoint',
  'fanSpeed',
] as const;
export type CommandField = (typeof COMMAND_FIELDS)[number];

export class ProtocolError extends Error {
  override name = 'ProtocolError';
}
