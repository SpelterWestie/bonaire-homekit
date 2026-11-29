/**
 * myclimate — probe CLI for the Bonaire MyClimate v1 Wi-Fi module.
 * Read-only by default; `set` only sends with --live. Every message is logged to captures/logs/.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { type ClientConfig, type MyClimateClient, createMyClimateClient } from './client.js';
import { requests } from './codec.js';
import { formatInstallation, formatModuleInfo, formatZoneInfo } from './format.js';
import { DEFAULT_CLAMPS, sanitizeCommand } from './gate.js';
import { TranscriptLogger } from './log.js';
import { type ApplianceType, type Command, isApplianceType } from './types.js';

const HELP = `myclimate — probe the Bonaire MyClimate v1 Wi-Fi module on your LAN

Usage: myclimate <command> [options]

Commands
  discover   Find the module and report how it answered (unicast or broadcast)
  info       Installed appliances and zones (installation)
  status     Current state (getzoneinfo)
  watch      Stay connected and log everything (default 30 minutes; Ctrl-C to stop)
  set        Change settings. Prints the XML only, unless you add --live

Connection options
  --host <ip>              The module's IP (recommended: enables unicast discovery)
  --local-address <ip>     This computer's LAN address the module should connect back to
  --unicast-only           Only send discovery to --host
  --broadcast-only         Only broadcast discovery
  --broadcast-address <ip> Extra broadcast target (repeatable)
  --listen-port <n>        TCP port the module connects back to (default 10003)
  --discovery-port <n>     UDP discovery port (default 10001)
  --timeout <seconds>      Give up after this long (default 30)
  --handshake-timeout <s>  Wait this long for the module's first replies (default 15; it can be slow)
  --request-timeout <s>    Wait this long for later replies (default 5)

Output options
  --json                   Machine-readable output
  --verbose                Print protocol notes as they happen
  --log-dir <dir>          Transcript folder (default ./captures/logs)
  --no-log                 Don't write a transcript

watch options
  --minutes <n>            How long to watch (default 30)
  --poll-interval <s>      Seconds between getzoneinfo polls (default 30; 0 = never)
  --recycle-after <s>      Close and rediscover after this many seconds (default 0 = never,
                           so the module's own session lifetime shows up in the log)

set options (dry run unless --live)
  --setpoint <°C>          Whole degrees; clamped to 10–28 (heat) / 18–30 (cool)
  --mode <mode>            heat: econ|thermo|boost|fan · cool: thermo|fan · evap: manual|boost|fan
  --zones <a,b>            Zones to have on, e.g. 1,2
  --system on|off
  --fan <1-8>
  --type heat|cool|evap
  --live                   Actually send it (have someone watching the Navigator)

Examples
  myclimate discover --host 192.168.1.40
  myclimate status --host 192.168.1.40
  myclimate watch --host 192.168.1.40 --minutes 30
  myclimate set --host 192.168.1.40 --setpoint 21            # dry run
  myclimate set --host 192.168.1.40 --setpoint 21 --live     # sends
`;

const OPTIONS = {
  host: { type: 'string' },
  'local-address': { type: 'string' },
  'unicast-only': { type: 'boolean' },
  'broadcast-only': { type: 'boolean' },
  'broadcast-address': { type: 'string', multiple: true },
  'listen-port': { type: 'string' },
  'discovery-port': { type: 'string' },
  timeout: { type: 'string' },
  'handshake-timeout': { type: 'string' },
  'request-timeout': { type: 'string' },
  json: { type: 'boolean' },
  verbose: { type: 'boolean' },
  'log-dir': { type: 'string' },
  'no-log': { type: 'boolean' },
  minutes: { type: 'string' },
  'poll-interval': { type: 'string' },
  'recycle-after': { type: 'string' },
  setpoint: { type: 'string' },
  mode: { type: 'string' },
  zones: { type: 'string' },
  system: { type: 'string' },
  fan: { type: 'string' },
  type: { type: 'string' },
  live: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
} as const;

type Values = ReturnType<
  typeof parseArgs<{ options: typeof OPTIONS; allowPositionals: false }>
>['values'];

export interface CliIO {
  out: (text: string) => void;
  err: (text: string) => void;
  createClient: (config: Partial<ClientConfig>) => MyClimateClient;
  /** Resolves when the user interrupts (Ctrl-C). */
  interrupted: Promise<void>;
}

class UsageError extends Error {}

/** The module connected but the handshake didn't finish. */
class NoAnswerError extends Error {}

function num(values: Values, key: keyof Values, fallback: number): number {
  const raw = values[key];
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0)
    throw new UsageError(`--${String(key)} must be a non-negative number`);
  return n;
}

function connectionConfig(values: Values, live: boolean): Partial<ClientConfig> {
  if (values['unicast-only'] && values['broadcast-only']) {
    throw new UsageError('use either --unicast-only or --broadcast-only, not both');
  }
  if (values['unicast-only'] && !values.host) throw new UsageError('--unicast-only needs --host');
  const config: Partial<ClientConfig> = {
    discoveryMode: values['unicast-only']
      ? 'unicast'
      : values['broadcast-only']
        ? 'broadcast'
        : 'auto',
    listenPort: num(values, 'listen-port', 10003),
    discoveryPort: num(values, 'discovery-port', 10001),
    discoveryTimeoutMs: Math.max(5, num(values, 'timeout', 30)) * 1000,
    discoveryResponseWaitMs: Math.max(1, num(values, 'handshake-timeout', 15)) * 1000,
    handshakeTimeoutMs: Math.max(1, num(values, 'handshake-timeout', 15)) * 1000,
    requestTimeoutMs: Math.max(1, num(values, 'request-timeout', 5)) * 1000,
    pollIntervalMs: 0,
    recycleAfterMs: 0,
    readOnly: !live,
  };
  if (values.host) config.moduleHost = values.host;
  if (values['local-address']) config.localAddress = values['local-address'];
  if (values['broadcast-address']?.length) config.broadcastAddresses = values['broadcast-address'];
  return config;
}

function buildCommand(values: Values): Command {
  const cmd: Command = {};
  if (values.system !== undefined) {
    if (values.system !== 'on' && values.system !== 'off')
      throw new UsageError('--system must be on or off');
    cmd.system = values.system;
  }
  if (values.type !== undefined) {
    if (!isApplianceType(values.type)) throw new UsageError('--type must be heat, cool or evap');
    cmd.type = values.type;
  }
  if (values.mode !== undefined) cmd.mode = values.mode;
  if (values.setpoint !== undefined) {
    const n = Number(values.setpoint);
    if (!Number.isFinite(n)) throw new UsageError('--setpoint must be a number');
    cmd.setPoint = n;
  }
  if (values.fan !== undefined) {
    const n = Number(values.fan);
    if (!Number.isFinite(n)) throw new UsageError('--fan must be a number');
    cmd.fanSpeed = n;
  }
  if (values.zones !== undefined) {
    cmd.zoneList = values.zones
      .split(',')
      .map((z) => z.trim())
      .filter(Boolean);
  }
  if (Object.keys(cmd).length === 0) {
    throw new UsageError(
      'set needs at least one of --setpoint, --mode, --zones, --system, --fan, --type',
    );
  }
  return cmd;
}

/** Worst case from connection to ready: discovery response, installation, getzoneinfo. */
function handshakeBudgetMs(client: MyClimateClient): number {
  return client.config.discoveryResponseWaitMs + 2 * client.config.handshakeTimeoutMs + 5_000;
}

/** Resolves once the module has connected back to us (or already has). */
function connection(client: MyClimateClient): Promise<void> {
  const state = client.snapshot().sessionState;
  if (state === 'handshake' || state === 'ready') return Promise.resolve();
  return new Promise((resolve) => client.once('connected', () => resolve()));
}

/** Discovery gets `connectTimeoutMs`; once connected, the handshake gets its own budget. */
async function waitUntilReady(client: MyClimateClient, connectTimeoutMs: number): Promise<void> {
  await timeout(connection(client), connectTimeoutMs, 'the module to connect');
  const budget = handshakeBudgetMs(client);
  try {
    await client.waitForReady(budget);
  } catch {
    throw new NoAnswerError(
      `the module connected but didn't finish the handshake within ${Math.round(budget / 1000)} s`,
    );
  }
}

function timeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`timed out after ${ms / 1000} s waiting for ${what}`)),
      ms,
    );
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

const HANDSHAKE_HELP = `The module connected but didn't answer. Check:
  • the Bonaire app is closed on every phone and tablet (another client may still hold the module)
  • the transcript: did <response>discovery</response> arrive, and how long after connecting?
  • a longer wait: --handshake-timeout 30`;

const DISCOVERY_HELP = `Couldn't reach the module. Check:
  • this computer and the module are on the same network/subnet (and the module is on 2.4 GHz)
  • the Bonaire app is closed on every phone (the module takes one client at a time)
  • the module's IP is right (router DHCP list; give it a reservation)
  • macOS: System Settings → Network → Firewall allows incoming connections for node,
    and Privacy & Security → Local Network allows your terminal app
  • try --unicast-only, then --broadcast-only, to see which discovery works`;

export async function main(argv: string[], io: CliIO): Promise<number> {
  const [command, ...rest] = argv;
  if (!command || command === 'help' || command === '--help' || command === '-h') {
    io.out(HELP);
    return 0;
  }
  if (!['discover', 'info', 'status', 'watch', 'set'].includes(command)) {
    io.err(`unknown command "${command}"\n\n${HELP}`);
    return 2;
  }

  let values: Values;
  try {
    ({ values } = parseArgs({
      args: rest,
      options: OPTIONS,
      allowPositionals: false,
      strict: true,
    }));
  } catch (err) {
    io.err(`${(err as Error).message}\nRun "myclimate --help" for usage.`);
    return 2;
  }
  if (values.help) {
    io.out(HELP);
    return 0;
  }

  try {
    if (command === 'set' && !values.live) return dryRun(values, io);
    return await runLive(command, values, io);
  } catch (err) {
    if (err instanceof UsageError) {
      io.err(`${err.message}\nRun "myclimate --help" for usage.`);
      return 2;
    }
    io.err(`error: ${(err as Error).message}`);
    return 1;
  }
}

function dryRun(values: Values, io: CliIO): number {
  const cmd = buildCommand(values);
  const assumedType: ApplianceType = cmd.type ?? 'heat';
  const { command, notes } = sanitizeCommand(
    cmd,
    { current: { type: assumedType, extra: {} } },
    DEFAULT_CLAMPS,
  );
  const xml = requests.postZoneInfo(command);
  if (values.json) {
    io.out(JSON.stringify({ dryRun: true, command, notes, xml }, null, 2));
  } else {
    io.out('Dry run: nothing was sent. Add --live to send this:');
    io.out(`  ${xml}`);
    if (!cmd.type)
      io.out(
        `  (clamps assumed the active appliance is ${assumedType}; the live command checks the real one)`,
      );
    for (const note of notes) io.out(`  note: ${note}`);
  }
  return 0;
}

async function runLive(command: string, values: Values, io: CliIO): Promise<number> {
  const live = command === 'set';
  const config = connectionConfig(values, live);
  const timeoutMs = Math.max(5, num(values, 'timeout', 30)) * 1000;
  if (command === 'watch') {
    config.pollIntervalMs = num(values, 'poll-interval', 30) * 1000;
    config.recycleAfterMs = num(values, 'recycle-after', 0) * 1000;
  }
  const cmd = live ? buildCommand(values) : undefined;

  const logger = values['no-log']
    ? undefined
    : new TranscriptLogger(
        values['log-dir'] ?? path.join(process.cwd(), 'captures', 'logs'),
        command,
      );
  const client = io.createClient(config);
  const verbose = Boolean(values.verbose) || command === 'watch';
  client.on('traffic', (t) => logger?.traffic(t));
  client.on('log', (text) => {
    logger?.note(text);
    if (verbose && !values.json) io.err(`  · ${text}`);
  });
  client.on('sessionState', (next, prev) => logger?.note(`state ${prev} → ${next}`));
  logger?.note(`myclimate ${command} ${JSON.stringify(config)}`);

  let code = 0;
  try {
    await client.start();
    if (!values.json) {
      io.err(
        `Looking for the module${values.host ? ` at ${values.host}` : ''} (announcing ${client.localAddress}, listening on TCP ${client.listenPort})…`,
      );
    }
    switch (command) {
      case 'discover':
        code = await doDiscover(client, values, io, timeoutMs);
        break;
      case 'info':
      case 'status':
        code = await doRead(command, client, values, io, timeoutMs);
        break;
      case 'watch':
        code = await doWatch(client, values, io);
        break;
      case 'set':
        code = await doSet(client, cmd!, values, io, timeoutMs);
        break;
    }
  } catch (err) {
    io.err(`error: ${(err as Error).message}`);
    if (err instanceof NoAnswerError) io.err(HANDSHAKE_HELP);
    else if (/timed out|not ready/.test((err as Error).message)) io.err(DISCOVERY_HELP);
    code = 3;
  } finally {
    await client.close();
    if (logger) {
      await logger.close();
      if (!values.json)
        io.err(`Transcript: ${path.relative(process.cwd(), logger.file) || logger.file}`);
    }
  }
  return code;
}

async function doDiscover(
  client: MyClimateClient,
  values: Values,
  io: CliIO,
  timeoutMs: number,
): Promise<number> {
  const connected = await timeout(
    new Promise<{ remote: string; method: string; elapsedMs: number }>((resolve) =>
      client.once('connected', resolve),
    ),
    timeoutMs,
    'the module to connect',
  );
  let handshake = 'not completed';
  try {
    await client.waitForReady(handshakeBudgetMs(client));
    handshake = 'ok';
  } catch {
    /* reported below */
  }
  const snap = client.snapshot();
  if (values.json) {
    io.out(
      JSON.stringify(
        {
          ...connected,
          handshake,
          moduleInfo: snap.moduleInfo,
          installation: snap.installation,
          zoneInfo: snap.zoneInfo,
        },
        null,
        2,
      ),
    );
  } else {
    io.out(
      `Module found at ${connected.remote} via ${connected.method} discovery after ${connected.elapsedMs} ms.`,
    );
    if (snap.moduleInfo) io.out(formatModuleInfo(snap.moduleInfo));
    io.out(`Handshake (installation + getzoneinfo): ${handshake}.`);
    if (handshake !== 'ok') io.err(HANDSHAKE_HELP);
    if (snap.installation) io.out(formatInstallation(snap.installation));
  }
  return handshake === 'ok' ? 0 : 1;
}

async function doRead(
  command: string,
  client: MyClimateClient,
  values: Values,
  io: CliIO,
  timeoutMs: number,
): Promise<number> {
  await waitUntilReady(client, timeoutMs);
  const snap = client.snapshot();
  if (command === 'info') {
    if (values.json) io.out(JSON.stringify(snap.installation, null, 2));
    else
      io.out(
        snap.installation ? formatInstallation(snap.installation) : 'No installation response.',
      );
  } else if (values.json) {
    io.out(JSON.stringify(snap.zoneInfo, null, 2));
  } else {
    io.out(snap.zoneInfo ? formatZoneInfo(snap.zoneInfo, snap.installation) : 'No state response.');
  }
  return 0;
}

async function doWatch(client: MyClimateClient, values: Values, io: CliIO): Promise<number> {
  const minutes = num(values, 'minutes', 30);
  const startedAt = Date.now();
  const sessions: Array<{ durationMs: number; reason: string; expected: boolean }> = [];
  let pushes = 0;
  client.on('connected', (info) =>
    io.out(
      `${clock()} connected from ${info.remote} via ${info.method} (${info.elapsedMs} ms after discovery started)`,
    ),
  );
  client.on('state', (info, source) => {
    if (source === 'push') pushes++;
    io.out(`${clock()} ${source === 'push' ? 'PUSH ' : 'state'} ${oneLine(info)}`);
  });
  client.on('sessionEnded', (info) => {
    sessions.push(info);
    io.out(
      `${clock()} session ended after ${(info.durationMs / 1000).toFixed(1)} s (${info.reason})`,
    );
  });
  io.out(
    `Watching for ${minutes} minutes. Change things on the Navigator and note the times. Ctrl-C to stop.`,
  );
  await Promise.race([new Promise((r) => setTimeout(r, minutes * 60_000)), io.interrupted]);

  const m = client.metrics().session;
  const summary = {
    watchedSeconds: Math.round((Date.now() - startedAt) / 1000),
    sessionsStarted: m.sessions,
    sessionsEnded: sessions.length,
    droppedByModule: m.unexpectedDrops,
    sessionSeconds: sessions.map((s) => Math.round(s.durationMs / 1000)),
    pushes,
    polls: m.polls,
    pollFailures: m.pollFailures,
    connectedVia: m.connectedVia,
  };
  if (values.json) io.out(JSON.stringify(summary, null, 2));
  else {
    io.out('\nSummary');
    for (const [k, v] of Object.entries(summary)) io.out(`  ${k}: ${JSON.stringify(v)}`);
  }
  return 0;
}

async function doSet(
  client: MyClimateClient,
  cmd: Command,
  values: Values,
  io: CliIO,
  timeoutMs: number,
): Promise<number> {
  await waitUntilReady(client, timeoutMs);
  const before = client.snapshot();
  if (!values.json && before.zoneInfo)
    io.out(`Before:\n${formatZoneInfo(before.zoneInfo, before.installation)}\n`);
  const result = await client.apply(cmd);
  if (values.json) {
    io.out(JSON.stringify(result, null, 2));
  } else if (result.ok) {
    io.out(
      result.noop
        ? 'Already set; nothing sent.'
        : `Done (${result.attempts} attempt${result.attempts === 1 ? '' : 's'}).`,
    );
    if (result.state) io.out(`After:\n${formatZoneInfo(result.state, before.installation)}`);
  } else {
    io.out(`Not applied: ${result.reason} — ${result.detail}`);
    if (result.state)
      io.out(`Module now reports:\n${formatZoneInfo(result.state, before.installation)}`);
  }
  for (const note of result.notes) io.out(`note: ${note}`);
  return result.ok ? 0 : 1;
}

const clock = (): string => new Date().toLocaleTimeString('en-AU', { hour12: false });

function oneLine(info: {
  system?: string;
  type?: string;
  mode?: string;
  setPoint?: number;
  roomTemp?: number;
  zoneList?: string[];
  fanSpeed?: number;
  extra: Record<string, string>;
}): string {
  const parts = [
    `system=${info.system ?? '?'}`,
    `type=${info.type ?? '?'}`,
    `mode=${info.mode ?? '?'}`,
    `setPoint=${info.setPoint ?? '?'}`,
    `roomTemp=${info.roomTemp ?? '?'}`,
    `zones=${info.zoneList?.join(',') ?? '?'}`,
  ];
  if (info.fanSpeed !== undefined) parts.push(`fan=${info.fanSpeed}`);
  for (const [k, v] of Object.entries(info.extra)) parts.push(`${k}=${v}`);
  return parts.join(' ');
}

function isMain(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(fs.realpathSync(entry)).href;
  } catch {
    return false;
  }
}

if (isMain()) {
  let interrupt: () => void = () => undefined;
  const interrupted = new Promise<void>((resolve) => (interrupt = resolve));
  let interrupts = 0;
  process.on('SIGINT', () => {
    interrupts++;
    if (interrupts > 1) process.exit(130);
    process.stderr.write('\nStopping (sending delete connection)…\n');
    interrupt();
  });
  const io: CliIO = {
    out: (text) => process.stdout.write(`${text}\n`),
    err: (text) => process.stderr.write(`${text}\n`),
    createClient: (config) => createMyClimateClient(config),
    interrupted,
  };
  main(process.argv.slice(2), io).then(
    (code) => process.exit(code),
    (err: unknown) => {
      process.stderr.write(`fatal: ${String(err)}\n`);
      process.exit(1);
    },
  );
}
