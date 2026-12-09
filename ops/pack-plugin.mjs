#!/usr/bin/env node
// Build the plugin's npm package and check it the way Homebridge will use it.
//
//   node ops/pack-plugin.mjs      →  ops/out/homebridge-bonaire-local-<version>.tgz
//   pnpm pack:plugin              (the same)
//
// The tarball holds the bundled dist/index.js (the workspace packages are inside it), the
// settings schema, the npm README, the licence and a clean package.json written here. The
// source package.json stays private, so nothing can be published by accident: a release
// publishes exactly the tarball this script checked (docs/RELEASING.md).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pluginDir = path.join(root, 'packages', 'homebridge-bonaire-local');
const out = path.join(root, 'ops', 'out');

execFileSync(process.execPath, [path.join(pluginDir, 'scripts', 'bundle.mjs')], {
  cwd: pluginDir,
  stdio: 'inherit',
});

const pkg = JSON.parse(fs.readFileSync(path.join(pluginDir, 'package.json'), 'utf8'));
const schema = JSON.parse(fs.readFileSync(path.join(pluginDir, 'config.schema.json'), 'utf8'));
const clean = {
  name: pkg.name,
  displayName: pkg.displayName,
  version: pkg.version,
  description: pkg.description,
  license: pkg.license,
  author: pkg.author,
  homepage: pkg.homepage,
  repository: pkg.repository,
  bugs: pkg.bugs,
  type: pkg.type,
  main: pkg.main,
  keywords: pkg.keywords,
  engines: pkg.engines,
  files: ['dist/index.js', 'dist/index.js.map', 'config.schema.json', 'README.md'],
};

const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'bonaire-pack-'));
fs.mkdirSync(path.join(stage, 'dist'));
fs.writeFileSync(path.join(stage, 'package.json'), `${JSON.stringify(clean, null, 2)}\n`);
for (const f of ['dist/index.js', 'dist/index.js.map', 'config.schema.json', 'README.md']) {
  fs.copyFileSync(path.join(pluginDir, f), path.join(stage, f));
}
fs.copyFileSync(path.join(root, 'LICENSE'), path.join(stage, 'LICENSE'));

fs.mkdirSync(out, { recursive: true });
const name = execFileSync('npm', ['pack', '--pack-destination', out], {
  cwd: stage,
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'ignore'],
})
  .trim()
  .split('\n')
  .pop();
fs.rmSync(stage, { recursive: true, force: true });
const tarball = path.join(out, name);
const rel = path.relative(root, tarball);
console.log(`\n${rel}\n`);

// ------------------------------------------------------------------ checks

const results = [];
const check = (label, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
};

const bundle = fs.readFileSync(path.join(pluginDir, 'dist', 'index.js'), 'utf8');
const imports = [
  ...bundle.matchAll(/^\s*import\s[^'"]*?['"]([^'"]+)['"]/gm),
  ...bundle.matchAll(/\b(?:import|require)\(\s*['"]([^'"]+)['"]\s*\)/g),
].map((m) => m[1]);
const foreign = [...new Set(imports.filter((s) => !s.startsWith('node:')))];
check(
  'the bundle needs nothing but Node.js',
  foreign.length === 0,
  foreign.length ? `imports ${foreign.join(', ')}` : '',
);

const listing = execFileSync('tar', ['-tzf', tarball], { encoding: 'utf8' })
  .split('\n')
  .filter((l) => l && !l.endsWith('/'))
  .map((l) => l.replace(/^package\//, ''))
  .sort();
const expected = [
  'LICENSE',
  'README.md',
  'config.schema.json',
  'dist/index.js',
  'dist/index.js.map',
  'package.json',
];
check(
  'the tarball holds only the expected files',
  JSON.stringify(listing) === JSON.stringify(expected),
  listing.join(', '),
);

// The manifest as npm and Homebridge will see it: the one inside the tarball.
const shipped = JSON.parse(
  execFileSync('tar', ['-xzf', tarball, '-O', 'package/package.json'], { encoding: 'utf8' }),
);
const problems = [
  ...['homepage', 'repository', 'bugs', 'engines', 'keywords']
    .filter((k) => !shipped[k])
    .map((k) => `no ${k}`),
  // Everything is bundled, and Homebridge's verification rules out install scripts.
  ...['private', 'dependencies', 'optionalDependencies', 'peerDependencies', 'scripts']
    .filter((k) => shipped[k] !== undefined)
    .map((k) => `has ${k}`),
  ...(shipped.name?.startsWith('homebridge-') ? [] : ['name must start with homebridge-']),
  ...(shipped.keywords?.includes('homebridge-plugin') ? [] : ['no homebridge-plugin keyword']),
  ...(shipped.engines?.homebridge && shipped.engines?.node ? [] : ['engines incomplete']),
];
check(
  'the manifest is ready for npm and the Homebridge UI',
  problems.length === 0,
  problems.length ? problems.join(', ') : `${shipped.name}@${shipped.version}`,
);

const readme = fs.readFileSync(path.join(pluginDir, 'README.md'), 'utf8');
const relative = [...readme.matchAll(/\]\(([^)\s]+)\)/g)]
  .map((m) => m[1])
  .filter((href) => !/^(https?:|mailto:|#)/.test(href));
check(
  "the npm README's links work outside the repo",
  relative.length === 0,
  relative.length ? `relative: ${relative.join(', ')}` : '',
);

const site = fs.mkdtempSync(path.join(os.tmpdir(), 'bonaire-install-'));
let installed = false;
try {
  fs.writeFileSync(path.join(site, 'package.json'), '{ "name": "pack-check", "private": true }\n');
  execFileSync('npm', ['install', '--no-audit', '--no-fund', tarball], {
    cwd: site,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  installed = true;
} catch (err) {
  const lines = String(err.stderr ?? err)
    .split('\n')
    .filter((l) => l.trim() && !/complete log of this run/.test(l));
  check('it installs with npm', false, lines.find((l) => /npm error/.test(l)) ?? lines[0]);
}
if (installed) {
  const modules = fs.readdirSync(path.join(site, 'node_modules')).filter((d) => !d.startsWith('.'));
  check(
    'it installs with npm and pulls in nothing else',
    modules.length === 1 && modules[0] === pkg.name,
    modules.join(', '),
  );
  const registered = [];
  try {
    const entry = path.join(site, 'node_modules', pkg.name, clean.main);
    const mod = await import(pathToFileURL(entry).href);
    mod.default({
      registerPlatform: (platform, ctor) => registered.push({ platform, ctor }),
      registerAccessory: (accessory) => registered.push({ accessory }),
    });
  } catch (err) {
    registered.push({ error: String(err) });
  }
  const [first] = registered;
  check(
    'Homebridge can load it and finds the platform named in the settings schema',
    registered.length === 1 &&
      first.platform === schema.pluginAlias &&
      schema.pluginType === 'platform' &&
      typeof first.ctor === 'function',
    first?.error ?? `${first?.platform ?? 'nothing registered'}`,
  );
}
fs.rmSync(site, { recursive: true, force: true });

const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
if (failed) process.exit(1);

// Reminders for a release, not failures: CI packs every commit.
const notes = [];
let dirty = '';
try {
  dirty = execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim();
} catch {
  // not a git checkout: nothing to say
}
if (dirty) notes.push('The working tree has uncommitted changes. Commit before you publish.');
const changelog = fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8');
const heading = changelog.match(
  new RegExp(`^## \\[${pkg.version.replace(/\./g, '\\.')}\\] - (.+)$`, 'm'),
);
if (!heading) notes.push(`CHANGELOG.md has no section for ${pkg.version}.`);
else if (!/^\d{4}-\d{2}-\d{2}$/.test(heading[1].trim())) {
  notes.push(`CHANGELOG.md doesn't date ${pkg.version} yet ("${heading[1].trim()}").`);
}
for (const n of notes) console.log(`\nNote: ${n}`);
console.log(`\nTo publish this exact file (docs/RELEASING.md):\n  npm publish ${rel}`);
