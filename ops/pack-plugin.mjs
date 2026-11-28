#!/usr/bin/env node
// Build an installable tarball of the Homebridge plugin: the bundled dist/index.js plus a cleaned
// package.json (the workspace dependencies are already inside the bundle).
//
//   node ops/pack-plugin.mjs      →  ops/out/homebridge-bonaire-local-<version>.tgz
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pluginDir = path.join(root, 'packages', 'homebridge-bonaire-local');
const out = path.join(root, 'ops', 'out');

execFileSync(process.execPath, [path.join(pluginDir, 'scripts', 'bundle.mjs')], {
  cwd: pluginDir,
  stdio: 'inherit',
});

const pkg = JSON.parse(fs.readFileSync(path.join(pluginDir, 'package.json'), 'utf8'));
const clean = {
  name: pkg.name,
  displayName: pkg.displayName,
  version: pkg.version,
  description: pkg.description,
  license: pkg.license,
  type: pkg.type,
  main: pkg.main,
  keywords: pkg.keywords,
  engines: pkg.engines,
  files: ['dist/index.js', 'dist/index.js.map', 'config.schema.json', 'README.md'],
};

const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'bonaire-pack-'));
fs.mkdirSync(path.join(stage, 'dist'));
fs.writeFileSync(path.join(stage, 'package.json'), `${JSON.stringify(clean, null, 2)}\n`);
for (const f of ['dist/index.js', 'dist/index.js.map', 'config.schema.json']) {
  fs.copyFileSync(path.join(pluginDir, f), path.join(stage, f));
}
const readme = path.join(pluginDir, 'README.md');
if (fs.existsSync(readme)) fs.copyFileSync(readme, path.join(stage, 'README.md'));

fs.mkdirSync(out, { recursive: true });
const tarball = execFileSync('npm', ['pack', '--pack-destination', out], {
  cwd: stage,
  encoding: 'utf8',
})
  .trim()
  .split('\n')
  .pop();
fs.rmSync(stage, { recursive: true, force: true });
console.log(`\n${path.relative(root, path.join(out, tarball))}`);
