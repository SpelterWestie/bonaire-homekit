# Reverse-engineering playbook

How to confirm the v1 protocol on your unit, how to find out whether a v2 module has a usable local interface, and (optionally) how to look at the RF Navigator. The coding agent analyses what you capture; you do anything that touches the real system.

## 0. Ground rules

- **Your equipment, for interoperability.** Observe and document. Don't modify firmware, don't attack Bonaire's cloud or anyone else's accounts, and don't open the heater.
- **One client at a time.** Close the Bonaire app on every phone before a session.
- **Captures are private.** Raw captures go in `captures/` (gitignored). They contain LAN addresses, MAC addresses and possibly account tokens. Only sanitised fixtures get committed.
- **Keep a log.** Write what you did and when in `captures/LOG.md` (for example "20:14:05 raised setpoint on the Navigator to 22"). The agent needs it to make sense of captures.
- **Don't reset a working module** unless you must. Re-provisioning v1 hardware with the current app is reported to fail.

## Toolkit

| Tool | Used for | Install (macOS) |
|---|---|---|
| Wireshark / tshark | Capture and decode | `brew install --cask wireshark` |
| tcpdump | Headless capture on the bridge host | Built in |
| nmap | Open ports on the module | `brew install nmap` |
| socat / nc | Manual UDP/TCP experiments | `brew install socat` |
| dns-sd | Browse mDNS services | Built in |
| Probe CLI | Active protocol client with raw logging (prompt 01) | This repo |
| v2 only: jadx, mitmproxy, nRF Connect, adb | App, cloud and BLE analysis | `brew install jadx mitmproxy android-platform-tools`; nRF Connect from the App Store |
| RF only: RTL-SDR dongle, rtl_433, Universal Radio Hacker, SDR++ | Radio capture and analysis | `brew install rtl_433`; URH and SDR++ from their sites |

## 1. Identify (15 minutes)

1. **Module label:** **TRXCLI02** means v1 (sections 2–3). **INTIOT01** means v2 (sections 2 and 4). [1]
2. **Navigator:** RF (wireless, with its own room and humidity sensor) or wired? Photograph the labels, including any RCM or FCC ID, which helps identify the radio frequency. [2]
3. **Appliances and zones:** read them from the Navigator's menus.
4. Record everything in `captures/LOG.md`.

## 2. Network baseline (v1 and v2)

1. Find the module's IP and MAC in the router's DHCP list. It is ESP32-based, so expect an Espressif vendor prefix. [3]
2. Give it a **DHCP reservation**.
3. Scan it from the bridge host:

   ```bash
   nmap -sT -p- --min-rate 500 <module-ip>     # TCP: v1 may expose little, since it connects out to the client
   sudo nmap -sU -p 10001 <module-ip>          # UDP discovery port
   ```

4. Check the Wi-Fi side: a 2.4 GHz SSID, client isolation off, and broadcast or multicast filtering off ("multicast enhancement", "IoT optimisation" and similar). On UniFi, note that device discovery also uses UDP 10001. [4] Mesh nodes on wireless backhaul are a common place for broadcasts to go missing.
5. Confirm the bridge host is on the module's subnet (`route -n get <module-ip>` on macOS, `ip route get <module-ip>` on Linux).

## 3. v1: verify the protocol on your unit

Most of the protocol is already known (`PROTOCOL.md`). The aim is to confirm it on your hardware, fill the gaps and save fixtures.

### 3.1 Read-only probing

The CLI from prompt 01 provides these commands. Run them from the bridge host or any Mac on the LAN:

```bash
pnpm myclimate discover --host <module-ip>             # unicast first, then broadcast fallback
pnpm myclimate info     --host <module-ip>             # installation response
pnpm myclimate status   --host <module-ip>             # getzoneinfo
pnpm myclimate watch    --host <module-ip> --minutes 30
```

Each command writes a raw transcript to `captures/logs/<timestamp>-<command>.log`, with direction and millisecond timestamps.

While `watch` runs, have someone change things on the Navigator (setpoint, a zone, the mode) and note the times in `captures/LOG.md`. That tells us whether, and how, the module pushes state.

To answer the framing question (PROTOCOL.md §6, Q10), capture the raw segments during a probe session as well:

```bash
sudo tcpdump -i en0 -w captures/probe-$(date +%Y%m%d-%H%M).pcap \
  'udp port 10001 or tcp port 10002 or tcp port 10003'
```

If discovery fails, check that you're on the same subnet, the module is on 2.4 GHz, every phone app is closed, and inbound TCP 10003 is allowed (macOS firewall: allow `node`). Then try `--unicast-only` and `--broadcast-only` to see which works.

### 3.2 Capturing the official app (optional)

Your own probe traffic is already logged. Capture the official app only if you want messages our client doesn't send, such as zone names, programs or error states.

| Option | How | Notes |
|---|---|---|
| A. iPhone via rvictl | Install Xcode, run `rvictl -s <UDID>`, capture on `rvi0` in Wireshark | Apple's documented method [5]. Reported broken on iOS 27 betas in July 2026 [6]; check it on your iOS build. |
| B. Android phone | PCAPdroid (no root), capturing only the My Climate app | Simplest if you have an Android phone. |
| C. Port mirroring | Mirror the access point's uplink on a managed switch | Sees everything, but takes more setting up. |

Wireshark display filter:

```
udp.port == 10001 || tcp.port == 10002 || tcp.port == 10003
```

Exporting streams for the agent:

```bash
tshark -r captures/app.pcapng -Y "tcp.port==10003" -T fields -e tcp.stream | sort -u   # list streams
tshark -r captures/app.pcapng -q -z follow,tcp,ascii,0 > captures/app-stream0.txt    # dump stream 0
tshark -r captures/app.pcapng -q -z follow,udp,ascii,0 > captures/app-udp0.txt       # discovery
```

### 3.3 Controlled writes (with someone watching the Navigator)

Only after read-only probing works. Stay within normal ranges and make one change at a time, about 30 seconds apart:

```bash
pnpm myclimate set --host <module-ip> --live --setpoint 20    # does the Navigator show 20?
pnpm myclimate set --host <module-ip> --live --setpoint 21
pnpm myclimate set --host <module-ip> --live --zones 1        # then restore the original zones
pnpm myclimate set --host <module-ip> --live --mode econ      # heat only; then back to thermo
pnpm myclimate set --host <module-ip> --live --system off     # and on again if it was on
```

For each change, record the ack latency, whether a state push follows, what the Navigator displays, and how long until the heater responds. **Don't test out-of-range values or rapid on/off toggling on a gas heater.**

### 3.4 Session behaviour experiments

1. Leave a session idle. When does the module drop it?
2. Close with `delete connection` versus just dropping the socket. Does the next discovery succeed straight away in both cases?
3. Open the Bonaire app while the probe is connected. What happens to each client?
4. If the module's power point is easy to reach, power-cycle it mid-session. How long until rediscovery succeeds?

### 3.5 Hand over to the agent

Put the logs and exports in `captures/`, update `captures/LOG.md`, and run prompt 02. It updates `PROTOCOL.md` (VERIFIED sections), writes sanitised fixtures and lists any discrepancies.

## 4. v2 (INTIOT01): does a local interface exist?

Goal: decide within a few evenings whether local control is possible. Stop at observation.

### 4.1 Passive network observation

- **DNS.** Use the router's DNS log, or point the module's DHCP DNS at a logging resolver (AdGuard Home or Pi-hole) for a day. List the hostnames it contacts: AWS IoT, Azure IoT, Tuya, a Bonaire domain?
- **Traffic.** Capture at the router or a mirrored port. Note protocols and ports: 443 (HTTPS or WebSocket), 8883 (MQTT over TLS), 1883 (MQTT), or UDP.
- **Local services.**

  ```bash
  nmap -sT -p- <module-ip>
  sudo nmap -sU --top-ports 200 <module-ip>
  dns-sd -B _services._dns-sd._udp              # mDNS service types on the LAN
  ```

  Any open port or advertised service is a candidate local API.
- **Compare paths.** Use the app with the phone on home Wi-Fi, then on mobile data. If it behaves identically on mobile data, control is cloud-mediated, although a local path may still exist alongside it.

### 4.2 Static app analysis (Android APK)

1. Get the APK from your own Android device: `adb shell pm path <package>`, then `adb pull <path>`.
2. Decompile: `jadx -d captures/jadx-out my-climate.apk`
3. Search for base URLs (`https://`), `mqtt`, `aws`, `iot`, `tuya`, `azure`, `websocket`, `DatagramSocket`, `Socket(`, `10001`, `BluetoothGatt`, `UUID.fromString` (BLE characteristics), `local` and `lan`.
4. Map the authentication flow, the device-control endpoints, the payload schemas and any LAN discovery code.

The agent can read the jadx output (prompt 12). Keep it out of git.

### 4.3 Dynamic observation (optional)

- **mitmproxy** as the phone's Wi-Fi proxy. On iOS, install and trust mitmproxy's CA profile. On Android 7 and later, apps ignore user-installed CAs unless they opt in, so use an emulator image you control. If the app pins certificates, stop there; static analysis usually tells you enough.
- **BLE.** Use nRF Connect during provisioning mode to list GATT services and characteristics, then check whether any remain advertised after setup. Some devices keep a BLE control channel.

### 4.4 Decide

| Finding | Path |
|---|---|
| LAN API (HTTP, UDP, TCP or mDNS service) | Implement a v2 codec in `packages/myclimate` behind the same session interface. The rest of the plan is unchanged. |
| BLE control channel | A BLE bridge, either an ESP32 running ESPHome or BLE on the Pi. New ADR. |
| Cloud only | (1) Source a v1 module (TRXCLI02) and use the local protocol, checking availability and compatibility with your Navigator first; (2) an unofficial cloud client on your own account, which is fragile, internet-dependent and carries terms-of-service risk; (3) wait for a community integration. |

Record the decision as ADR-007 in `docs/DECISIONS.md`.

## 5. RF Navigator (optional)

You don't need this for the main plan. Two reasons you might want it: decoding the Navigator's own transmissions as an extra sensor, or having a last-resort control path if the Wi-Fi route fails.

1. **Find the frequency.** Look up the RCM or FCC ID, or watch a waterfall in SDR++ around 433.92 MHz and 915–928 MHz while pressing buttons.
2. **Analyse.** Run `rtl_433 -f <freq> -A` for pulse analysis, or record in URH and demodulate (OOK or FSK). Capture several presses per button.
3. **Look for** fixed versus rolling codes, checksums, identity codes (older Bonaire RF controls used DIP-switch identity codes [7]) and any periodic broadcasts.
4. **Transmitting.** Low-power use of the 433 MHz band is generally covered by the ACMA's LIPD class licence. Check the current limits before transmitting anything, and only do it once you've decided it's needed. It is one-way with no state feedback, so treat it as a last resort.

## 6. Hygiene

- Sanitise before committing: IPs become 192.0.2.x (TEST-NET-1), MACs become 02:00:00:00:00:xx, and account identifiers and tokens are removed.
- Never commit APKs, jadx output or raw pcaps.
- Keep `captures/LOG.md` dated.

---

## Sources

1. Bonaire help, "Select your device version": https://help.bonaire.com.au/select-device.html
2. Bonaire, RF Navigator Controller: https://bonaire.com.au/products/rf-navigator-controller
3. Community thread, page 9 (ESP32 in the module): https://community.home-assistant.io/t/bonaire-myclimate-creating-a-custom-integration/195982?page=9
4. Community thread, page 5 (UniFi discovery on UDP 10001): https://community.home-assistant.io/t/bonaire-myclimate-creating-a-custom-integration/195982?page=5
5. Apple, "Recording a packet trace": https://developer.apple.com/documentation/network/recording-a-packet-trace
6. Apple Developer Forums, rvictl broken on iOS 27 beta 3: https://developer.apple.com/forums/thread/838118
7. Bonaire 3 Speed RF control manual (identity code DIP switches): https://manualmachine.com/bonaire/3speedrf/1496147-user-manual
