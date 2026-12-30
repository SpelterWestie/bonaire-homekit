# Privacy policy

For HomeClimate, the iPhone and iPad app in this repository, and the `homebridge-bonaire-local`
plugin it works with. Effective 30 December 2026.

**In short: neither of them sends the developer any data.** The developer doesn't receive, keep or
share anything about you, your home or how you use them. If you agree, the app passes problem
reports to your own heating's bridge.

## What HomeClimate uses

- **Apple Home.** With your permission, HomeClimate uses Apple's HomeKit framework to show and
  change the heating and cooling, the zones and the temperature sensors in your Home. That
  information comes from Apple Home on your device, which Apple looks after under its own privacy
  policy. Apart from the problem reports below, HomeClimate doesn't copy it or send it anywhere.
- **Your settings.** The quick settings and comfort range you choose are kept on your device.
- **Nothing else.** No accounts, analytics, advertising, tracking or crash-reporting services, and
  no third-party code. The app makes no internet connections of its own.

If you've turned on **Share With App Developers** in Settings › Privacy & Security › Analytics &
Improvements, Apple may pass on crash reports and usage statistics for the app, under Apple's
privacy policy. The developer uses them only to fix problems.

## Problem reports

From version 1.1.0, HomeClimate keeps a log on your device for a week: when it was opened, how long
things took, what was changed in the app, what went wrong, with Apple Home's error codes, and
whether the device was on Wi-Fi or mobile data. It has no names of people, homes or rooms, no
addresses and no location. You can read it in Settings › What the app has logged.

It leaves your device in two ways, and only if you choose:

- **To your heating's bridge.** The first time something goes wrong, the app asks whether it may
  send problem reports to the bridge, the computer in your home that runs the plugin. If you agree,
  it then sends the part of the log around each problem, with the versions of the app and iOS, the
  device's model, a random code that tells its reports apart from another device's, and a name for
  the device if you type one in. It goes through Apple Home, encrypted, as your changes to the
  heating do. Whoever looks after the bridge can read it. They can also have the bridge copy the
  reports to a private GitHub repository of theirs, under
  [GitHub's privacy statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).
  Turn it off at any time with **Send problem reports** in Settings.
- **By hand.** **Report a problem** puts the log in the iOS share sheet, with a summary: the app
  version, the time, whether the bridge and the heater can be reached, the mode and temperatures,
  how many zones are on, and the names and readings of the rooms with sensors. It goes only where
  you send it. If that's the developer, it's used only to look into the problem. This repository's
  GitHub issues are public, so take out anything you'd rather keep private before posting there.

The bridge keeps the newest 100 reports, each with its own log from the same minutes, which names the
zones and the rooms with sensors. Whoever looks after it can delete them.

## The plugin

The plugin runs on your own computer. It talks to the Bonaire MyClimate module over your home
network and to Apple Home through Homebridge, and it receives HomePod readings from a shortcut on
your own Mac if you set one up. It sends nothing to the developer, and uses no cloud service unless
you have it post problem reports to a private GitHub repository of yours.

## Keeping, removing and stopping

The developer holds no data about you, so there's nothing to ask for or delete. Deleting HomeClimate
removes what it keeps on your device, the log included. To stop it using Apple Home, turn off its
access in Settings › Privacy & Security › HomeKit.

## Changes

A new version of this policy will be posted here with a new date. Earlier versions are in this
repository's history.

## Contact

Open an issue: <https://github.com/SpelterWestie/bonaire-homekit/issues>
