/** Human-readable summaries for the CLI and logs. */
import type { Installation, ZoneInfo } from './types.js';

const zoneLabel = (zone: string, names: Record<string, string> | undefined): string =>
  names?.[zone] ? `${zone} (${names[zone]})` : zone;

export function formatInstallation(inst: Installation): string {
  const lines: string[] = [];
  if (inst.appliances.length === 0)
    lines.push('No appliances reported (every zone list was empty).');
  for (const a of inst.appliances) {
    lines.push(
      `${a.type.padEnd(5)} zones: ${a.zones.map((z) => zoneLabel(z, inst.zoneNames)).join(', ')}`,
    );
  }
  const names = Object.entries(inst.zoneNames);
  if (names.length > 0)
    lines.push(`zone names: ${names.map(([id, n]) => `${id}=${n}`).join(', ')}`);
  const extra = Object.entries(inst.extra);
  if (extra.length > 0)
    lines.push(`other fields: ${extra.map(([k, v]) => `${k}=${v}`).join(', ')}`);
  return lines.join('\n');
}

export function formatZoneInfo(info: ZoneInfo, inst?: Installation): string {
  const dash = '—';
  const lines = [
    `power:      ${info.system ?? dash}`,
    `appliance:  ${info.type ?? dash}${info.mode ? ` (mode ${info.mode})` : ''}`,
    `setpoint:   ${info.setPoint !== undefined ? `${info.setPoint} °C` : dash}`,
    `room temp:  ${info.roomTemp !== undefined ? `${info.roomTemp} °C (Navigator)` : dash}`,
    `zones on:   ${info.zoneList?.length ? info.zoneList.map((z) => zoneLabel(z, inst?.zoneNames)).join(', ') : dash}`,
    `fan speed:  ${info.fanSpeed ?? dash}`,
  ];
  const extra = Object.entries(info.extra);
  if (extra.length > 0) lines.push(`other:      ${extra.map(([k, v]) => `${k}=${v}`).join(', ')}`);
  return lines.join('\n');
}
