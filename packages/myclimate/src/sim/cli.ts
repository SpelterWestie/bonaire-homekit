/**
 * myclimate-sim — run a fake MyClimate module on this computer.
 *
 *   pnpm sim --scenario healthy
 *   pnpm myclimate status --host 127.0.0.1     (in another terminal)
 */
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { SCENARIOS, type SimScenario, scenarioNames } from './scenarios.js';
import { ModuleSimulator } from './simulator.js';

const HELP = `myclimate-sim — a fake Bonaire MyClimate v1 module for development

Usage: myclimate-sim [options]
  --scenario <name>         ${scenarioNames().join(' | ')} (default healthy)
  --scenario-file <path>    Load a scenario from JSON instead
  --list                    List scenarios and exit
  --host <ip>               UDP bind address (default 0.0.0.0)
  --udp-port <n>            Discovery port (default 10001)
  --connect-back-port <n>   Client TCP port to connect to (default 10003)
  --quiet                   Only print state changes and commands
`;

const parse = () =>
  parseArgs({
    options: {
      scenario: { type: 'string' },
      'scenario-file': { type: 'string' },
      list: { type: 'boolean' },
      host: { type: 'string' },
      'udp-port': { type: 'string' },
      'connect-back-port': { type: 'string' },
      quiet: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
    allowPositionals: false,
    strict: true,
    args: process.argv.slice(2),
  });

function isMain(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(fs.realpathSync(entry)).href;
  } catch {
    return false;
  }
}

async function run(): Promise<void> {
  const { values } = parse();
  if (values.help) {
    process.stdout.write(HELP);
    return;
  }
  if (values.list) {
    for (const s of Object.values(SCENARIOS))
      process.stdout.write(`${s.name.padEnd(14)} ${s.description}\n`);
    return;
  }
  let scenario: SimScenario | string = values.scenario ?? 'healthy';
  if (values['scenario-file'])
    scenario = JSON.parse(fs.readFileSync(values['scenario-file'], 'utf8')) as SimScenario;
  const sim = new ModuleSimulator({
    scenario,
    ...(values.host ? { host: values.host } : {}),
    udpPort: values['udp-port'] ? Number(values['udp-port']) : 10001,
    connectBackPort: values['connect-back-port'] ? Number(values['connect-back-port']) : 10003,
  });
  const stamp = (): string => new Date().toLocaleTimeString('en-AU', { hour12: false });
  if (!values.quiet) sim.on('log', (text) => process.stdout.write(`${stamp()} ${text}\n`));
  sim.on('command', (cmd) => process.stdout.write(`${stamp()} command ${JSON.stringify(cmd)}\n`));
  sim.on('state', (s) => process.stdout.write(`${stamp()} state ${JSON.stringify(s)}\n`));
  await sim.start();
  process.stdout.write('Ctrl-C to stop.\n');
  process.on('SIGINT', () => {
    void sim.stop().then(() => process.exit(0));
  });
}

if (isMain()) {
  run().catch((err: unknown) => {
    process.stderr.write(`${String(err)}\n`);
    process.exit(1);
  });
}
