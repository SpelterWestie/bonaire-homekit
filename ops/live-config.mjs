#!/usr/bin/env node
// Write or update the Homebridge config for the real bridge (ops/install-bridge.sh calls this).
//
//   node ops/live-config.mjs --module-host 192.168.1.142 --rooms kitchen    first time
//   node ops/live-config.mjs --comfort on                                    change one setting
//   node ops/live-config.mjs --show                                          print a summary
//
// The bridge's HomeKit identity (username, setup code, port) is created once and then kept, so
// re-running this never breaks the pairing. The relay token is never written here: the bridge reads
// RELAY_TOKEN from its environment, which ops/run-bridge.sh loads from .env.
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const HELP = `live-config: the Homebridge config for the real bridge

  --storage <dir>       Homebridge storage folder (default ~/.homebridge)
  --module-host <ip>    the MyClimate module's reserved IP address (needed the first time)
  --rooms <list>        HomePod rooms, e.g. "kitchen" or "kitchen,bed1=Main bedroom"
                        (needed the first time; the ids go in the Shortcut's URLs)
  --comfort on|off      comfort control from the HomePod readings (off the first time)
  --humidity on|off     HomePod humidity sensors (off unless your Shortcut sends humidity)
  --reconnect-every <seconds|never>
                        planned reconnects to the module (default 200 s; "never" reconnects
                        only when a connection fails)
  --show                print the current settings and change nothing`;

const ROOM_ID = /^[a-z0-9][a-z0-9_-]{0,31}$/;
// The HAP specification rejects these setup codes.
const BAD_PINS = new Set([
  ...Array.from({ length: 10 }, (_, d) => String(d).repeat(8)),
  '12345678',
  '87654321',
]);

class UsageError extends Error {}

export function parseRooms(list) {
  const rooms = list
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => {
      const [rawId, ...rest] = item.split('=');
      const id = rawId.trim();
      if (!ROOM_ID.test(id)) {
        throw new UsageError(`--rooms: "${id}" must be lowercase letters, digits, - or _`);
      }
      const name = rest.join('=').trim();
      return { id, name: name || capitalise(id), named: name !== '' };
    });
  if (rooms.length === 0) throw new UsageError('--rooms needs at least one room');
  if (new Set(rooms.map((r) => r.id)).size !== rooms.length) {
    throw new UsageError('--rooms: each room id must be different');
  }
  return rooms;
}

function capitalise(s) {
  return s.replace(/(^|[\s_-])(\p{Ll})/gu, (_m, sep, ch) => sep + ch.toUpperCase());
}

/** "never" or 0 → 0 (no planned reconnects); otherwise whole seconds from 30 to 3600. */
export function reconnectSeconds(value) {
  if (value === undefined) return undefined;
  if (value === 'never' || value === '0') return 0;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 30 || n > 3600) {
    throw new UsageError('--reconnect-every must be "never" or whole seconds from 30 to 3600');
  }
  return n;
}

function onOff(value, flag) {
  if (value === undefined) return undefined;
  if (value === 'on') return true;
  if (value === 'off') return false;
  throw new UsageError(`${flag} must be on or off`);
}

export function newBridgeIdentity(random = crypto.randomBytes) {
  const bytes = random(6);
  bytes[0] = (bytes[0] & 0xfc) | 0x02; // locally administered, unicast
  const username = [...bytes].map((b) => b.toString(16).padStart(2, '0').toUpperCase()).join(':');
  let digits;
  do {
    digits = String(crypto.randomInt(0, 100_000_000)).padStart(8, '0');
  } while (BAD_PINS.has(digits));
  const pin = `${digits.slice(0, 3)}-${digits.slice(3, 5)}-${digits.slice(5)}`;
  return { username, pin };
}

/**
 * Merge the requested settings into an existing Homebridge config (or a new one). Pure, for tests.
 * Returns the new config; throws UsageError for anything that needs the human.
 */
export function buildConfig(existing, options, identity = newBridgeIdentity) {
  const config = existing ? structuredClone(existing) : {};
  const creating = !existing;
  if (!config.bridge) {
    const { username, pin } = identity();
    config.bridge = { name: 'Bonaire Bridge', username, port: 51826, pin, advertiser: 'ciao' };
  }
  if (!Array.isArray(config.platforms)) config.platforms = [];
  let platform = config.platforms.find((p) => p && p.platform === 'BonaireLocal');
  if (!platform) {
    platform = { platform: 'BonaireLocal', name: 'Bonaire' };
    config.platforms.push(platform);
  }

  platform.module = platform.module ?? {};
  if (options.moduleHost !== undefined) {
    if (!net.isIPv4(options.moduleHost)) {
      throw new UsageError(`--module-host must be an IPv4 address (got "${options.moduleHost}")`);
    }
    platform.module.host = options.moduleHost;
  }
  if (!platform.module.host) {
    throw new UsageError(
      'first install: pass --module-host <the module IP> and --rooms <rooms>, e.g. --module-host 192.168.1.142 --rooms kitchen',
    );
  }
  platform.module.discoveryMode = platform.module.discoveryMode ?? 'unicast';

  platform.comfort = platform.comfort ?? {};
  const oldRooms = Array.isArray(platform.comfort.rooms) ? platform.comfort.rooms : [];
  if (options.rooms !== undefined) {
    const humidity = options.humidity;
    platform.comfort.rooms = parseRooms(options.rooms).map((room) => {
      const old = oldRooms.find((r) => r && r.id === room.id);
      const name = room.named ? room.name : (old?.name ?? room.name);
      return { id: room.id, name, humidity: humidity ?? old?.humidity ?? false };
    });
    // Sources the user wrote by hand may now refer to rooms that are gone; let the plugin rebuild them.
    if (Array.isArray(platform.comfort.sources)) {
      const ids = new Set(platform.comfort.rooms.map((r) => r.id));
      const stillValid = platform.comfort.sources.every(
        (s) => Array.isArray(s?.rooms) && s.rooms.every((id) => ids.has(id)),
      );
      if (!stillValid) {
        delete platform.comfort.sources;
        delete platform.comfort.defaultSource;
      }
    }
  } else if (options.humidity !== undefined) {
    platform.comfort.rooms = oldRooms.map((r) => ({ ...r, humidity: options.humidity }));
  }
  if (!Array.isArray(platform.comfort.rooms) || platform.comfort.rooms.length === 0) {
    throw new UsageError('pass --rooms with at least one HomePod room, e.g. --rooms kitchen');
  }
  if (options.comfort !== undefined) platform.comfort.enabled = options.comfort;
  else if (creating || platform.comfort.enabled === undefined) platform.comfort.enabled = false;

  platform.relay = platform.relay ?? {};
  platform.relay.enabled = true;
  platform.relay.port = platform.relay.port ?? 8587;
  // The Shortcut runs on this Mac and posts to 127.0.0.1; nothing else needs the relay API.
  platform.relay.bindAddress = platform.relay.bindAddress ?? '127.0.0.1';
  platform.relay.tokenEnv = platform.relay.tokenEnv ?? 'RELAY_TOKEN';
  if (typeof platform.relay.token === 'string' && platform.relay.token.startsWith('replace-')) {
    delete platform.relay.token; // a placeholder would shadow RELAY_TOKEN and lock the Shortcut out
  }
  if (options.reconnectEverySec !== undefined) {
    platform.session = { ...(platform.session ?? {}), recycleAfterSec: options.reconnectEverySec };
  }
  platform.metricsLog = platform.metricsLog ?? true;
  return config;
}

export function summary(config, file) {
  const platform = config.platforms?.find((p) => p?.platform === 'BonaireLocal') ?? {};
  const rooms = (platform.comfort?.rooms ?? [])
    .map(
      (r) =>
        `${r.id} (${r.name}${r.humidity ? ', temperature and humidity' : ', temperature only'})`,
    )
    .join(', ');
  const relay = platform.relay ?? {};
  const token = relay.token
    ? 'written in config.json'
    : `${relay.tokenEnv ?? 'RELAY_TOKEN'} from .env`;
  const host = platform.module?.host ?? 'not set';
  const recycle = platform.session?.recycleAfterSec ?? 200;
  const lines = [
    `Config: ${file}`,
    `  Module:    ${host}${host.startsWith('127.') ? ' (the simulator on this Mac)' : ''}, ${platform.module?.discoveryMode ?? 'auto'} discovery`,
    `  Rooms:     ${rooms || 'none'}`,
    `  Comfort:   ${platform.comfort?.enabled ? 'on' : 'off'}`,
    `  Reconnect: ${recycle === 0 ? 'only when a connection fails' : `every ${recycle} s (planned)`}`,
    `  Relay:     http://${relay.bindAddress ?? '0.0.0.0'}:${relay.port ?? 8587} (token: ${token})`,
    `  HomeKit:   "${config.bridge?.name}", setup code ${config.bridge?.pin}, port ${config.bridge?.port}`,
  ];
  return lines.join('\n');
}

function main() {
  let values;
  try {
    ({ values } = parseArgs({
      args: process.argv.slice(2).filter((a) => a !== '--'),
      options: {
        storage: { type: 'string', default: path.join(os.homedir(), '.homebridge') },
        'module-host': { type: 'string' },
        rooms: { type: 'string' },
        comfort: { type: 'string' },
        humidity: { type: 'string' },
        'reconnect-every': { type: 'string' },
        show: { type: 'boolean', default: false },
        help: { type: 'boolean', default: false },
      },
    }));
  } catch (err) {
    console.error(`live-config: ${err.message}\n\n${HELP}`);
    process.exit(2);
  }
  if (values.help) {
    console.log(HELP);
    return;
  }
  const file = path.join(values.storage, 'config.json');
  let existing;
  if (fs.existsSync(file)) {
    try {
      existing = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
      console.error(
        `live-config: ${file} isn't valid JSON (${err.message}). Fix it or move it away.`,
      );
      process.exit(2);
    }
  }
  if (values.show) {
    if (!existing) {
      console.error(`live-config: no config at ${file} yet`);
      process.exit(1);
    }
    console.log(summary(existing, file));
    return;
  }
  let config;
  try {
    config = buildConfig(existing, {
      moduleHost: values['module-host'],
      rooms: values.rooms,
      comfort: onOff(values.comfort, '--comfort'),
      humidity: onOff(values.humidity, '--humidity'),
      reconnectEverySec: reconnectSeconds(values['reconnect-every']),
    });
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    console.error(`live-config: ${err.message}`);
    process.exit(2);
  }
  fs.mkdirSync(values.storage, { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
  console.log(summary(config, file));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main();
}
