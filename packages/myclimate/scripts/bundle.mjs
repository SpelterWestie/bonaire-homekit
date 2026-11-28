// Bundles the probe CLI and the simulator into standalone files that run with plain `node`
// (no pnpm install needed), for quick use on any Mac on the home network.
import { build } from 'esbuild';

const common = {
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  conditions: ['development'],
  banner: { js: '#!/usr/bin/env node' },
  logLevel: 'info',
};

await build({ ...common, entryPoints: ['src/cli.ts'], outfile: 'dist/myclimate-probe.mjs' });
await build({ ...common, entryPoints: ['src/sim/cli.ts'], outfile: 'dist/myclimate-sim.mjs' });
