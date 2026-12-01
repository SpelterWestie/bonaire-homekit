# Prior art: what others have built

A survey of open-source work we could reuse, done 28–29 November 2026. Re-check before relying on
anything here: projects move and licences change. Code from anything without an open-source
licence must not be copied (AGENTS.md rule 7); facts and ideas are fine with a citation.

## Summary

| Project | What it is | Licence | Activity | Use it? |
|---|---|---|---|---|
| [bremor/bonaire_myclimate](https://github.com/bremor/bonaire_myclimate) | Home Assistant integration for the v1 module's local protocol | **None** | 26★, 11 forks, no releases; author last active in the forum mid-2023 | Protocol facts only (already in `docs/PROTOCOL.md`). Its forum thread is a source of field lessons (below) |
| v2 module (INTIOT01) work | One user's C# man-in-the-middle and ESP32 experiments | Unpublished | Nov 2023; follow-up questions unanswered (Aug 2025) | Nothing to reuse. The v2 module polls Bonaire's cloud every ~30 s and has no local control |
| [Better Thermostat](https://github.com/KartoffelToby/better_thermostat) | HA custom component; "Target Temperature Based" calibration shifts a TRV's setpoint using an external room sensor | AGPL-3.0 | ~1.5k★, active | Same idea as our comfort engine. Ideas only (AGPL) |
| [Versatile Thermostat](https://github.com/jmcollin78/versatile_thermostat) | HA integration; `over_climate` self-regulation adjusts an underlying device's setpoint | MIT | ~1.2k★, active | Validates our caps and throttle; its regulation threshold inspired `hysteresisC` (ADR-012) |
| [hap-controller](https://github.com/Apollon77/hap-controller-node) | Node library that acts as a HomeKit controller (pair, read, write, subscribe) | MPL-2.0 | v0.10.2, Oct 2024 | Optional: let `ops/smoke-homebridge.mjs` pair like a real iPhone instead of insecure mode |
| [@homebridge/plugin-ui-utils](https://github.com/homebridge/plugin-ui-utils) | Custom settings pages inside the Homebridge UI | MIT | Active (Nov 2026) | Optional: a status page (link, relay freshness, comfort state, "send test reading") |
| Apple: HomeKit Accessory Simulator, [Interacting with a home automation network](https://developer.apple.com/documentation/homekit/interacting-with-a-home-automation-network) | Apple's tool and sample code | Apple sample code licence | Current docs | Reference for the app's first compile pass. The iOS Simulator can pair accessories from inside an app (used by the app's debug-only developer buttons) |
| Australian ducted Homebridge plugins: [AirTouch 5](https://github.com/cemilbrowne/homebridge-airtouch5-platform), [Actron Que](https://github.com/jxg81/homebridge-actron-que), [MyPlace](https://www.npmjs.com/package/homebridge-myplace) | Zoned ducted systems in HomeKit | Apache-2.0 / Apache-2.0 / MIT | Active to 2026 | References for zone modelling; nothing to import |
| [homebridge-http-webhooks](https://github.com/benzman81/homebridge-http-webhooks), [homebridge-dummy](https://github.com/mpatfield/homebridge-dummy), [homebridge-virtual-smart-thermostat](https://github.com/barry74/homebridge-virtual-smart-thermostat) | Webhook sensors, virtual switches, switch-driven thermostats | GPL-3.0 / Apache-2.0 / Apache-2.0 | Active | Not needed: our relay API and Relay Tick switch cover them |
| [ESPHome Brivis Networker](https://github.com/Makin-Things/ESPHome-Brivis-Networker) | ESP32 board replacing a Brivis heater's controller on its bus | Not stated | 2022 | Out of scope: touching the appliance's bus breaks AGENTS.md rule 6. Nobody has published a Bonaire equivalent |

Nothing on npm mentions Bonaire or MyClimate, and no RF decoder for the Navigator has been
published (rtl_433, Flipper and Home Assistant forums searched).

## The official app

My Climate by Bonaire (App Store, Australia): last updated 5 May 2023 (2.1.12), 1.5★ from 13
ratings. Reviews describe the original module "continuously dropping out" and connections failing
"9 out of 10 times"; one user says the v2 dongle fixed it. The app's listing only names the
MyClimate 2.0 dongle.

## Field lessons from the Home Assistant thread (2020–2025)

| Lesson | Where it's handled |
|---|---|
| UniFi access points dropped the module's UDP discovery broadcasts | Unicast discovery to the module's fixed IP (`docs/PROTOCOL.md`, probe `--host`) |
| Modules went unresponsive to discovery for 5–10 minutes; changing the Wi-Fi channel fixed it for two users; others power-cycled | PLAN §9.1 (fixed channel), RUNBOOK; the bridge shows No Response after 2 minutes (ADR-010) |
| The integration crashed when a field was missing (`KeyError: 'fanSpeed'`) | Our decoder treats `fanSpeed` and other fields as optional |
| The current app couldn't configure an existing v1 module's Wi-Fi; a user recovered with a factory reset (hold both switches) and the old app | PLAN §9.1: don't factory-reset the module |
| One user cut the module's internet to stop firmware updates; the v1 cloud API was reported decommissioned (2022) | PLAN §9.1: optional, after gate G1 |
| One client at a time; the app must be closed | Already a known fact (`docs/PROTOCOL.md`) |

## HomePod readings

- **No API, confirmed.** An Apple DTS engineer wrote in January 2026 that HomePods aren't HAP
  accessories and aren't exposed through the HomeKit API. Shortcuts remains the only route, and
  every published approach uses it.
- **The community's standard method is our fallback, and it is broken right now.** Home Assistant
  users toggle a switch every 2 minutes to trigger a home-hub automation that posts the readings.
  Since the version 27 releases (September 2026), automatically triggered hub automations that call
  "Get Contents of URL" silently do nothing ("Test This Automation" still works). A user claims a
  27.2 beta fixes it; unconfirmed. Our primary path runs the Shortcut on the Mac instead
  (`relay/SHORTCUT.md`).
- **Build the Shortcut on an iPhone or iPad.** On macOS 26.5 the Shortcuts editor reportedly can't
  insert variables.

## Comfort-engine ideas taken

- **Hysteresis at the whole-degree rounding** (from Versatile Thermostat's regulation threshold):
  `hysteresisC` = 0.25 °C, only with the trim on. In both toy models with a ±3 °C daily outside
  swing it cut setpoint changes by a quarter to two-fifths with comfort-room means within 0.25 °C.
- **Later, maybe:** pause heating while a window or door contact is open (both projects do this;
  a Home automation can do it today), and an outdoor-temperature term (Versatile Thermostat's
  `k_ext`) if the soak data shows a weather-dependent error.

## Sources

- bremor/bonaire_myclimate: https://github.com/bremor/bonaire_myclimate
- Home Assistant forum, Bonaire MyClimate integration: https://community.home-assistant.io/t/bonaire-myclimate-creating-a-custom-integration/195982 (pages 7–9 for 2022–2025)
- My Climate by Bonaire, App Store (Australia): https://apps.apple.com/au/app/id1572505244
- Apple Developer Forums, HomePod sensors and the HomeKit API: https://developer.apple.com/forums/thread/727512
- Home Assistant forum, integrating HomePod mini sensors: https://community.home-assistant.io/t/how-to-integrate-homepod-mini-sensors-into-home-assistant-when-direct-integration-isnt-possible/665074 (page 7 for version 27 and macOS 26.5)
- Better Thermostat configuration: https://github.com/KartoffelToby/better_thermostat/blob/master/docs/Configuration/configuration.md
- Versatile Thermostat self-regulation: https://github.com/jmcollin78/versatile_thermostat/blob/main/documentation/en/self-regulation.md
- Apple, Testing your app with the HomeKit Accessory Simulator: https://developer.apple.com/documentation/homekit/testing-your-app-with-the-homekit-accessory-simulator
- Apple, `HMHome.addAndSetupAccessories(completionHandler:)` (deprecated iOS 15.4): https://developer.apple.com/documentation/homekit/hmhome/addandsetupaccessories(completionhandler:)
