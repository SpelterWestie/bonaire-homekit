#!/usr/bin/env node
// Wait until this machine has an IPv4 address on the module's network. ops/run-bridge.sh runs it
// before Homebridge, because after a restart (or a power cut that also restarts the router) the Mac
// can start the bridge before Wi-Fi has joined, and the plugin would then announce the wrong address
// to the module.
//
//   node ops/wait-for-lan.mjs <homebridge config.json> [timeout seconds, default 600]
//
// Exits 0 once ready (straight away for the simulator or when no module host is configured), or 1
// after the timeout so launchd starts the job again and it keeps waiting.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';

const toInt = (ip) => ip.split('.').reduce((n, part) => n * 256 + Number(part), 0);
const pad = (n) => String(n).padStart(2, '0');

// Same line format as ops/run-bridge.sh, which sends this to the bridge log.
function say(text) {
  const d = new Date();
  const stamp = `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}, ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  console.log(`[${stamp}] [launcher] ${text}`);
}

/** The interface address on the same subnet as `host`, or the configured `localAddress` once present. */
export function lanAddress(host, localAddress, interfaces = os.networkInterfaces()) {
  for (const [name, infos] of Object.entries(interfaces)) {
    for (const info of infos ?? []) {
      if (info.family !== 'IPv4' || info.internal) continue;
      if (localAddress ? info.address === localAddress : sameSubnet(info, host)) {
        return { name, address: info.address };
      }
    }
  }
  return undefined;
}

function sameSubnet(info, host) {
  const mask = toInt(info.netmask);
  // >>> 0 keeps the bitwise results unsigned so they compare correctly.
  return (toInt(info.address) & mask) >>> 0 === (toInt(host) & mask) >>> 0;
}

function moduleSettings(file) {
  try {
    const config = JSON.parse(fs.readFileSync(file, 'utf8'));
    const platform = (config.platforms ?? []).find((p) => p?.platform === 'BonaireLocal');
    return platform?.module ?? {};
  } catch {
    return {};
  }
}

async function main() {
  const [file, timeoutArg] = process.argv.slice(2);
  if (!file) {
    console.error('usage: node ops/wait-for-lan.mjs <config.json> [timeout seconds]');
    process.exit(2);
  }
  const timeoutMs = Number(timeoutArg ?? 600) * 1000;
  const { host, localAddress } = moduleSettings(file);
  if (!host || !net.isIPv4(host) || host.startsWith('127.')) return;

  const started = Date.now();
  let said = false;
  for (;;) {
    const found = lanAddress(host, localAddress);
    if (found) {
      if (said) {
        const waited = Math.round((Date.now() - started) / 1000);
        say(`network ready after ${waited} s: ${found.name} ${found.address}`);
      }
      return;
    }
    if (!said) {
      say(
        localAddress
          ? `waiting for this Mac to get ${localAddress} (module.localAddress)…`
          : `waiting for this Mac to join the module's network (${host})…`,
      );
      said = true;
    }
    if (Date.now() - started >= timeoutMs) {
      say(`still no address on the module's network after ${timeoutMs / 1000} s`);
      process.exit(1);
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

if (process.argv[1]?.endsWith('wait-for-lan.mjs')) await main();
