// Bundles the plugin (and the workspace packages it uses) into a single dist/index.js, so it can
// be installed on the bridge host with `npm install <tarball>` and no workspace tooling.
import { build } from 'esbuild';

await build({
  entryPoints: ['src/index.ts'],
  outfile: 'dist/index.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  conditions: ['development'],
  external: ['homebridge', '@homebridge/hap-nodejs'],
  sourcemap: true,
  logLevel: 'info',
});
