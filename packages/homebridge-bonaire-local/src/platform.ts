/**
 * The Homebridge dynamic platform: builds the accessories in PLAN.md §7 and binds their
 * characteristics to BridgeController. Getters answer from cached state instantly; setters
 * return at once and let CommandGate do the work, waiting for the module if it's reconnecting. When
 * the Bonaire link has been down for five minutes, module-backed accessories report "No Response"
 * rather than stale values, and refuse changes (ADR-017).
 */
import fs from 'node:fs';
import path from 'node:path';
import { type ClientConfig, type Installation, createMyClimateClient } from '@bonaire/myclimate';
import type {
  API,
  CharacteristicValue,
  DynamicPlatformPlugin,
  Logging,
  PlatformAccessory,
  PlatformConfig,
  Service,
} from 'homebridge';
import {
  AppReports,
  REPORTS_SERVICE_UUID,
  REPORT_PIECE_MAX,
  REPORT_PIECE_UUID,
  duration,
} from './app-reports.js';
import { ConfigError, type PluginConfig, parseConfig } from './config.js';
import {
  type BridgeView,
  BridgeController,
  type Logger,
  type PersistedState,
} from './controller.js';
import { GitHubIssues } from './github-issues.js';
import { type AccessorySpec, planAccessories } from './model.js';
import { JsonStore } from './persist.js';
import { RecentLog } from './recent-log.js';
import { RelayApi } from './relay-api.js';
import { MANUFACTURER, PLUGIN_NAME, VERSION } from './settings.js';

type CharacteristicKey = Parameters<Service['getCharacteristic']>[0];
type ServiceKey = Parameters<PlatformAccessory['getService']>[0];

interface Binding {
  service: Service;
  characteristic: CharacteristicKey;
  read: (v: BridgeView) => CharacteristicValue | undefined;
  moduleBacked: boolean;
  last?: CharacteristicValue;
  errored?: boolean;
}

export function toClientConfig(cfg: PluginConfig): Partial<ClientConfig> {
  const c: Partial<ClientConfig> = {
    discoveryPort: cfg.module.discoveryPort,
    listenPort: cfg.module.listenPort,
    discoveryMode: cfg.module.discoveryMode,
    pollIntervalMs: cfg.session.pollIntervalSec * 1000,
    recycleAfterMs: cfg.session.recycleAfterSec * 1000,
    // A HomeKit command waits out a gap in the link (the module can ignore the bridge for
    // minutes) rather than failing after 30 s. Queued commands still merge (ADR-017).
    readyTimeoutMs: 300_000,
    clamps: {
      heat: [cfg.clamps.heatMin, cfg.clamps.heatMax],
      cool: [cfg.clamps.coolMin, cfg.clamps.coolMax],
      fan: [1, 8],
    },
  };
  if (cfg.module.host) c.moduleHost = cfg.module.host;
  if (cfg.module.localAddress) c.localAddress = cfg.module.localAddress;
  return c;
}

/** The custom service the app writes problem reports to (ADR-022). The Home app ignores it. */
function reportClasses(hap: API['hap']) {
  class ReportPiece extends hap.Characteristic {
    static readonly UUID = REPORT_PIECE_UUID;
    constructor() {
      // Formats and Perms are const enums, so use the documented values.
      super('Report Piece', ReportPiece.UUID, {
        format: 'data',
        perms: ['pw'],
        // HAP-NodeJS counts the base64 text here, which is a third longer than the piece.
        maxDataLen: REPORT_PIECE_MAX * 2,
      } as unknown as ConstructorParameters<typeof hap.Characteristic>[2]);
    }
  }
  class AppReportsService extends hap.Service {
    static readonly UUID = REPORTS_SERVICE_UUID;
    constructor(name?: string, subtype?: string) {
      super(name ?? 'App Reports', AppReportsService.UUID, subtype);
      this.addCharacteristic(ReportPiece);
    }
  }
  return { ReportPiece, AppReportsService };
}

export class BonairePlatform implements DynamicPlatformPlugin {
  readonly config: PluginConfig | undefined;
  readonly log: Logger;
  private readonly recent = new RecentLog();
  private reports: AppReports | undefined;
  controller: BridgeController | undefined;
  /** Changes HomeKit asked of the module since the start. A refused one shows as an error there. */
  readonly homekitWrites = { accepted: 0, refused: 0 };
  private relayApi: RelayApi | undefined;
  private readonly cached = new Map<string, PlatformAccessory>();
  private readonly bindings: Binding[] = [];
  private readonly debounces = new Map<string, NodeJS.Timeout>();
  /** Zone switch writes waiting to be applied together (a scene writes several at once). */
  private readonly pendingZones = new Map<string, boolean>();
  private readonly zoneBindings: Binding[] = [];
  private builtSerials = '';
  private metricsTimer: NodeJS.Timeout | undefined;
  private launchedAt: number | undefined;

  constructor(
    log: Logging,
    rawConfig: PlatformConfig,
    readonly api: API,
  ) {
    this.log = this.recent.wrap(log);
    try {
      this.config = parseConfig(rawConfig as unknown as Record<string, unknown>);
    } catch (err) {
      this.log.error(
        err instanceof ConfigError ? `Configuration problem: ${err.message}` : String(err),
      );
      return;
    }
    if (this.config.module.host.startsWith('127.')) {
      this.log.warn(
        `module.host is ${this.config.module.host}: expecting the simulator on this machine`,
      );
    }
    api.on('didFinishLaunching', () => {
      this.launch().catch((err: unknown) => this.log.error(`startup failed: ${String(err)}`));
    });
    api.on('shutdown', () => {
      void this.shutdown();
    });
  }

  configureAccessory(accessory: PlatformAccessory): void {
    this.cached.set(accessory.UUID, accessory);
  }

  /** Exposed for tests. */
  accessories(): PlatformAccessory[] {
    return [...this.cached.values()];
  }

  async launch(): Promise<void> {
    const cfg = this.config;
    if (!cfg) return;
    this.launchedAt = Date.now();
    const dir = path.join(this.api.user.storagePath(), 'bonaire-local');
    const store = new JsonStore<PersistedState>(path.join(dir, 'state.json'), {
      targetC: cfg.defaultTargetC,
      lastHeatMode: 'thermo',
      lastEvapSpeed: 4,
    });
    const client = createMyClimateClient(toClientConfig(cfg));
    // Why a session ended isn't in the bridge's log, but it's what a problem report needs next to
    // the app's side of the story: a planned reconnect, or the module dropping out.
    client.on('sessionEnded', ({ reason, durationMs }) =>
      this.recent.note(`session with the module ended after ${duration(durationMs)}: ${reason}`),
    );
    const controller = new BridgeController({ config: cfg, client, store, log: this.log });
    this.controller = controller;
    if (cfg.appReports.enabled)
      this.reports = this.createReports(cfg, path.join(dir, 'app-reports'));
    controller.on('changed', () => this.refresh());
    controller.on('installation', (inst) => this.build(inst));

    const known = controller.installation();
    if (known) this.build(known);
    else
      this.log.info(
        'waiting for the module to describe its appliances before creating accessories',
      );

    await controller.start();
    await this.startRelayApi(cfg, controller);
    if (cfg.metricsLog) this.startMetricsLog(dir, controller);
    this.reports?.start();
  }

  async shutdown(): Promise<void> {
    if (this.metricsTimer) clearInterval(this.metricsTimer);
    for (const t of this.debounces.values()) clearTimeout(t);
    await this.reports?.stop();
    await this.relayApi?.stop();
    await this.controller?.stop();
    (
      this.controller as unknown as { options?: { store?: JsonStore<PersistedState> } } | undefined
    )?.options?.store?.flush?.();
  }

  // ------------------------------------------------------------ accessories

  build(inst: Installation): void {
    const cfg = this.config;
    if (!cfg) return;
    if (inst.appliances.length === 0) {
      this.log.warn('the module reported no appliances; keeping existing accessories');
      return;
    }
    const plan = planAccessories(inst, cfg);
    const serials = plan.map((s) => s.serial).join('|');
    if (serials === this.builtSerials) return;
    this.builtSerials = serials;
    this.bindings.length = 0;
    this.zoneBindings.length = 0;

    const fresh: PlatformAccessory[] = [];
    const wanted = new Set<string>();
    for (const spec of plan) {
      const uuid = this.api.hap.uuid.generate(`${PLUGIN_NAME}:${spec.serial}`);
      wanted.add(uuid);
      let acc = this.cached.get(uuid);
      if (!acc) {
        acc = new this.api.platformAccessory(spec.name, uuid, this.category(spec));
        fresh.push(acc);
        this.cached.set(uuid, acc);
      }
      acc.context = { ...(acc.context as object), serial: spec.serial, kind: spec.kind };
      this.setup(acc, spec, inst);
    }
    if (fresh.length > 0) {
      this.api.registerPlatformAccessories(PLUGIN_NAME, 'BonaireLocal', fresh);
      this.log.info(
        `added ${fresh.length} accessories: ${fresh.map((a) => a.displayName).join(', ')}`,
      );
    }
    const stale = [...this.cached.values()].filter((a) => !wanted.has(a.UUID));
    if (stale.length > 0) {
      this.api.unregisterPlatformAccessories(PLUGIN_NAME, 'BonaireLocal', stale);
      for (const a of stale) this.cached.delete(a.UUID);
      this.log.info(`removed ${stale.length} accessories that no longer apply`);
    }
    this.refresh();
  }

  /** HAP accessory categories (Categories is a const enum, so use the documented values). */
  private category(spec: AccessorySpec): ConstructorParameters<API['platformAccessory']>[2] {
    const FAN = 3;
    const SWITCH = 8;
    const THERMOSTAT = 9;
    const SENSOR = 10;
    let value: number;
    switch (spec.kind) {
      case 'thermostat':
        value = THERMOSTAT;
        break;
      case 'evap':
        value = FAN;
        break;
      case 'room':
      case 'navigator':
      case 'health-link':
      case 'health-relay':
        value = SENSOR;
        break;
      default:
        value = SWITCH;
    }
    return value as ConstructorParameters<API['platformAccessory']>[2];
  }

  private service(
    acc: PlatformAccessory,
    type: ServiceKey & { UUID: string },
    name: string,
  ): Service {
    const existing = acc.getService(type);
    if (existing) return existing;
    const ServiceClass = type as unknown as new (displayName?: string) => Service;
    return acc.addService(new ServiceClass(name));
  }

  private setup(acc: PlatformAccessory, spec: AccessorySpec, inst: Installation): void {
    const { Service: S, Characteristic: C } = this.api.hap;
    acc
      .getService(S.AccessoryInformation)!
      .setCharacteristic(C.Manufacturer, MANUFACTURER)
      .setCharacteristic(C.Model, spec.kind)
      .setCharacteristic(C.SerialNumber, spec.serial)
      .setCharacteristic(C.FirmwareRevision, VERSION);
    const cfg = this.config!;
    const ctrl = (): BridgeController => this.controller!;

    switch (spec.kind) {
      case 'thermostat': {
        const svc = this.service(acc, S.Thermostat, spec.name);
        const hasCool = inst.appliances.some((a) => a.type === 'cool');
        const valid = [C.TargetHeatingCoolingState.OFF, C.TargetHeatingCoolingState.HEAT];
        if (hasCool) valid.push(C.TargetHeatingCoolingState.COOL);
        const minT = hasCool
          ? Math.min(cfg.clamps.heatMin, cfg.clamps.coolMin)
          : cfg.clamps.heatMin;
        const maxT = hasCool
          ? Math.max(cfg.clamps.heatMax, cfg.clamps.coolMax)
          : cfg.clamps.heatMax;
        svc.getCharacteristic(C.TargetHeatingCoolingState).setProps({ validValues: valid });
        svc
          .getCharacteristic(C.TargetTemperature)
          .setProps({ minValue: minT, maxValue: maxT, minStep: 1 });
        svc
          .getCharacteristic(C.CurrentTemperature)
          .setProps({ minValue: -20, maxValue: 60, minStep: 0.1 });
        this.bind(svc, C.CurrentTemperature, true, (v) => v.currentC);
        this.bind(
          svc,
          C.TargetTemperature,
          true,
          (v) => Math.min(maxT, Math.max(minT, v.targetC)),
          (value) => this.debounce('target', 1500, () => ctrl().setTarget(Number(value))),
        );
        this.bind(
          svc,
          C.TargetHeatingCoolingState,
          true,
          (v) =>
            v.thermostatMode === 'heat'
              ? C.TargetHeatingCoolingState.HEAT
              : v.thermostatMode === 'cool'
                ? C.TargetHeatingCoolingState.COOL
                : C.TargetHeatingCoolingState.OFF,
          (value) => {
            const mode =
              value === C.TargetHeatingCoolingState.HEAT
                ? 'heat'
                : value === C.TargetHeatingCoolingState.COOL
                  ? 'cool'
                  : 'off';
            ctrl().setThermostatMode(mode);
          },
        );
        this.bind(svc, C.CurrentHeatingCoolingState, true, (v) =>
          v.activeNow === 'heat'
            ? C.CurrentHeatingCoolingState.HEAT
            : v.activeNow === 'cool'
              ? C.CurrentHeatingCoolingState.COOL
              : C.CurrentHeatingCoolingState.OFF,
        );
        this.bind(
          svc,
          C.TemperatureDisplayUnits,
          false,
          () => C.TemperatureDisplayUnits.CELSIUS,
          () => undefined,
        );
        break;
      }
      case 'evap': {
        const svc = this.service(acc, S.Fanv2, spec.name);
        svc
          .getCharacteristic(C.RotationSpeed)
          .setProps({ minValue: 0, maxValue: 100, minStep: 12.5 });
        this.bind(
          svc,
          C.Active,
          true,
          (v) => (v.evapActive ? C.Active.ACTIVE : C.Active.INACTIVE),
          (value) => ctrl().setEvapActive(value === C.Active.ACTIVE),
        );
        this.bind(
          svc,
          C.RotationSpeed,
          true,
          (v) => v.evapSpeed * 12.5,
          (value) =>
            this.debounce('evap-speed', 800, () => ctrl().setEvapSpeedPercent(Number(value))),
        );
        break;
      }
      case 'zone': {
        const svc = this.service(acc, S.Switch, spec.name);
        const id = spec.key!;
        const binding = this.bind(
          svc,
          C.On,
          true,
          (v) => v.zones.find((z) => z.id === id)?.on ?? false,
          (value) => {
            // Gather a scene's zone writes and apply them as one change (ADR-016).
            this.pendingZones.set(id, Boolean(value));
            this.debounce('zones', 1500, () => {
              const changes = new Map(this.pendingZones);
              this.pendingZones.clear();
              if (!ctrl().setZones(changes)) for (const b of this.zoneBindings) this.revert(b);
            });
          },
        );
        this.zoneBindings.push(binding);
        break;
      }
      case 'heatmode': {
        const svc = this.service(acc, S.Switch, spec.name);
        if (spec.key === 'boost')
          this.bind(
            svc,
            C.On,
            true,
            (v) => v.boostOn,
            (value) => ctrl().setHeatBoost(Boolean(value)),
          );
        else
          this.bind(
            svc,
            C.On,
            true,
            (v) => v.ecoOn,
            (value) => ctrl().setHeatEco(Boolean(value)),
          );
        break;
      }
      case 'source': {
        const svc = this.service(acc, S.Switch, spec.name);
        const id = spec.key!;
        const binding = this.bind(
          svc,
          C.On,
          false,
          (v) => v.sourceId === id,
          (value) => {
            if (value) ctrl().setComfortSource(id);
            else if (ctrl().view().sourceId === id) this.revert(binding); // one source is always on
          },
        );
        break;
      }
      case 'room': {
        const id = spec.key!;
        const temp = this.service(acc, S.TemperatureSensor, spec.name);
        temp
          .getCharacteristic(C.CurrentTemperature)
          .setProps({ minValue: -20, maxValue: 60, minStep: 0.1 });
        this.bind(
          temp,
          C.CurrentTemperature,
          false,
          (v) => v.rooms.find((r) => r.id === id)?.temperatureC,
        );
        this.bind(
          temp,
          C.StatusActive,
          false,
          (v) => v.rooms.find((r) => r.id === id)?.fresh ?? false,
        );
        if (cfg.comfort.rooms.find((r) => r.id === id)?.humidity) {
          const hum = this.service(acc, S.HumiditySensor, `${spec.name} Humidity`);
          this.bind(
            hum,
            C.CurrentRelativeHumidity,
            false,
            (v) => v.rooms.find((r) => r.id === id)?.humidityPct,
          );
          this.bind(
            hum,
            C.StatusActive,
            false,
            (v) => v.rooms.find((r) => r.id === id)?.fresh ?? false,
          );
        }
        break;
      }
      case 'navigator': {
        const svc = this.service(acc, S.TemperatureSensor, spec.name);
        this.bind(svc, C.CurrentTemperature, true, (v) => v.navigatorC);
        this.bind(svc, C.StatusActive, false, (v) => v.linkHealthy);
        break;
      }
      case 'health-link': {
        const svc = this.service(acc, S.ContactSensor, spec.name);
        this.bind(svc, C.ContactSensorState, false, (v) =>
          v.linkDownLong
            ? C.ContactSensorState.CONTACT_NOT_DETECTED
            : C.ContactSensorState.CONTACT_DETECTED,
        );
        this.setupReports(acc);
        break;
      }
      case 'health-relay': {
        const svc = this.service(acc, S.ContactSensor, spec.name);
        this.bind(svc, C.ContactSensorState, false, (v) =>
          v.relayFresh
            ? C.ContactSensorState.CONTACT_DETECTED
            : C.ContactSensorState.CONTACT_NOT_DETECTED,
        );
        break;
      }
      case 'tick': {
        const svc = this.service(acc, S.Switch, spec.name);
        const binding = this.bind(
          svc,
          C.On,
          false,
          (v) => v.tickOn,
          () => this.revert(binding),
        );
        break;
      }
    }
  }

  // ---------------------------------------------------- the app's problem reports

  private createReports(cfg: PluginConfig, dir: string): AppReports {
    const { githubRepo, githubToken, githubTokenEnv } = cfg.appReports;
    if (githubRepo && !githubToken)
      this.log.warn(
        `problem reports stay on this computer: set appReports.githubToken or the ${githubTokenEnv} environment variable to post them to ${githubRepo}`,
      );
    return new AppReports({
      dir,
      recent: this.recent,
      log: this.log,
      version: VERSION,
      link: () => {
        const { healthy, unhealthySince } = this.controller!.view().health;
        if (healthy) return 'up';
        const since = unhealthySince ? new Date(unhealthySince).toTimeString().slice(0, 8) : '';
        return since ? `down since ${since}` : 'down';
      },
      github:
        githubRepo && githubToken
          ? new GitHubIssues({ repo: githubRepo, token: githubToken })
          : undefined,
    });
  }

  private setupReports(acc: PlatformAccessory): void {
    const { AppReportsService, ReportPiece } = reportClasses(this.api.hap);
    if (!this.reports) {
      const old = acc.getService(AppReportsService);
      if (old) acc.removeService(old);
      return;
    }
    const { HapStatusError, HAPStatus } = this.api.hap;
    this.service(acc, AppReportsService, 'App Reports')
      .getCharacteristic(ReportPiece)!
      .onSet((value) => {
        try {
          this.reports!.receive(String(value));
        } catch (err) {
          this.log.warn(`refused a problem report from the app: ${(err as Error).message}`);
          throw new HapStatusError(HAPStatus.INVALID_VALUE_IN_REQUEST);
        }
      });
  }

  private bind(
    service: Service,
    characteristic: CharacteristicKey,
    moduleBacked: boolean,
    read: (v: BridgeView) => CharacteristicValue | undefined,
    write?: (value: CharacteristicValue) => void,
  ): Binding {
    const { HapStatusError, HAPStatus } = this.api.hap;
    const binding: Binding = { service, characteristic, read, moduleBacked };
    this.bindings.push(binding);
    const char = service.getCharacteristic(characteristic)!;
    char.onGet(() => {
      const v = this.controller!.view();
      if (moduleBacked && v.linkDownLong)
        throw new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
      const value = read(v) ?? binding.last;
      if (value === undefined) throw new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
      return value;
    });
    if (write) {
      char.onSet((value) => {
        // While the module is only reconnecting, take the change: it's sent when the module is back.
        // Refuse it once HomeKit shows "No Response" anyway (ADR-017).
        if (moduleBacked && this.controller!.view().linkDownLong) {
          this.homekitWrites.refused++;
          this.log.info(
            `refused a change from HomeKit (${char.displayName}): no link to the module`,
          );
          throw new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
        }
        if (moduleBacked) this.homekitWrites.accepted++;
        binding.last = value;
        write(value);
      });
    }
    return binding;
  }

  private revert(binding: Binding): void {
    setTimeout(() => {
      const value = binding.read(this.controller!.view());
      if (value === undefined) return;
      binding.last = value;
      binding.service.updateCharacteristic(binding.characteristic, value);
    }, 100);
  }

  private debounce(key: string, ms: number, fn: () => void): void {
    const existing = this.debounces.get(key);
    if (existing) clearTimeout(existing);
    this.debounces.set(
      key,
      setTimeout(() => {
        this.debounces.delete(key);
        fn();
      }, ms),
    );
  }

  /** Push changed values (or "No Response") to HomeKit. */
  refresh(): void {
    if (!this.controller) return;
    const { HapStatusError, HAPStatus } = this.api.hap;
    const v = this.controller.view();
    for (const b of this.bindings) {
      if (b.moduleBacked && v.linkDownLong) {
        if (!b.errored) {
          b.service.updateCharacteristic(
            b.characteristic,
            new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE),
          );
          b.errored = true;
        }
        continue;
      }
      const value = b.read(v);
      if (value === undefined) continue;
      if (value !== b.last || b.errored) {
        b.service.updateCharacteristic(b.characteristic, value);
        b.last = value;
        b.errored = false;
      }
    }
  }

  // -------------------------------------------------------- relay & metrics

  private async startRelayApi(cfg: PluginConfig, controller: BridgeController): Promise<void> {
    if (!cfg.relay.enabled || cfg.comfort.rooms.length === 0) return;
    if (!cfg.relay.token) {
      this.log.error(
        `relay API disabled: set relay.token or the ${cfg.relay.tokenEnv} environment variable (16+ characters)`,
      );
      return;
    }
    // This computer only, unless the config names an address: a relay on another device (a home
    // hub, or a Mac when the bridge runs on a Pi) needs the LAN address, and the token then
    // crosses the network in plain HTTP (SECURITY.md).
    const host = cfg.relay.bindAddress ?? '127.0.0.1';
    if (host === '0.0.0.0')
      this.log.warn(
        'relay API is listening on all interfaces; set relay.bindAddress to 127.0.0.1 or one LAN address',
      );
    else if (host !== '127.0.0.1')
      this.log.warn(
        `relay API is on ${host}, a network address: the relay token crosses that network in plain HTTP (SECURITY.md). Use it only on a network you trust.`,
      );
    try {
      this.relayApi = new RelayApi({
        host,
        port: cfg.relay.port,
        token: cfg.relay.token,
        rooms: cfg.comfort.rooms.map((r) => r.id),
        onReading: (room, t, h) => controller.ingestReading(room, t, h),
        healthy: () => controller.view().linkHealthy,
        state: () => this.stateForApi(),
        log: this.log,
      });
      await this.relayApi.start();
    } catch (err) {
      this.log.error(`relay API failed to start: ${String(err)}`);
      this.relayApi = undefined;
    }
  }

  stateForApi(): Record<string, unknown> {
    const v = this.controller!.view();
    const now = Date.now();
    return {
      at: new Date(now).toISOString(),
      link: {
        healthy: v.linkHealthy,
        downLong: v.linkDownLong,
        session: v.health.sessionState,
        remote: v.health.remoteAddress,
        // Counters since the bridge started, for ops/bridge-status.mjs.
        since: this.launchedAt ? new Date(this.launchedAt).toISOString() : null,
        counters: this.controller!.metrics().session,
      },
      homekit: this.homekitWrites,
      appReports: this.reports?.summary() ?? null,
      module: v.zoneInfo,
      installation: v.installation,
      targetC: v.targetC,
      currentC: v.currentC,
      source: v.sourceId,
      zones: v.zones,
      // The rooms the temperature and comfort come from right now (they follow the zones that are on).
      comfortRooms: v.comfortRooms,
      rooms: v.rooms.map((r) => ({ ...r, ageSec: r.at ? Math.round((now - r.at) / 1000) : null })),
      relayFresh: v.relayFresh,
      comfort: v.comfort,
      overrideUntil: v.overrideUntil ? new Date(v.overrideUntil).toISOString() : null,
      boostUntil: v.boostUntil ? new Date(v.boostUntil).toISOString() : null,
    };
  }

  private startMetricsLog(dir: string, controller: BridgeController): void {
    const file = path.join(dir, 'metrics.jsonl');
    const write = (): void => {
      try {
        const v = controller.view();
        const line = {
          at: new Date().toISOString(),
          healthy: v.linkHealthy,
          fresh: v.health.fresh,
          session: v.health.sessionState,
          relayFresh: v.relayFresh,
          homekit: this.homekitWrites,
          comfort: v.comfort
            ? {
                setpointC: v.comfort.setpointC,
                deltaC: v.comfort.deltaC,
                trim: v.comfort.trim,
                capped: v.comfort.capped,
              }
            : null,
          metrics: controller.metrics(),
        };
        fs.mkdirSync(dir, { recursive: true });
        if (fs.existsSync(file) && fs.statSync(file).size > 5 * 1024 * 1024)
          fs.renameSync(file, `${file}.1`);
        fs.appendFileSync(file, `${JSON.stringify(line)}\n`);
      } catch (err) {
        this.log.debug(`metrics log: ${String(err)}`);
      }
    };
    this.metricsTimer = setInterval(write, 5 * 60_000);
    this.metricsTimer.unref?.();
  }
}
