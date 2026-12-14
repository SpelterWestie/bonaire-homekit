# Releasing

The npm package is the plugin alone (`homebridge-bonaire-local`), bundled into one file with no
runtime dependencies. The source `package.json` stays private, so nothing can be published by
accident. `pnpm pack:plugin` writes the published manifest, checks the tarball the way Homebridge
will use it, and leaves it in `ops/out/`. A release publishes exactly that file.

The family app goes out separately, through TestFlight: see [The family app](#the-family-app) below.

Coding agents prepare release changes but never publish, tag, push or upload (AGENTS.md).

## Once

1. Create an account on [npmjs.com](https://www.npmjs.com) and turn on two-factor authentication:
   npm requires it to publish. For a new setup npm recommends a passkey or security key over an
   authenticator app.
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

## The family app

HomeClimate reaches the family through TestFlight, as **internal testing**: each person is a user
on your App Store Connect team, so builds need no review and arrive minutes after processing.
Internal testers need the Admin, App Manager, Developer or Marketing role; Marketing gives the
least access. External testing (an email invitation or a public link, no App Store Connect account)
also works, but the first build of each version goes through Beta App Review and needs test
information.

Apple's rules that shape this:

- Uploads must be built with Xcode 26 or later. Xcode 27 needs macOS Tahoe 26.6 on Apple silicon;
  on macOS Sequoia 15.6, Xcode 26.3 is the newest that runs.
- A build can be tested for 90 days after upload.
- TestFlight is for people aged 13 or over.
- Each person also needs to be a member of the Apple Home: the app uses Home permissions, not
  accounts of its own.

### Once

1. **Apple Developer Program.** Enrol as an individual at
   [developer.apple.com/programs/enroll](https://developer.apple.com/programs/enroll/), with the
   Apple Account you want to own the app (US$99 a year, charged in local currency). Approval can
   take a day or two.
2. **Xcode** on your own Mac (not a work-managed one): install it from the App Store, open it once,
   then Xcode › Settings › Apple Accounts › add your Apple Account. Install XcodeGen with
   `brew install xcodegen`.
3. **Signing.** Copy `ios/HomeClimate/Config/Signing.local.xcconfig.example` to
   `Signing.local.xcconfig` (gitignored). Set `DEVELOPMENT_TEAM` to your team ID (developer.apple.com
   › Account › Membership details) and `BUNDLE_ID_PREFIX` to a reverse-DNS prefix you own. The
   app's bundle ID is the prefix plus `.homeclimate`.
4. **Bundle ID and a device.** At developer.apple.com › Certificates, Identifiers & Profiles ›
   Identifiers, add an App ID with that bundle ID and tick **HomeKit**. (Xcode's automatic signing
   also registers it on the first archive.) Then add your iPhone under **Devices**: Xcode signs the
   archive for development before exporting it, and Apple only issues that profile to a team with a
   registered device. Plug the iPhone in and select it in Finder; clicking the line under its name
   shows its UDID. Developer Mode isn't needed.
5. **App record.** In [App Store Connect](https://appstoreconnect.apple.com) › Apps › + › New App:
   iOS, any unused name (it shows in TestFlight; the home-screen name stays "HomeClimate"), English
   (Australia), that bundle ID, and any SKU, such as `homeclimate`.
6. **A first build:** `ops/ios-release.sh` (below).
7. **Testers.** In Users and Access, invite each person with the **Marketing** role and access to
   this app only; they accept by email. Then in the app's TestFlight tab, add an internal group
   called "Family", turn on **automatic distribution**, and add them. TestFlight emails them the
   invitation.
8. **Home.** In the Home app › Home Settings, invite each person to the Home. Turn on editing for
   anyone who should pause and resume the heating schedule.
9. Give everyone [`ios/HomeClimate/FAMILY-GUIDE.md`](../ios/HomeClimate/FAMILY-GUIDE.md).

### Each build

On your Mac, from an up-to-date `main`:

```bash
ops/ios-release.sh
```

It refuses to start without Xcode 26 or later and your signing settings, or with uncommitted
changes. It then runs the app's tests in the Simulator, archives a Release build with a new build
number from the date and time, checks the app with `ios/HomeClimate/check-release.py` (icon,
privacy manifest, export compliance, the HomeKit entitlement and the SDK), and uploads it.
`--no-upload` stops after signing, and `--skip-tests` skips the Simulator tests that CI already
ran. The family's TestFlight picks the build up once App Store Connect has processed it.

### Every two months

Builds expire 90 days after upload, so upload a fresh one at least every two months, even with no
changes. The script prints the date the next one is due.

### If it goes wrong

- **Account, certificate or profile errors:** check that Xcode › Settings › Apple Accounts shows
  you signed in to the team, and that the bundle ID in `Signing.local.xcconfig` matches the App ID
  and the app record.
- **"Your team has no devices from which to generate a provisioning profile":** register an iPhone
  under Devices (step 4 of "Once"), then run it again.
- **"The bundle version must be higher":** two uploads in the same minute share a build number.
  Run it again a minute later.
- **An email about a "Missing API declaration" or an invalid privacy manifest:** the app uses a
  required-reason API that `ios/HomeClimate/Sources/PrivacyInfo.xcprivacy` doesn't declare. Add
  it, with the reason code from Apple's list, and upload a new build.
- **A tester can't see the build:** they need to have accepted both emails (App Store Connect,
  then TestFlight), using the same Apple Account, and to be in the "Family" group.
