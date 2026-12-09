# Releasing

The npm package is the plugin alone (`homebridge-bonaire-local`), bundled into one file with no
runtime dependencies. The source `package.json` stays private, so nothing can be published by
accident. `pnpm pack:plugin` writes the published manifest, checks the tarball the way Homebridge
will use it, and leaves it in `ops/out/`. A release publishes exactly that file.

Coding agents prepare release changes but never publish, tag or push (AGENTS.md).

## Once

1. Create an account on [npmjs.com](https://www.npmjs.com) and turn on two-factor authentication:
   npm requires it to publish.
2. Releases run from a clone of the repo on your own computer, on `main`.

## Each release

1. **Version and changelog.** Set the version in `packages/homebridge-bonaire-local/package.json`:
   `0.1.1` for fixes, `0.2.0` for new features or changed settings. In `CHANGELOG.md`, put the
   changes under a heading with the version and today's date, such as `## [0.1.1] - 2027-01-15`,
   and add the link for it at the bottom. Commit and push:

   ```bash
   git commit -am "release: 0.1.1"
   git push
   ```

   Wait for the CI run on GitHub to pass.

2. **Build and check the package:**

   ```bash
   pnpm install
   pnpm check
   pnpm bundle && pnpm smoke
   pnpm pack:plugin
   ```

   The last command ends with the exact `npm publish` line for the tarball it checked.

3. **Publish that file.** `npm login` signs you in for two hours; npm then asks for your second
   factor when you publish.

   ```bash
   npm login
   npm publish ops/out/homebridge-bonaire-local-0.1.1.tgz
   ```

4. **Tag the release:**

   ```bash
   git tag v0.1.1
   git push origin v0.1.1
   ```

5. **GitHub release:** on GitHub, open **Releases → Draft a new release**, choose the tag, and paste
   the version's changelog section as the notes.

6. **Your own bridge** runs from the repo, not from npm: on the Mac, `git pull` and then
   `ops/install-bridge.sh` as usual.

## If a release is wrong

A published version can't be replaced. Publish the fix as the next version, then mark the bad one
so npm warns anyone who installs it:

```bash
npm deprecate homebridge-bonaire-local@0.1.1 "Broken: please update to 0.1.2"
```

## Later: Verified by Homebridge

Once a few other households have it working, ask the Homebridge team to review the plugin by
opening a verification request on [github.com/homebridge/plugins](https://github.com/homebridge/plugins).
A verified plugin gets a badge and sits higher in the Homebridge UI's search. The plugin already
meets the structural requirements (a dynamic platform with a settings schema, and it does nothing
until configured); the review checks the rest.
