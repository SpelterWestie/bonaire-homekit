/**
 * Plugin configuration: defaults, validation and helpful errors. Mirrors config.schema.json.
 */
import net from 'node:net';
import { type DiscoveryMode, validateClamps } from '@bonaire/myclimate';

export interface RoomConfig {
  /** Short id used in relay URLs, e.g. "lounge" → POST /api/v1/sensors/lounge */
  id: string;
  name: string;
  humidity: boolean;
  /** The zone this HomePod is in: the module's zone id ("2") or zone name ("upstairs"). */
  zone?: string;
}

export interface SourceConfig {
  id: string;
  name: string;
  rooms: string[];
  /**
   * Use only the rooms whose zone is on, so the comfort reading follows the zones being heated
   * or cooled (ADR-015). `rooms` lists the candidates.
   */
  followZones?: boolean;
}

export interface PluginConfig {
  name: string;
  module: {
    /** The module's reserved IP (127.0.0.1 for the simulator). Required. */
    host: string;
    localAddress?: string;
    discoveryPort: number;
    listenPort: number;
    discoveryMode: DiscoveryMode;
  };
  session: { pollIntervalSec: number; recycleAfterSec: number };
  clamps: { heatMin: number; heatMax: number; coolMin: number; coolMax: number };
  thermostatName?: string;
  defaultTargetC: number;
  boostMinutes: number;
  /** After someone changes the setpoint or power at the Navigator, pause comfort control this long. 0 = never pause. */
  overrideHours: number;
  /** UNVERIFIED: send mode "boost" at evap speed 8 (a community implementation does). */
  evapBoostAtMax: boolean;
  comfort: {
    enabled: boolean;
    capC: number;
    trim: boolean;
    /** Setpoint hysteresis beyond the half-degree, °C (0 = plain rounding; only with the trim on). */
    hysteresisC: number;
    rooms: RoomConfig[];
    sources: SourceConfig[];
    defaultSource?: string;
  };
  relay: {
    enabled: boolean;
    port: number;
    bindAddress?: string;
    token?: string;
    tokenEnv: string;
    staleAfterMin: number;
  };
  relayTick: boolean;
  metricsLog: boolean;
  /** Problem reports from the HomeClimate app (ADR-022). */
  appReports: {
    enabled: boolean;
    /** Also open an issue in this private GitHub repository, as owner/name. */
    githubRepo?: string;
    githubToken?: string;
    githubTokenEnv: string;
  };
}

export class ConfigError extends Error {
  override name = 'ConfigError';
}

const ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

type Raw = Record<string, unknown>;
const obj = (v: unknown): Raw =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Raw) : {};

function num(
  raw: Raw,
  key: string,
  fallback: number,
  min: number,
  max: number,
  path: string,
): number {
  const v = raw[key];
  if (v === undefined || v === null || v === '') return fallback;
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new ConfigError(
      `${path}.${key} must be a number from ${min} to ${max} (got ${JSON.stringify(v)})`,
    );
  }
  return n;
}

function bool(raw: Raw, key: string, fallback: boolean): boolean {
  const v = raw[key];
  return typeof v === 'boolean' ? v : fallback;
}

function str(raw: Raw, key: string): string | undefined {
  const v = raw[key];
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  return t === '' ? undefined : t;
}

function ipv4(raw: Raw, key: string, path: string): string | undefined {
  const v = str(raw, key);
  if (v !== undefined && !net.isIPv4(v))
    throw new ConfigError(`${path}.${key} must be an IPv4 address (got "${v}")`);
  return v;
}

export function parseConfig(input: Raw, env: NodeJS.ProcessEnv = process.env): PluginConfig {
  const m = obj(input.module);
  const discoveryMode = (str(m, 'discoveryMode') ?? 'auto') as DiscoveryMode;
  if (!['auto', 'unicast', 'broadcast'].includes(discoveryMode)) {
    throw new ConfigError('module.discoveryMode must be auto, unicast or broadcast');
  }
  const host = ipv4(m, 'host', 'module');
  if (discoveryMode === 'unicast' && !host)
    throw new ConfigError('module.discoveryMode "unicast" needs module.host');
  // Without the module's address the TCP listener would accept a connection from any LAN device
  // and let it replace the real session (SECURITY.md). 127.0.0.1 is the simulator.
  if (!host)
    throw new ConfigError(
      "module.host is required: the module's reserved IP address (127.0.0.1 for the simulator)",
    );
  const localAddress = ipv4(m, 'localAddress', 'module');

  const s = obj(input.session);
  const c = obj(input.clamps);
  const clamps = {
    heatMin: num(c, 'heatMin', 10, 10, 30, 'clamps'),
    heatMax: num(c, 'heatMax', 28, 10, 30, 'clamps'),
    coolMin: num(c, 'coolMin', 18, 16, 32, 'clamps'),
    coolMax: num(c, 'coolMax', 30, 16, 32, 'clamps'),
  };
  try {
    validateClamps({
      heat: [clamps.heatMin, clamps.heatMax],
      cool: [clamps.coolMin, clamps.coolMax],
      fan: [1, 8],
    });
  } catch (err) {
    throw new ConfigError(`clamps: ${(err as Error).message}`);
  }

  const comfortRaw = obj(input.comfort);
  const roomsRaw = Array.isArray(comfortRaw.rooms) ? comfortRaw.rooms : [];
  const rooms: RoomConfig[] = roomsRaw.map((r, i) => {
    const room = obj(r);
    const id = str(room, 'id');
    if (!id || !ID_RE.test(id)) {
      throw new ConfigError(
        `comfort.rooms[${i}].id must be lowercase letters, digits, - or _ (e.g. "lounge")`,
      );
    }
    const zone = str(room, 'zone');
    if (zone !== undefined && zone.length > 32) {
      throw new ConfigError(
        `comfort.rooms[${i}].zone must be a zone id or name (32 characters at most)`,
      );
    }
    return {
      id,
      name: str(room, 'name') ?? id,
      humidity: bool(room, 'humidity', true),
      ...(zone ? { zone } : {}),
    };
  });
  const roomIds = new Set(rooms.map((r) => r.id));
  if (roomIds.size !== rooms.length) throw new ConfigError('comfort.rooms ids must be unique');
  const linkedRooms = rooms.filter((r) => r.zone !== undefined).map((r) => r.id);

  const sourcesRaw = Array.isArray(comfortRaw.sources) ? comfortRaw.sources : [];
  let sources: SourceConfig[] = sourcesRaw.map((src, i) => {
    const sr = obj(src);
    const id = str(sr, 'id');
    if (!id || !ID_RE.test(id))
      throw new ConfigError(`comfort.sources[${i}].id must be lowercase letters, digits, - or _`);
    const followZones = bool(sr, 'followZones', false);
    let list = Array.isArray(sr.rooms)
      ? sr.rooms.filter((x): x is string => typeof x === 'string')
      : [];
    if (followZones && list.length === 0) list = linkedRooms;
    if (list.length === 0) {
      throw new ConfigError(
        followZones
          ? `comfort.sources[${i}] follows zones, but no room has a zone`
          : `comfort.sources[${i}] needs at least one room`,
      );
    }
    for (const room of list) {
      if (!roomIds.has(room))
        throw new ConfigError(`comfort.sources[${i}] refers to unknown room "${room}"`);
    }
    return {
      id,
      name: str(sr, 'name') ?? id,
      rooms: list,
      ...(followZones ? { followZones } : {}),
    };
  });
  if (sources.length === 0 && linkedRooms.length > 0) {
    // Rooms linked to zones: the comfort reading follows whichever zones are on (ADR-015).
    sources = [{ id: 'zones', name: 'Zones', rooms: linkedRooms, followZones: true }];
  } else if (sources.length === 0 && rooms.length > 0) {
    sources = rooms.map((r) => ({ id: r.id, name: r.name, rooms: [r.id] }));
    if (rooms.length > 1)
      sources.push({ id: 'average', name: 'Average', rooms: rooms.map((r) => r.id) });
  }
  if (new Set(sources.map((x) => x.id)).size !== sources.length)
    throw new ConfigError('comfort.sources ids must be unique');
  const defaultSource = str(comfortRaw, 'defaultSource') ?? sources[0]?.id;
  if (defaultSource && !sources.some((x) => x.id === defaultSource)) {
    throw new ConfigError(`comfort.defaultSource "${defaultSource}" is not one of the sources`);
  }

  const relayRaw = obj(input.relay);
  const tokenEnv = str(relayRaw, 'tokenEnv') ?? 'RELAY_TOKEN';
  const token = str(relayRaw, 'token') ?? (env[tokenEnv]?.trim() || undefined);
  // No default here: the relay API listens on 127.0.0.1 unless told otherwise (SECURITY.md).
  const bindAddress = ipv4(relayRaw, 'bindAddress', 'relay');

  const reportsRaw = obj(input.appReports);
  const githubRepo = str(reportsRaw, 'githubRepo');
  if (githubRepo !== undefined && !/^[\w.-]{1,39}\/[\w.-]{1,100}$/.test(githubRepo)) {
    throw new ConfigError(
      `appReports.githubRepo must be owner/name, e.g. "octocat/climate-reports" (got "${githubRepo}")`,
    );
  }
  const githubTokenEnv = str(reportsRaw, 'githubTokenEnv') ?? 'GITHUB_REPORTS_TOKEN';
  const githubToken = str(reportsRaw, 'githubToken') ?? (env[githubTokenEnv]?.trim() || undefined);

  const config: PluginConfig = {
    name: str(input, 'name') ?? 'Bonaire',
    module: {
      discoveryPort: num(m, 'discoveryPort', 10001, 1, 65535, 'module'),
      listenPort: num(m, 'listenPort', 10003, 1, 65535, 'module'),
      discoveryMode,
      host,
      ...(localAddress ? { localAddress } : {}),
    },
    session: {
      pollIntervalSec: num(s, 'pollIntervalSec', 30, 5, 600, 'session'),
      // Tim's unit ends a session after about 20 minutes and is slow to take a new one after that,
      // but quick after a polite reconnect, so reconnect at 18 (ADR-014).
      recycleAfterSec: num(s, 'recycleAfterSec', 1080, 0, 3600, 'session'),
    },
    clamps,
    defaultTargetC: num(input, 'defaultTargetC', 21, clamps.heatMin, clamps.heatMax, 'config'),
    boostMinutes: num(input, 'boostMinutes', 60, 5, 240, 'config'),
    overrideHours: num(input, 'overrideHours', 2, 0, 24, 'config'),
    evapBoostAtMax: bool(input, 'evapBoostAtMax', false),
    comfort: {
      enabled: bool(comfortRaw, 'enabled', true),
      capC: num(comfortRaw, 'capC', 3, 0, 5, 'comfort'),
      trim: bool(comfortRaw, 'trim', true),
      hysteresisC: num(comfortRaw, 'hysteresisC', 0.25, 0, 1, 'comfort'),
      rooms,
      sources,
      ...(defaultSource ? { defaultSource } : {}),
    },
    relay: {
      enabled: bool(relayRaw, 'enabled', true),
      port: num(relayRaw, 'port', 8587, 1, 65535, 'relay'),
      tokenEnv,
      staleAfterMin: num(relayRaw, 'staleAfterMin', 20, 5, 120, 'relay'),
      ...(bindAddress ? { bindAddress } : {}),
      ...(token ? { token } : {}),
    },
    relayTick: bool(input, 'relayTick', false),
    metricsLog: bool(input, 'metricsLog', true),
    appReports: {
      enabled: bool(reportsRaw, 'enabled', true),
      githubTokenEnv,
      ...(githubRepo ? { githubRepo } : {}),
      ...(githubToken ? { githubToken } : {}),
    },
  };
  const thermostatName = str(input, 'thermostatName');
  if (thermostatName) config.thermostatName = thermostatName;
  return config;
}
