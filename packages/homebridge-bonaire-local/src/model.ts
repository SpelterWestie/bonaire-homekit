/**
 * Which HomeKit accessories exist, from the installation response and the config (PLAN.md §7).
 * Every accessory has a stable serial number; the family app identifies accessories by serial,
 * never by name (people rename things in the Home app).
 */
import type { Installation } from '@bonaire/myclimate';
import type { PluginConfig } from './config.js';

export type AccessoryKind =
  | 'thermostat'
  | 'evap'
  | 'zone'
  | 'heatmode'
  | 'source'
  | 'room'
  | 'navigator'
  | 'health-link'
  | 'health-relay'
  | 'tick';

export interface AccessorySpec {
  serial: string;
  kind: AccessoryKind;
  name: string;
  /** Zone id, room id, source id, or heat mode. */
  key?: string;
}

/**
 * HomeKit names must start and end with a letter or number; letters, numbers, spaces,
 * apostrophes and common punctuation are allowed in between.
 */
export function homeKitName(name: string, fallback = 'Bonaire'): string {
  const cleaned = name
    .replace(/[^\p{L}\p{N}\p{Zs}’'&!._:;/,-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[^\p{L}\p{N}]+/u, '')
    .replace(/[^\p{L}\p{N}]+$/u, '');
  return cleaned.length > 0 ? cleaned.slice(0, 64).replace(/[^\p{L}\p{N}]+$/u, '') : fallback;
}

/** "downstairs" → "Downstairs". Names the installer typed in lowercase read oddly in Apple Home. */
export function capitalise(name: string): string {
  return name.replace(
    /(^|\s)(\p{Ll})/gu,
    (_m, space: string, letter: string) => space + letter.toUpperCase(),
  );
}

export function planAccessories(
  inst: Installation | undefined,
  config: PluginConfig,
): AccessorySpec[] {
  const specs: AccessorySpec[] = [];
  const types = new Set(inst?.appliances.map((a) => a.type) ?? []);
  const hasHeat = types.has('heat');
  const hasCool = types.has('cool');
  const hasEvap = types.has('evap');

  if (hasHeat || hasCool) {
    specs.push({
      serial: 'BB-THERMO-1',
      kind: 'thermostat',
      name: homeKitName(config.thermostatName ?? (hasHeat ? 'Heating' : 'Cooling')),
    });
  }
  if (hasEvap) specs.push({ serial: 'BB-EVAP-1', kind: 'evap', name: 'Evaporative Cooler' });

  const zoneIds: string[] = [];
  for (const a of inst?.appliances ?? []) {
    if (a.type !== 'heat' && a.type !== 'cool') continue;
    for (const z of a.zones) if (!zoneIds.includes(z)) zoneIds.push(z);
  }
  if (zoneIds.length > 1) {
    for (const id of zoneIds) {
      const label = capitalise(inst?.zoneNames[id] ?? `Zone ${id}`);
      specs.push({
        serial: `BB-ZONE-${id}`,
        kind: 'zone',
        key: id,
        name: homeKitName(/zone/i.test(label) ? label : `${label} Zone`),
      });
    }
  }

  if (hasHeat) {
    specs.push({ serial: 'BB-HEATMODE-boost', kind: 'heatmode', key: 'boost', name: 'Heat Boost' });
    specs.push({ serial: 'BB-HEATMODE-econ', kind: 'heatmode', key: 'econ', name: 'Heat Eco' });
  }

  if ((hasHeat || hasCool) && config.comfort.enabled && config.comfort.sources.length > 1) {
    for (const s of config.comfort.sources) {
      specs.push({
        serial: `BB-SRC-${s.id}`,
        kind: 'source',
        key: s.id,
        name: homeKitName(`Comfort ${s.name}`),
      });
    }
  }

  for (const room of config.comfort.rooms) {
    specs.push({
      serial: `BB-SENSOR-${room.id}`,
      kind: 'room',
      key: room.id,
      name: homeKitName(`${room.name} HomePod`),
    });
  }
  if (types.size > 0) specs.push({ serial: 'BB-SENSOR-nav', kind: 'navigator', name: 'Navigator' });

  specs.push({ serial: 'BB-HEALTH-link', kind: 'health-link', name: 'Bonaire Link' });
  if (config.relay.enabled && config.comfort.rooms.length > 0) {
    specs.push({ serial: 'BB-HEALTH-relay', kind: 'health-relay', name: 'Sensor Relay' });
  }
  if (config.relayTick) specs.push({ serial: 'BB-TICK-1', kind: 'tick', name: 'Relay Tick' });
  return specs;
}
