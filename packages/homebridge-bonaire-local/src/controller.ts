/**
 * BridgeController: everything the plugin does, without HomeKit. It owns the MyClimate client,
 * the comfort engine, the HomePod readings and the persisted preferences, and turns HomeKit
 * intents into commands (which CommandGate then validates). The HAP layer only reads `view()`
 * and calls the intent methods.
 */
import { EventEmitter } from 'node:events';
import {
  type ComfortConfig,
  type ComfortMode,
  type ComfortOutput,
  type ComfortState,
  DEFAULT_COMFORT_CONFIG,
  initialComfortState,
  step,
} from '@bonaire/comfort-engine';
import {
  type ApplyResult,
  type Command,
  type Health,
  type Installation,
  type MyClimateClient,
  type ZoneInfo,
  mergeCommands,
} from '@bonaire/myclimate';
import type { PluginConfig, SourceConfig } from './config.js';

export type ClimateClient = Pick<
  MyClimateClient,
  'start' | 'close' | 'apply' | 'snapshot' | 'health' | 'metrics' | 'on'
>;

export type ThermostatMode = 'off' | 'heat' | 'cool';
type HeatMode = 'thermo' | 'econ';

export interface PersistedState {
  targetC: number;
  sourceId?: string | undefined;
  lastHeatMode: HeatMode;
  lastHeatZones?: string[] | undefined;
  lastEvapSpeed: number;
  boostUntil?: number | undefined;
  overrideUntil?: number | undefined;
  /** Last installation seen, so accessories can be built while the module is offline. */
  installation?: Installation | undefined;
}

export interface StateStore {
  get(): PersistedState;
  update(patch: Partial<PersistedState>): PersistedState;
}

export interface Reading {
  temperatureC: number;
  humidityPct?: number | undefined;
  at: number;
}

export interface RoomView {
  id: string;
  name: string;
  /** The module zone the room is linked to (config `zone`, resolved to an id). */
  zoneId?: string | undefined;
  temperatureC?: number | undefined;
  humidityPct?: number | undefined;
  at?: number | undefined;
  fresh: boolean;
}

/**
 * What HomeKit shows. The settings (mode, zones, Boost, Eco, evap) include changes still on their
 * way to the module, which can take minutes while it reconnects (ADR-017). What the system is doing
 * (`activeNow`), the readings and `zoneInfo` are only ever what the module last said.
 */
export interface BridgeView {
  installation?: Installation | undefined;
  zoneInfo?: ZoneInfo | undefined;
  health: Health;
  linkHealthy: boolean;
  /** Unhealthy for at least 2 minutes. */
  linkDownLong: boolean;
  hasHeat: boolean;
  hasCool: boolean;
  hasEvap: boolean;
  zones: Array<{ id: string; name: string; on: boolean }>;
  thermostatMode: ThermostatMode;
  /** Inferred: on, in heat or cool, and the room hasn't reached the setpoint. */
  activeNow: 'off' | 'heat' | 'cool';
  targetC: number;
  currentC?: number | undefined;
  navigatorC?: number | undefined;
  evapActive: boolean;
  evapSpeed: number;
  boostOn: boolean;
  ecoOn: boolean;
  boostUntil?: number | undefined;
  sourceId?: string | undefined;
  sources: SourceConfig[];
  /** The rooms the comfort reading comes from right now (for a zone-following source, the rooms in zones that are on). */
  comfortRooms: string[];
  rooms: RoomView[];
  relayFresh: boolean;
  overrideUntil?: number | undefined;
  comfort?: {
    setpointC?: number | undefined;
    deltaC: number;
    trim: number;
    capped: boolean;
    stale: boolean;
    roomC?: number | undefined;
    reasons: string[];
  };
  tickOn: boolean;
}

export interface Logger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
  debug(message: string): void;
}

export interface ControllerOptions {
  config: PluginConfig;
  client: ClimateClient;
  store: StateStore;
  log: Logger;
  now?: () => number;
  /** Start the 60 s comfort tick and the relay tick. Tests drive tick() by hand. */
  autoTimers?: boolean;
}

interface ControllerEvents {
  changed: [];
  installation: [Installation];
}

/**
 * How long the link may be down before HomeKit shows "No Response" and Bonaire Link opens. Tim's
 * unit has spells of ending a session every 20 minutes and ignoring the bridge for 1–3 minutes
 * (docs/PROTOCOL.md §4, 6 Dec 2026); a real outage still shows within 5 minutes (ADR-017).
 */
const LINK_DOWN_GRACE_MS = 300_000;
const OWN_COMMAND_WINDOW_MS = 20_000;
/** How long a zone list we sent counts as the starting point for the next zone change (ADR-016). */
const ZONE_REQUEST_TTL_MS = 30_000;
const TRACKED: Array<keyof Command> = [
  'system',
  'type',
  'mode',
  'setPoint',
  'zoneList',
  'fanSpeed',
];

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

function sameValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b))
    return [...a].sort().join(',') === [...b].sort().join(',');
  return a === b;
}

function thermostatModeOf(zi: ZoneInfo | undefined): ThermostatMode {
  return zi?.system === 'on' && (zi.type === 'heat' || zi.type === 'cool') ? zi.type : 'off';
}

/** A timer read from disk: a finite time no later than `cap`, or undefined if it is not a usable time. */
function boundedTimer(value: unknown, cap: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return Math.min(value, cap);
}

export class BridgeController extends EventEmitter<ControllerEvents> {
  readonly config: PluginConfig;
  private readonly client: ClimateClient;
  private readonly store: StateStore;
  private readonly log: Logger;
  private readonly now: () => number;
  private readonly comfortConfig: ComfortConfig;
  private readonly readings = new Map<string, Reading>();
  private comfortState: ComfortState = initialComfortState();
  private lastComfort: ComfortOutput | undefined;
  /** The comfort rooms the engine last ran with, to notice when following the zones changes them. */
  private comfortRoomsKey: string | undefined;
  /** Room zones that matched no zone on the module, already reported in the log. */
  private readonly unmatchedZones = new Set<string>();
  /** The zone list last sent, until the module reports it: the next zone change builds on it. */
  private requestedZones: { list: string[]; at: number } | undefined;
  private prevState: ZoneInfo | undefined;
  /** Commands sent, so the module reporting them isn't taken for a Navigator change. */
  private readonly recentCommands: Array<{ cmd: Command; at: number; pending: boolean }> = [];
  private setpointInFlight = false;
  /** What asked comfort control to decide while a setpoint was in flight: decide again after it. */
  private comfortDeferredBy: string | undefined;
  private tickTimer: NodeJS.Timeout | undefined;
  private relayTickTimer: NodeJS.Timeout | undefined;
  private tickOn = false;
  private overrideLogged = false;
  private lastLinkDownLong = false;
  private lastRelayFresh: boolean | undefined;
  private readonly startedAt: number;

  constructor(private readonly options: ControllerOptions) {
    super();
    this.config = options.config;
    this.client = options.client;
    this.store = options.store;
    this.log = options.log;
    this.now = options.now ?? Date.now;
    this.startedAt = this.now();
    const { clamps, comfort } = this.config;
    this.comfortConfig = {
      ...DEFAULT_COMFORT_CONFIG,
      enabled: comfort.enabled,
      capC: comfort.capC,
      trimEnabled: comfort.trim,
      hysteresisC: comfort.hysteresisC,
      staleAfterMin: this.config.relay.staleAfterMin,
      heatRange: [clamps.heatMin, clamps.heatMax],
      coolRange: [clamps.coolMin, clamps.coolMax],
    };
    const persisted = this.store.get();
    // state.json is plain JSON on disk. Bound the pause timers on load, as the write paths do, so
    // a hand-edited or corrupt value cannot pause comfort control for longer than a real override
    // or boost could last.
    const loadedAt = this.now();
    const bounds: Partial<PersistedState> = {};
    const overrideCap = loadedAt + this.config.overrideHours * 3_600_000;
    const boostCap = loadedAt + this.config.boostMinutes * 60_000;
    if (persisted.overrideUntil !== undefined)
      bounds.overrideUntil = boundedTimer(persisted.overrideUntil, overrideCap);
    if (persisted.boostUntil !== undefined)
      bounds.boostUntil = boundedTimer(persisted.boostUntil, boostCap);
    if (
      bounds.overrideUntil !== persisted.overrideUntil ||
      bounds.boostUntil !== persisted.boostUntil
    ) {
      this.store.update(bounds);
    }
    if (
      !persisted.sourceId ||
      !this.config.comfort.sources.some((s) => s.id === persisted.sourceId)
    ) {
      this.store.update({ sourceId: this.config.comfort.defaultSource });
    }

    this.client.on('installation', (inst) => {
      this.store.update({ installation: inst });
      this.checkRoomZones(inst);
      this.emit('installation', inst);
      this.emit('changed');
    });
    this.client.on('state', (info) => this.onModuleState(info));
    this.client.on('health', (h) => {
      this.log.info(h.healthy ? 'Bonaire link is up' : `Bonaire link is down (${h.sessionState})`);
      this.emit('changed');
      if (h.healthy) this.runComfort('link up');
    });
    this.client.on('log', (text) => this.log.debug(text));
    // With Homebridge's debug log on (ops/install-bridge.sh --debug on), show what goes over the
    // wire: the handshake, commands, pushes and anything unexpected. Routine polls are left out
    // so the log stays readable.
    this.client.on('traffic', (t) => {
      if (t.transport !== 'tcp') return;
      const routinePoll =
        /<(get|response)>getzoneinfo</.test(t.data) &&
        this.client.health().sessionState === 'ready';
      if (routinePoll) return;
      const text = t.data.replace(/\s*\n\s*/g, '');
      this.log.debug(`${t.direction === 'in' ? 'module →' : '→ module'} ${text}`);
    });
  }

  async start(): Promise<void> {
    await this.client.start();
    if (this.options.autoTimers !== false) {
      this.tickTimer = setInterval(() => this.tick(), 60_000);
      this.tickTimer.unref?.();
      if (this.config.relayTick) {
        this.relayTickTimer = setInterval(() => this.pulseTick(), 5 * 60_000);
        this.relayTickTimer.unref?.();
      }
    }
  }

  async stop(): Promise<void> {
    if (this.tickTimer) clearInterval(this.tickTimer);
    if (this.relayTickTimer) clearInterval(this.relayTickTimer);
    await this.client.close();
  }

  /** Last installation: live if connected, otherwise the persisted one. */
  installation(): Installation | undefined {
    return this.client.snapshot().installation ?? this.store.get().installation;
  }

  // ------------------------------------------------------------------ view

  view(): BridgeView {
    const now = this.now();
    const snap = this.client.snapshot();
    const health = this.client.health();
    const zi = snap.zoneInfo;
    const asked = this.asked();
    const inst = this.installation();
    const p = this.store.get();
    const types = new Set(inst?.appliances.map((a) => a.type) ?? []);
    const zoneIds = this.zoneIds(inst);
    const activeZones = this.activeZoneIds(asked);
    let activeNow: BridgeView['activeNow'] = 'off';
    if (zi?.roomTemp !== undefined && zi.setPoint !== undefined) {
      const running = thermostatModeOf(zi);
      if (running === 'heat' && zi.roomTemp < zi.setPoint) activeNow = 'heat';
      if (running === 'cool' && zi.roomTemp > zi.setPoint) activeNow = 'cool';
    }
    const evapActive = asked?.system === 'on' && asked.type === 'evap';
    const rooms = this.roomViews(now);
    const comfortRooms = this.sourceRoomsNow();
    const sourceRooms = rooms.filter(
      (r) => r.fresh && r.temperatureC !== undefined && comfortRooms.includes(r.id),
    );
    const comfortRoomC =
      sourceRooms.length > 0
        ? sourceRooms.reduce((a, r) => a + r.temperatureC!, 0) / sourceRooms.length
        : undefined;
    const linkDownLong =
      !health.healthy && now - (health.unhealthySince ?? this.startedAt) >= LINK_DOWN_GRACE_MS;

    return {
      installation: inst,
      zoneInfo: zi,
      health,
      linkHealthy: health.healthy,
      linkDownLong,
      hasHeat: types.has('heat'),
      hasCool: types.has('cool'),
      hasEvap: types.has('evap'),
      zones: zoneIds.map((id) => ({
        id,
        name: inst?.zoneNames[id] ?? `Zone ${id}`,
        on: activeZones.includes(id),
      })),
      thermostatMode: thermostatModeOf(asked),
      activeNow,
      targetC: p.targetC,
      currentC: comfortRoomC !== undefined ? Math.round(comfortRoomC * 10) / 10 : zi?.roomTemp,
      navigatorC: zi?.roomTemp,
      evapActive,
      evapSpeed:
        evapActive && asked?.fanSpeed !== undefined
          ? clamp(Math.round(asked.fanSpeed), 1, 8)
          : p.lastEvapSpeed,
      boostOn: asked?.system === 'on' && asked.type === 'heat' && asked.mode === 'boost',
      ecoOn: asked?.system === 'on' && asked.type === 'heat' && asked.mode === 'econ',
      boostUntil: p.boostUntil,
      sourceId: p.sourceId,
      sources: this.config.comfort.sources,
      comfortRooms,
      rooms,
      relayFresh: this.relayFresh(now, rooms),
      overrideUntil: p.overrideUntil && p.overrideUntil > now ? p.overrideUntil : undefined,
      ...(this.lastComfort
        ? {
            comfort: {
              setpointC: this.lastComfort.setpointC,
              deltaC: Math.round(this.lastComfort.deltaC * 10) / 10,
              trim: this.lastComfort.trim,
              capped: this.lastComfort.capped,
              stale: this.lastComfort.stale,
              roomC: this.lastComfort.roomC,
              reasons: this.lastComfort.reasons,
            },
          }
        : {}),
      tickOn: this.tickOn,
    };
  }

  // --------------------------------------------------------------- intents

  setTarget(value: number): void {
    const zi = this.asked();
    const { clamps } = this.config;
    const [lo, hi] =
      zi?.type === 'cool' ? [clamps.coolMin, clamps.coolMax] : [clamps.heatMin, clamps.heatMax];
    const targetC = clamp(Math.round(value), lo, hi);
    this.store.update({ targetC, overrideUntil: undefined });
    this.overrideLogged = false;
    this.log.info(`target set to ${targetC} °C`);
    this.emit('changed');
    this.runComfort('target changed');
  }

  setThermostatMode(mode: ThermostatMode): void {
    const v = this.view();
    const zi = this.asked();
    if (mode === 'off') {
      if (zi?.system === 'on' && (zi.type === 'heat' || zi.type === 'cool'))
        this.send({ system: 'off' }, 'heating off');
      return;
    }
    if ((mode === 'heat' && !v.hasHeat) || (mode === 'cool' && !v.hasCool)) {
      this.log.warn(`${mode} isn't installed`);
      this.emit('changed');
      return;
    }
    const p = this.store.get();
    this.store.update({ overrideUntil: undefined });
    const { clamps } = this.config;
    const [lo, hi] =
      mode === 'cool' ? [clamps.coolMin, clamps.coolMax] : [clamps.heatMin, clamps.heatMax];
    const cmd: Command = {
      system: 'on',
      type: mode,
      mode: mode === 'heat' ? p.lastHeatMode : 'thermo',
      setPoint: clamp(Math.round(p.targetC), lo, hi),
    };
    const installedZones = v.installation?.appliances.find((a) => a.type === mode)?.zones ?? [];
    const zones = (p.lastHeatZones ?? []).filter((z) => installedZones.includes(z));
    if (zones.length > 0) cmd.zoneList = zones;
    this.send(cmd, `${mode} on`);
  }

  /** Returns false (and changes nothing) when it would switch off the last zone. */
  setZone(id: string, on: boolean): boolean {
    return this.setZones(new Map([[id, on]]));
  }

  /**
   * Applies several zone switches at once, as one command: a scene that turns one floor on and
   * the other off arrives as two writes (ADR-016). Changes build on the zone list last sent until
   * the module reports it, so a second change soon after the first doesn't undo it.
   */
  setZones(changes: ReadonlyMap<string, boolean>): boolean {
    const v = this.view();
    const now = this.now();
    const confirmed = v.zones.filter((z) => z.on).map((z) => z.id);
    const requested = this.requestedZones;
    const base = requested && now - requested.at < ZONE_REQUEST_TTL_MS ? requested.list : confirmed;
    const next = new Set(base);
    for (const [id, on] of changes) {
      if (!v.zones.some((z) => z.id === id)) continue;
      if (on) next.add(id);
      else next.delete(id);
    }
    const ordered = v.zones.map((z) => z.id).filter((z) => next.has(z));
    if (ordered.length === 0) {
      const off = [...changes].filter(([, on]) => !on).map(([id]) => id);
      this.log.warn(`can't turn off ${off.join(' and ')}: at least one zone must stay on`);
      return false;
    }
    if (sameValue(ordered, base)) return true;
    const zi = this.asked();
    if (zi && (zi.type === 'heat' || zi.type === 'cool')) {
      const request = { list: ordered, at: now };
      this.requestedZones = request;
      this.send({ zoneList: ordered }, `zones → ${ordered.join(',')}`, (ok) => {
        if (!ok && this.requestedZones === request) this.requestedZones = undefined;
      });
    } else {
      this.store.update({ lastHeatZones: ordered });
      this.emit('changed');
    }
    return true;
  }

  setHeatBoost(on: boolean): void {
    const v = this.view();
    if (!v.hasHeat) return;
    const zi = this.asked();
    const heating = zi?.system === 'on' && zi.type === 'heat';
    if (on) {
      this.store.update({
        boostUntil: this.now() + this.config.boostMinutes * 60_000,
        overrideUntil: undefined,
      });
      this.send(
        heating ? { mode: 'boost' } : { system: 'on', type: 'heat', mode: 'boost' },
        'boost on',
      );
    } else {
      this.store.update({ boostUntil: undefined });
      if (heating && zi?.mode === 'boost')
        this.send({ mode: this.store.get().lastHeatMode }, 'boost off');
    }
  }

  setHeatEco(on: boolean): void {
    const v = this.view();
    if (!v.hasHeat) return;
    const mode: HeatMode = on ? 'econ' : 'thermo';
    this.store.update({ lastHeatMode: mode });
    const zi = this.asked();
    if (
      zi?.system === 'on' &&
      zi.type === 'heat' &&
      zi.mode !== mode &&
      !(mode === 'thermo' && zi.mode === 'boost')
    ) {
      this.send({ mode }, on ? 'eco on' : 'eco off');
    } else {
      this.emit('changed');
    }
  }

  setComfortSource(id: string): boolean {
    if (!this.config.comfort.sources.some((s) => s.id === id)) return false;
    if (this.store.get().sourceId === id) return true;
    this.store.update({ sourceId: id });
    this.comfortState = initialComfortState();
    this.comfortRoomsKey = undefined;
    this.log.info(`comfort source → ${id}`);
    this.emit('changed');
    this.runComfort('source changed');
    return true;
  }

  setEvapActive(on: boolean): void {
    const v = this.view();
    if (!v.hasEvap) return;
    const zi = this.asked();
    const running = zi?.system === 'on' && zi.type === 'evap';
    if (on && !running) {
      const speed = this.store.get().lastEvapSpeed;
      this.send(
        { system: 'on', type: 'evap', mode: this.evapMode(speed), fanSpeed: speed },
        'evap on',
      );
    } else if (!on && running) {
      this.send({ system: 'off' }, 'evap off');
    }
  }

  setEvapSpeedPercent(percent: number): void {
    if (percent <= 0) {
      this.setEvapActive(false);
      return;
    }
    const speed = clamp(Math.round(percent / 12.5), 1, 8);
    this.store.update({ lastEvapSpeed: speed });
    const zi = this.asked();
    if (zi?.system === 'on' && zi.type === 'evap')
      this.send({ fanSpeed: speed, mode: this.evapMode(speed) }, `evap speed ${speed}`);
    else this.emit('changed');
  }

  /** A HomePod reading from the relay. Returns false for unknown rooms. */
  ingestReading(
    room: string,
    temperatureC: number,
    humidityPct?: number,
    at: number = this.now(),
  ): boolean {
    if (!this.config.comfort.rooms.some((r) => r.id === room)) return false;
    this.readings.set(room, { temperatureC, humidityPct, at });
    this.emit('changed');
    if (this.sourceRoomsNow().includes(room)) this.runComfort(`reading from ${room}`);
    return true;
  }

  /** Called every 60 s: comfort, boost expiry, override expiry, health edges. */
  tick(): void {
    const now = this.now();
    const p = this.store.get();
    if (p.boostUntil !== undefined && now >= p.boostUntil) {
      this.store.update({ boostUntil: undefined });
      const zi = this.client.snapshot().zoneInfo;
      if (zi?.system === 'on' && zi.type === 'heat' && zi.mode === 'boost')
        this.send({ mode: p.lastHeatMode }, 'boost finished');
    }
    if (p.overrideUntil !== undefined && now >= p.overrideUntil) {
      this.store.update({ overrideUntil: undefined });
      this.overrideLogged = false;
      this.log.info('Navigator override finished: comfort control resumes');
    }
    const v = this.view();
    if (v.linkDownLong !== this.lastLinkDownLong || v.relayFresh !== this.lastRelayFresh) {
      this.lastLinkDownLong = v.linkDownLong;
      this.lastRelayFresh = v.relayFresh;
      this.emit('changed');
    }
    this.runComfort('tick');
  }

  pulseTick(): void {
    this.tickOn = true;
    this.emit('changed');
    const t = setTimeout(() => {
      this.tickOn = false;
      this.emit('changed');
    }, 10_000);
    t.unref?.();
  }

  metrics(): ReturnType<ClimateClient['metrics']> {
    return this.client.metrics();
  }

  // -------------------------------------------------------------- internals

  private zoneIds(inst: Installation | undefined): string[] {
    const ids: string[] = [];
    for (const a of inst?.appliances ?? []) {
      if (a.type !== 'heat' && a.type !== 'cool') continue;
      for (const z of a.zones) if (!ids.includes(z)) ids.push(z);
    }
    return ids;
  }

  private currentSource(): SourceConfig | undefined {
    const id = this.store.get().sourceId;
    return this.config.comfort.sources.find((s) => s.id === id);
  }

  /**
   * The module's last state with the commands still on their way to it: what HomeKit shows as set,
   * and what the next change builds on. Without this, switching off a system that was switched on
   * moments earlier did nothing, because the module hadn't reported it on yet.
   */
  private asked(): ZoneInfo | undefined {
    const zi = this.client.snapshot().zoneInfo;
    let waiting: Command | undefined;
    for (const c of this.recentCommands) if (c.pending) waiting = mergeCommands(waiting, c.cmd);
    return waiting ? { ...(zi ?? { extra: {} }), ...waiting } : zi;
  }

  /** Zones that are on, or, while heating and cooling are off, the zones they'll use. */
  private activeZoneIds(zi = this.client.snapshot().zoneInfo): string[] {
    return zi && (zi.type === 'heat' || zi.type === 'cool')
      ? (zi.zoneList ?? [])
      : (this.store.get().lastHeatZones ?? zi?.zoneList ?? []);
  }

  /** The module zone id a room is linked to: config `zone` as an id, or a zone name (any case). */
  private roomZoneId(zone: string | undefined, inst: Installation | undefined): string | undefined {
    if (zone === undefined) return undefined;
    const ids = this.zoneIds(inst);
    if (ids.includes(zone)) return zone;
    const wanted = zone.trim().toLowerCase();
    return ids.find((id) => (inst?.zoneNames[id] ?? '').trim().toLowerCase() === wanted);
  }

  /** Say once if a room's zone matches no zone on the module: its readings would never be used. */
  private checkRoomZones(inst: Installation): void {
    const zones = this.zoneIds(inst)
      .map((id) => `${id} (${inst.zoneNames[id] ?? 'no name'})`)
      .join(', ');
    for (const room of this.config.comfort.rooms) {
      if (room.zone === undefined || this.roomZoneId(room.zone, inst) !== undefined) continue;
      const key = `${room.id}=${room.zone}`;
      if (this.unmatchedZones.has(key)) continue;
      this.unmatchedZones.add(key);
      this.log.warn(
        `HomePod room ${room.id}: the module has no zone "${room.zone}" (its zones: ${zones || 'none'}), so this reading isn't used. Fix it with ops/install-bridge.sh --zones`,
      );
    }
  }

  /** The current source's rooms; for a zone-following source, only those in zones that are on. */
  private sourceRoomsNow(): string[] {
    const source = this.currentSource();
    if (!source) return [];
    if (!source.followZones) return source.rooms;
    const inst = this.installation();
    const active = this.activeZoneIds();
    return this.config.comfort.rooms
      .filter((r) => source.rooms.includes(r.id))
      .filter((r) => {
        const zone = this.roomZoneId(r.zone, inst);
        return zone !== undefined && active.includes(zone);
      })
      .map((r) => r.id);
  }

  private roomViews(now: number): RoomView[] {
    const staleMs = this.config.relay.staleAfterMin * 60_000;
    return this.config.comfort.rooms.map((room) => {
      const r = this.readings.get(room.id);
      return {
        id: room.id,
        name: room.name,
        zoneId: this.roomZoneId(room.zone, this.installation()),
        temperatureC: r?.temperatureC,
        humidityPct: r?.humidityPct,
        at: r?.at,
        fresh: r !== undefined && now - r.at <= staleMs,
      };
    });
  }

  private relayFresh(now: number, rooms: RoomView[]): boolean {
    if (rooms.length === 0) return true;
    if (rooms.every((r) => r.fresh)) return true;
    // Give the relay time to deliver its first readings after a restart.
    return (
      rooms.every((r) => r.at === undefined) &&
      now - this.startedAt < this.config.relay.staleAfterMin * 60_000
    );
  }

  private evapMode(speed: number): string {
    return this.config.evapBoostAtMax && speed >= 8 ? 'boost' : 'manual';
  }

  private send(cmd: Command, why: string, done?: (ok: boolean) => void): void {
    const now = this.now();
    // A command can wait minutes for the link (ADR-017): it counts as ours while it waits and
    // for OWN_COMMAND_WINDOW_MS after it's done.
    for (let i = this.recentCommands.length - 1; i >= 0; i--) {
      const c = this.recentCommands[i]!;
      if (!c.pending && now - c.at > OWN_COMMAND_WINDOW_MS) this.recentCommands.splice(i, 1);
    }
    const entry = { cmd, at: now, pending: true };
    this.recentCommands.push(entry);
    if (cmd.setPoint !== undefined) this.setpointInFlight = true;
    if (!this.client.health().healthy) this.log.info(`${why}: waiting for the module to be back`);
    this.emit('changed');
    void this.client
      .apply(cmd)
      .then((result: ApplyResult) => {
        if (!result.ok) this.log.warn(`${why}: not applied (${result.reason}: ${result.detail})`);
        else if (!result.noop) this.log.info(`${why}: done`);
        for (const note of result.notes) this.log.debug(`${why}: ${note}`);
        done?.(result.ok);
      })
      .catch((err: unknown) => {
        this.log.error(`${why}: ${String(err)}`);
        done?.(false);
      })
      .finally(() => {
        entry.pending = false;
        entry.at = this.now();
        if (cmd.setPoint !== undefined) this.setpointInFlight = false;
        this.emit('changed');
        const deferredBy = this.comfortDeferredBy;
        if (cmd.setPoint !== undefined && deferredBy !== undefined) {
          this.comfortDeferredBy = undefined;
          this.runComfort(`${deferredBy}, after the setpoint before it`);
        }
      });
  }

  /** Did one of our own recent commands cause this field change? */
  private isOurs(field: keyof Command, value: unknown): boolean {
    const now = this.now();
    return this.recentCommands.some(
      (c) =>
        (c.pending || now - c.at <= OWN_COMMAND_WINDOW_MS) &&
        c.cmd[field] !== undefined &&
        sameValue(c.cmd[field], value),
    );
  }

  private onModuleState(info: ZoneInfo): void {
    const prev = this.prevState;
    this.prevState = info;
    if (this.requestedZones && sameValue(info.zoneList, this.requestedZones.list))
      this.requestedZones = undefined;
    const p = this.store.get();
    const remember: Partial<PersistedState> = {};
    if (info.type === 'heat' && info.zoneList?.length && !sameValue(info.zoneList, p.lastHeatZones))
      remember.lastHeatZones = info.zoneList;
    if (
      info.type === 'heat' &&
      (info.mode === 'thermo' || info.mode === 'econ') &&
      info.mode !== p.lastHeatMode
    )
      remember.lastHeatMode = info.mode;
    if (
      info.type === 'evap' &&
      info.fanSpeed !== undefined &&
      info.fanSpeed >= 1 &&
      info.fanSpeed !== p.lastEvapSpeed
    ) {
      remember.lastEvapSpeed = clamp(Math.round(info.fanSpeed), 1, 8);
    }
    if (Object.keys(remember).length > 0) this.store.update(remember);

    let relevant = !prev;
    if (prev) {
      const changed = TRACKED.filter((f) => !sameValue(prev[f], info[f]));
      if (changed.length > 0 || prev.roomTemp !== info.roomTemp) relevant = true;
      const typeOurs = changed.includes('type') && this.isOurs('type', info.type);
      const external = changed.filter(
        (f) => !(f === 'zoneList' && typeOurs) && !this.isOurs(f, info[f]),
      );
      if (external.length > 0) this.onExternalChange(prev, info, external);
    }
    this.emit('changed');
    if (relevant) this.runComfort('module state');
  }

  private onExternalChange(prev: ZoneInfo, info: ZoneInfo, fields: Array<keyof Command>): void {
    this.log.info(`changed outside HomeKit (Navigator or another app): ${fields.join(', ')}`);
    const controlled = info.type === 'heat' || info.type === 'cool';
    const turnedOn = fields.includes('system') && info.system === 'on' && prev.system !== 'on';
    const setpointMoved = fields.includes('setPoint') && info.setPoint !== undefined;
    if (!controlled || (!turnedOn && !setpointMoved)) return;
    const patch: Partial<PersistedState> = {};
    if (info.setPoint !== undefined) patch.targetC = info.setPoint;
    if (this.config.overrideHours > 0) {
      patch.overrideUntil = this.now() + this.config.overrideHours * 3_600_000;
      this.overrideLogged = false;
    }
    this.store.update(patch);
  }

  private runComfort(trigger: string): void {
    const snap = this.client.snapshot();
    const zi = snap.zoneInfo;
    const mode: ComfortMode =
      !zi || zi.system !== 'on'
        ? 'off'
        : zi.type === 'heat' || zi.type === 'cool' || zi.type === 'evap'
          ? zi.type
          : 'off';
    const now = this.now();
    const sourceRooms = this.sourceRoomsNow();
    const roomsKey = [...sourceRooms].sort().join(',');
    if (this.comfortRoomsKey !== undefined && roomsKey !== this.comfortRoomsKey) {
      // Following the zones changed the rooms: start the engine afresh, as a new source does.
      this.comfortState = initialComfortState();
      const names = sourceRooms.map(
        (id) => this.config.comfort.rooms.find((r) => r.id === id)?.name ?? id,
      );
      this.log.info(
        names.length > 0
          ? `zones changed: room temperature now from the ${names.join(' and ')} HomePod${names.length > 1 ? 's' : ''}`
          : 'zones changed: no HomePod in the zones that are on, so the Navigator reading is used',
      );
    }
    this.comfortRoomsKey = roomsKey;
    const readings = [...this.readings.entries()].map(([room, r]) => ({
      room,
      temperatureC: r.temperatureC,
      at: r.at,
    }));
    const out = step(
      this.comfortState,
      {
        mode,
        targetC: this.store.get().targetC,
        navigatorC: zi?.roomTemp,
        readings,
        sourceRooms,
      },
      now,
      this.comfortConfig,
    );
    this.comfortState = out.state;
    this.lastComfort = out;
    if (out.changed) this.log.debug(`comfort (${trigger}): ${out.reasons.join('; ')}`);
    if (mode !== 'heat' && mode !== 'cool') return;
    const p = this.store.get();
    if (p.overrideUntil !== undefined && now < p.overrideUntil) {
      if (!this.overrideLogged) {
        this.log.info(
          `comfort control paused until ${new Date(p.overrideUntil).toLocaleTimeString()} (Navigator override)`,
        );
        this.overrideLogged = true;
      }
      return;
    }
    if (!this.client.health().healthy) return;
    if (this.setpointInFlight) {
      // One setpoint at a time, but a reading that arrives meanwhile isn't dropped until the next
      // tick: decide again as soon as the command in flight is done (CommandGate still spaces them).
      this.comfortDeferredBy = trigger;
      return;
    }
    if (out.setpointC !== undefined && out.setpointC !== zi?.setPoint) {
      this.send({ setPoint: out.setpointC }, `comfort setpoint ${out.setpointC} °C (${trigger})`);
    }
  }
}
