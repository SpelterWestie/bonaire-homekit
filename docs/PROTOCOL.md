# MyClimate local protocol (v1 module, label TRXCLI02)

This document describes how the original MyClimate Wi-Fi module talks on the LAN. It is the single source of protocol truth for this repo: implement from here, and update it whenever a probe or capture teaches us something.

**Clean-room note.** This is written from protocol observations published by the community and from our own captures. No code was copied from the community repositories, which carry no licence file. Port numbers, message names and field names are facts about the device's behaviour.

**Status legend**

| Tag | Meaning |
|---|---|
| KNOWN | Reported by community implementations or posts; not yet confirmed on Tim's unit |
| VERIFY | Unclear or partly known; Phase 1 must confirm |
| VERIFIED | Confirmed on Tim's unit; cite the date and log file, e.g. `VERIFIED 2026-12-03 captures/logs/…-status.log` |

---

## 1. Transport

| Item | Value | Status |
|---|---|---|
| Discovery | UDP datagram to port **10001**: broadcast to 255.255.255.255, or unicast to the module's IP | KNOWN [1][2] |
| Unicast discovery | Reported to get an immediate answer where broadcasts are missed | KNOWN [3] |
| Discovery latency | On Tim's unit the module connected back **7–16 s** after the first datagram (13.5, 16.4, 7.9, 8.9 and 6.6 s in five runs; the first 1.5 s after the 7th round of unicast every 2 s plus broadcast from 4 s). Which datagram it answers is unknown. The bridge keeps one long session, so this only matters when it reconnects | VERIFIED 2026-11-29 `captures/logs/2026-11-29T00-45-28Z-discover.log` |
| Client listener | The client listens on TCP **10003**; after discovery the module connects *to the client* | VERIFIED 2026-11-29 `captures/logs/2026-11-29T00-45-28Z-discover.log` |
| Second channel | The module advertises `<port>10002</port>` in its discovery response. A community post mentions an optional client → module TCP connection on that port for commands; whether it works is unknown | Port VERIFIED 2026-11-29; use VERIFY [2] |
| Encoding | XML text, root element `<myclimate>` | KNOWN |
| Framing | No length prefix is known. A TCP read may hold part of a document or several documents, so buffer the stream and split on complete `<myclimate>…</myclimate>` elements | VERIFY |
| Concurrency | One client session at a time. The phone app must be disconnected | KNOWN [1][2] |
| Session lifetime | Sessions are reported to drop after a few minutes. A reference implementation closes politely and rediscovers about every 220 s | VERIFY: measure it |
| Wi-Fi | 2.4 GHz only | KNOWN [2] |

## 2. Session sequence

```
client (bridge)                                   module
     │  listen TCP :10003                            │
     │── UDP :10001  <get>discovery</get> + our IP ─►│   unicast first, broadcast fallback
     │◄──────────── TCP connect to our :10003 ───────│
     │◄──────────── <response>discovery</response> ──│   ~5 s after connecting on Tim's unit:
     │                                               │   send nothing until it arrives
     │── <get>installation</get> ───────────────────►│
     │◄──────────── <response>installation</response>│   appliances, zones
     │── <get>getzoneinfo</get> ────────────────────►│
     │◄──────────── <response>getzoneinfo</response> │   current state
     │── <post>postzoneinfo</post> + fields ────────►│   command
     │◄──────────── <response>postzoneinfo</response><result>ok</result>
     │── <get>getzoneinfo</get> ────────────────────►│   read back; never assume
     │◄──────────── <post>postzoneinfo</post> + state│   unsolicited push (e.g. Navigator change)
     │── <delete>connection</delete> ───────────────►│   before recycling the session
```

## 3. Messages

Every document has the root `<myclimate>` and one verb element (`get`, `post`, `response` or `delete`) whose text names the message. All other children are flat fields, except the repeated `<appliance>` blocks in the installation response.

### 3.1 Discovery request (client → module, UDP 10001) · KNOWN

```xml
<myclimate><get>discovery</get><ip>192.0.2.20</ip><platform>android</platform><version>1.0.0</version></myclimate>
```

- `ip` is the client's LAN IPv4 address. The module connects back to it on TCP 10003.
- `platform` and `version` mimic the Android app. Keep these values; whether others are accepted is unknown.

### 3.2 Discovery response (module → client, TCP) · VERIFIED 2026-11-29

The first document on the TCP connection the module opens. Sanitised from `captures/logs/2026-11-29T00-45-28Z-discover.log`:

```xml
<myclimate><response>discovery</response><ip>192.0.2.42</ip><serial>000-0000-000000</serial><version>1.2.3</version><port>10002</port><status>router</status></myclimate>
```

| Field | Tim's unit | Meaning |
|---|---|---|
| `ip` | its own address | VERIFIED |
| `serial` | `NNN-NNNN-NNNNNN` | Device serial, different from the label's barcode number. VERIFIED |
| `version` | `1.2.3` | Firmware version. VERIFIED |
| `port` | `10002` | See §1, "Second channel". Purpose VERIFY |
| `status` | `router` | Presumably joined to the home Wi-Fi rather than in set-up mode. VERIFY |

**Timing (VERIFIED 2026-11-29).** It arrived **5.1 s** after the TCP connection opened. A `<get>installation</get>` sent 1 s after connecting got no answer within 5 s; the probe gave up 0.9 s after the discovery response arrived, so we can't yet tell whether the module ignores requests sent before it introduces itself or is simply slow. The client now sends nothing until this response arrives (up to 15 s, `discoveryResponseWaitMs`) and allows 15 s for the handshake requests (`handshakeTimeoutMs`). The simulator's `slow-start` scenario reproduces this.

### 3.3 Installation · VERIFIED 2026-11-29

Request:

```xml
<myclimate><get>installation</get></myclimate>
```

Response from the real module (`captures/logs/2026-11-29T01-04-29Z-discover.log`; answered 1.4–1.9 s after the request):

```xml
<myclimate><response>installation</response><appliance><type>heat</type><zoneList>1,2</zoneList></appliance><appliance><type>cool</type><zoneList>1,2</zoneList></appliance><appliance><type>evap</type><zoneList></zoneList></appliance><zoneName id="1">downstairs</zoneName><zoneName id="2">upstairs</zoneName></myclimate>
```

- Every appliance type is listed; an empty `zoneList` means it isn't installed (VERIFIED: evap). Tim's system: gas heat and refrigerated cool, both on zones 1 and 2.
- Zone names are `<zoneName id="N">name</zoneName>`, as the installer typed them (lowercase here). VERIFIED.
- Zone ids are strings: `1`, `2` here; community reports `Common` for evap (KNOWN).
- No firmware version in this response; it comes in the discovery response (§3.2).

### 3.4 Get zone info · KNOWN

Request:

```xml
<myclimate><get>getzoneinfo</get></myclimate>
```

Response: `<myclimate><response>getzoneinfo</response>` followed by flat fields. From the real module, heating off (`captures/logs/2026-11-29T01-04-29Z-discover.log`, `captures/logs/2026-11-29T01-05-15Z-status.log`; answered in about 1.3 s):

```xml
<myclimate><response>getzoneinfo</response><system>off</system><type>heat</type><zoneList>1,2</zoneList><mode>thermo</mode><setPoint>20</setPoint><roomTemp id="1">21</roomTemp><roomTemp id="2">21</roomTemp></myclimate>
```

| Field | Values seen | Meaning | Status |
|---|---|---|---|
| `system` | `on`, `off` | Power | VERIFIED 2026-11-29 |
| `type` | `heat`, `cool`, `evap` | Active appliance | `heat` VERIFIED 2026-11-29 |
| `mode` | heat: `econ`, `thermo`, `boost` · cool: `thermo` · evap: `manual`, `boost` · any: `fan` | Operating mode | `thermo` VERIFIED 2026-11-29; full set VERIFY (evap auto?) |
| `setPoint` | Integer °C | Target | VERIFIED 2026-11-29 (20) |
| `roomTemp` | `<roomTemp id="N">` per zone, integer °C | Room temperature per zone. With one Navigator both zones read the same (21); whether they can differ is VERIFY | VERIFIED 2026-11-29 (per-zone form) |
| `zoneList` | Comma-separated zone ids, e.g. `1,2` | Active zones | VERIFIED 2026-11-29 |
| `fanSpeed` | `1`–`8` (fan only), `0`–`8` (evap) | Fan speed | KNOWN; **absent in heat/thermo, running or off** (VERIFIED 2026-11-29) and in some other states [2] |
| others | ? | Humidity, faults, burner state, program? | None seen yet with the system off. VERIFY with heating and cooling running |

The client keeps the first `roomTemp` as the Navigator reading and every zone's value in `zoneTemps`.

Parsing rule: treat every field as optional. Preserve unknown fields and log them once, so new firmware fields surface instead of breaking things.

### 3.5 Commands: postzoneinfo (client → module) · setpoint VERIFIED 2026-11-29, rest KNOWN

Shape: `<myclimate><post>postzoneinfo</post>`, then any subset of writable fields, then `</myclimate>`.

```xml
<!-- Heat on, thermostat mode, zones 1 and 2, 21 °C -->
<myclimate><post>postzoneinfo</post><system>on</system><type>heat</type><mode>thermo</mode><zoneList>1,2</zoneList><setPoint>21</setPoint></myclimate>

<!-- Setpoint only -->
<myclimate><post>postzoneinfo</post><setPoint>20</setPoint></myclimate>

<!-- Everything off -->
<myclimate><post>postzoneinfo</post><system>off</system></myclimate>

<!-- Fan only, speed 4 -->
<myclimate><post>postzoneinfo</post><system>on</system><mode>fan</mode><fanSpeed>4</fanSpeed></myclimate>

<!-- Evap, manual speed 5 (a reference implementation uses manual for 0–7 and boost at 8: VERIFY) -->
<myclimate><post>postzoneinfo</post><system>on</system><type>evap</type><mode>manual</mode><fanSpeed>5</fanSpeed></myclimate>
```

Acknowledgement:

```xml
<myclimate><response>postzoneinfo</response><result>ok</result></myclimate>
```

VERIFIED 2026-11-29 (`captures/logs/2026-11-29T01-33-11Z-set.log` and `…01-35-36Z-set.log`): a setpoint-only command (22 → 21 → 22 °C with the heater running in heat/thermo) was acknowledged with exactly this in **1.1 s** both times, the change showed in the module's push and in a `getzoneinfo` read-back, and it persisted into the next session.

Results other than `ok` are not documented. VERIFY, but don't provoke them with out-of-range values on the heater.

**Our rules, not the protocol's:**

- Clamp before encoding: heat 10–28 °C, cool 18–30 °C, fan 1–8, zone list non-empty and a subset of installed zones.
- Send only changed fields, coalesced into one document.
- Keep one command outstanding at a time. Wait for the ack (3 s timeout), retry up to 3 times, then mark the link degraded and re-read state.
- After an ack, read back with `getzoneinfo`. The command is done when state reflects it.

### 3.6 State push (module → client) · VERIFIED after commands; other triggers VERIFY

The module can send `<myclimate><post>postzoneinfo</post>` followed by the same field set as a `getzoneinfo` response, unprompted [1]. Treat it as a state update.

The client's own commands also use `<post>postzoneinfo</post>`. Direction tells them apart: a `post` *received* from the module is a push.

After our commands: VERIFIED 2026-11-29 (`captures/logs/2026-11-29T01-33-11Z-set.log` and `…01-35-36Z-set.log`). About 1.3 s after the ack, the module pushed its full state (same fields as `getzoneinfo`, including the per-zone `roomTemp`), before answering the read-back `getzoneinfo` we had already sent; that answer came about 1.3 s after the push:

```xml
<myclimate><post>postzoneinfo</post><system>on</system><type>heat</type><zoneList>1,2</zoneList><mode>thermo</mode><setPoint>21</setPoint><roomTemp id="1">22</roomTemp><roomTemp id="2">22</roomTemp></myclimate>
```

Periodic pushes: about once a minute while cooling ran (§4, 4 Dec 2026). Still VERIFY: pushes on Navigator changes, and while the system is off (`myclimate watch` will show them).

### 3.7 Close · KNOWN

```xml
<myclimate><delete>connection</delete></myclimate>
```

Send this before dropping the socket. The community links missing closes to the module's "connection table full" state, which needs a power cycle. VERIFY the effect.

## 4. Quirks reported by the community

- One client at a time; close the phone app first. [1][2]
- Broadcast discovery is missed on many networks, while unicast to the module's IP is answered immediately. [3]
- UniFi device discovery also uses UDP 10001 and may interfere. [5]
- 2.4 GHz only. Some users needed a dedicated SSID or had to move the module to a different access point. [2][6]
- Disconnects after a couple of minutes; a full connection table that needs a power cycle; commands sometimes not acknowledged, so they have to be resent. [2]
- `fanSpeed` is missing in some states, which crashes naive parsers. [2]
- The Navigator's setpoint range is reported as 10–32 °C. [4]
- Setpoints are whole degrees only. [4]
- Factory reset is reported as holding both buttons inside the module. v1 provisioning uses the module's own setup hotspot and the old app; the newer app reportedly failed with v1, and the old cloud API was decommissioned. Avoid resetting a working module. [7][8]

### Seen on Tim's unit, from the bridge's counters and debug log

- **1–2 Dec 2026: weak Wi-Fi.** With a weak signal the module dropped off the network for
  minutes, once for over two hours. On the Mac, `ping` reported "Host is down". Better Wi-Fi
  coverage fixed it. Afterwards, ping replies took 40–350 ms with no loss, which looks like
  power saving on the module.
- **4 Dec 2026, 6 hours after the Wi-Fi fix:** 208 connections. 131 of them got no answer to the
  first handshake request within 15 s.
  - Most of those sessions ended 16.3–16.6 s after the module connected. Inferred from that, not
    seen directly: the discovery response came about 1.4 s after connecting, instead of about
    5 s, and the request that followed went unanswered.
  - Once a session was up it stayed healthy: 431 of 436 polls were answered, and the module
    ended a session 6 times.
- **4 Dec 2026, asking again (debug log, two hours):** 26 connections, none failed. 14 of them
  needed the bridge to ask again, and every one of those was answered on the 4th ask, 14–18 s
  after the module connected. So the module isn't refusing: about half the time it answers
  nothing until roughly 15 s after connecting. VERIFIED. The bridge asks every 4 s for up to 15 s,
  which leaves a second or two to spare; lengthen `handshakeTimeoutMs` if slow starts fail again.
- **4 Dec 2026, pushes (debug log):** with cooling running, the module pushed its full state
  unprompted about once a minute (5:47:33, 5:48:58 and 5:50:06 pm), with no command from the
  bridge in between. VERIFIED while running; while off, VERIFY.
- **4–5 Dec 2026, sessions left alone (`--reconnect-every never`, 16 hours):** 44 connections,
  42 of them ended by the module. It ended each session after 20 minutes (20:00 to 20:12, for
  example 9:30:42–9:50:42, 9:52:38–10:12:50 and 10:19:54–10:40:05). Afterwards it often ignored
  discovery for minutes, once for 7 minutes (209 searches unanswered in 16 hours). When the bridge
  closed the session politely first (the planned reconnect every 200 s, 4 Dec), it was back in
  10–30 s. VERIFIED on this unit. Hence the planned reconnect at 18 minutes (ADR-014).
- **5–6 Dec 2026, with the planned reconnect every 18 minutes (16 hours):** 73 connections, 29
  ended by the module, 143 searches unanswered. The cut-offs came in a spell: three between
  9:40 pm and 2:20 am, then one about every 25 minutes from 2:45 am to 12:05 pm, then none for
  the rest of the afternoon. During the spell the session after each planned reconnect lasted
  only about 2 minutes: the module ended it about 20 minutes after the previous session began,
  so its clock didn't restart with the bridge's polite reconnect. The spells don't follow the
  heating and cooling (off from 9:32 pm to 9:14 am, cooling from 9:14 am). VERIFIED on this unit.
- **6–7 Dec 2026, a ping log from the bridge's Mac (18.6 hours, every 5 s):** each of the 12
  sessions the module ended began with the module itself not answering pings for 30–96 s,
  starting 10–35 s before the bridge saw the session close. The router answered throughout. So
  the module drops off Wi-Fi and rejoins; that ends the session. The 20-minute rhythm of a spell
  counts from when it rejoins, which is why the bridge's own reconnect doesn't reset it (the
  module sits in the roof space, on a mesh network). VERIFIED on this unit. Separately, single
  missed pings, about half of them at 22–24 s past the minute, suggest the module is busy for a
  moment once a minute; they don't affect the session.
- **14–17 Dec 2026, a ping log from the bridge's Mac (every 5 s), 2.4 GHz channel 6:** with the
  module on the main router (−72 dBm) and the router's 2.4 GHz fixed at channel 6 since 12 Dec,
  about 17% of pings went unanswered, flat through the day and night (15–22% in every hour of the
  day). Three quarters of the drops were a single missed ping. The Mac reaches the router through
  a mesh node with a cable back, and its pings to the router missed 3 times in 66 hours, so nearly
  all of the loss is on the main router's 2.4 GHz link to the module. On 12 Dec, on channel 9
  (chosen automatically), the same link lost 2.5%. VERIFIED on this unit.
- **17 Dec 2026, channel 6 to channel 9 at 16:55:** outside cut-offs, unanswered pings fell from
  15.8% in the six hours before to 4.0% in the 5½ hours after, and the once-a-minute misses at
  22–24 s show again. A neighbouring network sits on channel 2. VERIFIED on this unit. Keep the
  router on channel 9.
- **17 Dec 2026, two spells with the ping log and the bridge log:** 5 cut-offs of 2.6–6 minutes
  from 09:00 to 10:51, and 9 of 2.2–6.5 minutes from 17:15 to 20:33. The router answered
  throughout. Each later cut-off began 19:57–20:09 after the module came back from the one before. The
  evening spell began exactly 20 minutes after the module rejoined from the router's Wi-Fi restart
  for the channel change, so a rejoin can start a spell. The bridge's planned reconnect, 18
  minutes after each reconnection, fell 100–118 s before each evening cut-off, but the bridge
  reconnected 5–21 s after the module rejoined, and the time from planned reconnect to cut-off
  shrank by about those seconds (slope −1.01, r −0.87 over 9 rounds). So the cut-off follows
  the module's rejoin, not the planned reconnect; the 100–125 s after each planned reconnect on
  12 Dec was probably the same rhythm seen from the bridge. The evening spell ended when the 20-minute
  mark after its last rejoin passed with one missed ping instead of a cut-off, with none at the
  next three marks; the morning spell ended with a 27 s gap about 20 minutes after its last
  rejoin. The main router's log shows no Wi-Fi restart or Roaming Assistant action at any morning
  cut-off; it logs no associations, so it can't show who ends the connection. Its client list,
  read shortly before 16:49, gave an Access Time of 5 hours 50 minutes, so the module last joined
  shortly before 11:00, after the morning spell. VERIFIED on this unit.
- **17–18 Dec 2026, an overnight spell with the ping log and the bridge log:** 27 cut-offs from
  23:01 to 09:25, lasting 47 s to 5.8 minutes, about 98 minutes off Wi-Fi in all. The router
  answered throughout. Each later cut-off began 19:41–20:07 after the module's previous rejoin, bar
  three where a shorter gap after that rejoin fits instead (19:56–20:06 after it). Over the 32
  clear rounds (23 here, 9 on the 17 Dec evening), the time from rejoin to cut-off had a standard
  deviation of 6 s and the time from the bridge's reconnection to cut-off 21 s, almost all of it
  the bridge's own lag after the rejoin (slope −0.99, r −0.96). The clock appears to follow the
  module's Wi-Fi, not the session: a 41 s ping gap at 23:35 that the session rode through restarted
  it, while a 34 s gap at 00:25 that ended the session didn't. Two cut-offs of only 47–48 s, at the
  20-minute mark, restarted it too, and two other session ends matched ping gaps of only 12 s
  (04:21 and 06:33). Every ping was answered from 22:38 to 22:46, but the bridge's planned
  reconnect ran from 22:41:24 to 22:41:53 and the first cut-off came 19:45 after it, so either the
  reconnect started the clock or the module rejoined during it too quickly for the pings (about a 1
  in 20 chance if it was coincidence); which is UNVERIFIED. The spell ended when the 20-minute mark
  after the 09:24:44 rejoin passed with every ping answered, and the bridge log shows no cut-off in
  the next 5 hours bar one 34 s session end at 13:49 that didn't start a spell. After four cut-offs
  the module dropped again soon after rejoining, and the bridge got back in only 1.3–3.1 minutes
  after it first answered pings; otherwise it was back within 46 s. The rest VERIFIED on this unit.
- **17–18 Dec 2026, channel 9 overnight:** outside cut-offs, unanswered pings were 3.5–5% in each
  hour until midnight, 17–22% from 02:00 to 07:00 and 5% by 09:00, so the evening's 4% didn't
  hold. The Mac's pings to the router missed twice, each with a module miss. Since the change,
  channel 9 averages about 10% against channel 6's 17%. VERIFIED on this unit; what raises the
  loss overnight is UNVERIFIED. Keep the router on channel 9.
- **18–20 Dec 2026, channel 9 holding:** outside cut-offs, 1.7–5.3% of pings went unanswered in
  every hour from 18 Dec 12:00 to 20 Dec 21:00, nights included (3.3% over 19 Dec, 3.7% over
  20 Dec), against 15.8–16.0% a day on channel 6 (15–16 Dec). The small-hours rise of 17–18 Dec
  didn't come back. VERIFIED on this unit.
- **19–20 Dec 2026, spells at low loss:** two short spells on 19 Dec (10:08 and 13:12, two cut-offs
  each) and one on 20 Dec (14:15–17:08: seven cut-offs, the module off for 2.9–6.2 minutes each,
  and one drop of 55 s), plus ten one-off cut-offs from 18 Dec 15:00 to 20 Dec 21:00. Each cut-off
  matched the module not answering pings, for 27 s to 6.2 minutes. On channel 6 at 16% loss, 15–16
  Dec had one short spell (16 Dec 13:29–14:11, three cut-offs); at 3–4% the weekend had three, so
  the spells don't follow the link's packet loss. VERIFIED on this unit.
- **14–20 Dec 2026, how the drops chain (ping log):** 75 drops of about 45 s or more (7 or more
  missed pings), in 32 groups. A long drop starting 19:40–20:20 after an earlier long drop's rejoin
  happened 43 times, against about 0.5 by chance. After a drop of 90 s or more, the module went
  again 19:30–20:30 after rejoining 40 times in 53; after a shorter one, 7 times in 22. VERIFIED
  on this unit.
- **14–20 Dec 2026, what came 20 minutes before a group began:** often a gap of one or two missed
  pings (17 Dec 08:40, 19 Dec 09:48, 20 Dec 13:55); sometimes nothing in the ping log (19 Dec
  12:52, with no planned reconnect then either). Two groups began 20 minutes after a planned
  reconnect with every ping answered (17 Dec 22:41 and 19 Dec 07:44). As 4.7% of the time lies
  within 15 s of 20 minutes after a planned reconnect, chance alone gives about 1.5 of 32: a
  planned reconnect may start the clock now and then, but it isn't what drives the spells.
  UNVERIFIED.
- **14–20 Dec 2026, the bridge's side:** after 80 of the 81 cut-offs, the bridge was back within a
  minute of the module answering pings again (median 12 s, 90th percentile 24 s). VERIFIED on this
  unit.

## 5. Mapping HomeKit actions to commands

The full HomeKit model is in `PLAN.md` §7.

| HomeKit action | postzoneinfo fields |
|---|---|
| Heating → Off | `system=off` (turns everything off) |
| Heating → Heat | `system=on`, `type=heat`, `mode=<last heat mode, default thermo>` |
| Heating → Cool (refrigerated only) | `system=on`, `type=cool`, `mode=thermo` |
| Target temperature | `setPoint=<comfort engine output S>` (heat or cool only) |
| Evaporative Cooler → Active | `system=on`, `type=evap`, `mode=manual`, `fanSpeed=<last, default 4>` |
| Evaporative Cooler → speed | `fanSpeed=<1–8>` (manual 1–7; boost at 8: VERIFY) |
| Zone switch | `zoneList=<new list>`; never empty |
| Heat Boost / Heat Eco | `mode=boost` / `mode=econ` (heat only); both off → `mode=thermo` |

## 6. Open questions for Phase 1

1. ~~What is the full discovery response payload?~~ Answered 2026-11-29 (§3.2).
2. ~~What is the full installation response?~~ Answered 2026-11-29 (§3.3).
3. Does the module push state, and on which events? After our commands, yes (§3.6). About once a minute while cooling ran (§4). Navigator changes? While off?
4. ~~How long does a session last without a `delete`?~~ About 20 minutes on Tim's unit, after which it may ignore discovery for up to 7 minutes (§4, 5 Dec 2026). Still open: does the module accept a new discovery while a session is open?
5. Is port 10002 usable for commands, and is it any better?
6. What is the ack latency distribution? (1.1 s twice so far.) Does it ever return a result other than `ok`?
7. Are there fields for humidity (the RF Navigator has a humidity sensor), faults, burner or compressor running, filters or programs?
8. What happens when someone changes settings on the Navigator mid-session?
9. Are there evap modes beyond `manual` and `boost`? How does fan-only behave on heat versus cool?
10. Can several documents arrive in one TCP segment? Are there terminators, whitespace or an XML declaration?
11. How are non-ASCII zone names encoded?
12. Does the module ignore requests sent before its discovery response, or is it just slow? (Once introduced, it answers installation and getzoneinfo in 1.3–1.9 s.)
13. Why does discovery take so long (6.6–16.4 s on 29 Nov 2026)? Does unicast or broadcast trigger it?
14. Can the two zones' `roomTemp` values ever differ with one Navigator? Watch them with heating running.
15. ~~Why does the module often introduce itself early and then ignore the first request?~~ It answers a repeated request: about half the time nothing is answered until 14–18 s after it connects, then the 4th ask is (§4, 4 Dec 2026). Why it is sometimes that slow is unknown.
16. ~~What makes the module end sessions every 20 minutes in spells of hours?~~ It drops off Wi-Fi for 30–96 s and rejoins: every cut-off in an overnight ping log matched a ping gap (§4, 7 Dec 2026). On 12 Dec, with a mesh node beside the module, each planned reconnect was followed 100–125 s later by a cut-off of 3–4 minutes. With the node back in its usual spot and the module on the main router (−71 dBm), reconnects were clean, and the 8 cut-offs in 8 hours (31–117 s) each matched a ping gap of 26 s or more; shorter gaps, up to 20 s, didn't end the session. On 13 Dec, still on the main router, a spell came back: 25 cut-offs of 1.6–11.8 minutes (101 minutes in all) from 00:58 to 17:34, mostly about every 24 minutes, then 3 of a minute or more in the next 28 hours (bridge log). No ping log ran, so whether they matched Wi-Fi drops is UNVERIFIED. On 17 Dec two spells were logged with pings and the bridge log, and each cut-off matched a ping gap of 2.2–6.5 minutes (§4). Each cut-off began 20 minutes after the module's previous rejoin, so the bridge's planned reconnect, which falls about 2 minutes before each cut-off, isn't the trigger. The evening spell began 20 minutes after a rejoin forced by a router Wi-Fi restart, so a rejoin can start a spell. Moving the 2.4 GHz channel from 6 to 9 cut the background loss from about 16% to 4% that evening (about 10% over the next day, with 17–22% in the small hours) but didn't stop the spells. On 17–18 Dec an overnight spell of 27 cut-offs, logged the same way, confirmed the rhythm over 32 clear rounds and suggested that the clock follows the module's Wi-Fi, not the session (§4). That spell began 20 minutes after a planned reconnect, with no ping gap, so a spell may also start during a planned reconnect. On 19–20 Dec, with 2–5% of pings unanswered an hour on channel 9, three more spells came, so they don't follow the packet loss. Of the 32 groups of long drops from 14 to 20 Dec, two began 20 minutes after a planned reconnect with no ping gap, about what chance gives; most began 20 minutes after a gap of one or two missed pings or nothing visible (§4). Still open: what decides whether a rejoin starts a spell (most gaps of one or two missed pings don't), what ends one (the 17 Dec spells ended when a 20-minute mark passed with a short gap instead of a cut-off, the overnight one with every ping answered), and whether a stronger signal, rather than less interference, means fewer spells. The 20-minute session limit seen on 4–5 Dec with the planned reconnect off may itself have been a spell (UNVERIFIED), so whether the module ends sessions after 20 minutes outside spells is open too.

## 7. v2 module (INTIOT01)

Unknown. Investigate with `REVERSE-ENGINEERING.md` §4. If a LAN API turns up, document it here as a new section with the same structure as §1–§6.

---

## Sources

1. bremor/bonaire_myclimate: https://github.com/bremor/bonaire_myclimate
2. Home Assistant Community thread (pages 1–9): https://community.home-assistant.io/t/bonaire-myclimate-creating-a-custom-integration/195982
3. smaurer3/bonaire_myclimate fork: https://github.com/smaurer3/bonaire_myclimate
4. Community thread, page 3: https://community.home-assistant.io/t/bonaire-myclimate-creating-a-custom-integration/195982?page=3
5. Community thread, page 5: https://community.home-assistant.io/t/bonaire-myclimate-creating-a-custom-integration/195982?page=5
6. Community thread, page 8: https://community.home-assistant.io/t/bonaire-myclimate-creating-a-custom-integration/195982?page=8
7. Community thread, post 135: https://community.home-assistant.io/t/bonaire-myclimate-creating-a-custom-integration/195982/135
8. Bonaire help, old-app setup: https://help.bonaire.com.au/old/ios/getting-started-with-ios.html
