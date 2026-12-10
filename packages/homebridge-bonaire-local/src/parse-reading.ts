/**
 * Parse temperature and humidity values sent by the HomePod relay Shortcut. Shortcuts may send a
 * number or text with units, depending on how the step result is passed:
 *   21.5   "21.5"   "21.5°C"   "21,5 °C"   "70.7°F"   "21.5 ℃"   "48%"
 */

const NUMBER_RE = /[-+]?\d+(?:[.,]\d+)?/;

/** Exponent notation ("1e400") is not a reading: the regex would read only the mantissa. */
const EXPONENT_RE = /\d[eE][-+]?\d/;

/** Plausible range for a relay reading, °C. The comfort engine applies its own, narrower bounds. */
const TEMP_MIN_C = -50;
const TEMP_MAX_C = 60;

function toNumber(text: string): number | undefined {
  if (EXPONENT_RE.test(text)) return undefined;
  const m = NUMBER_RE.exec(text);
  if (!m) return undefined;
  const n = Number(m[0].replace(',', '.'));
  return Number.isFinite(n) ? n : undefined;
}

/** Returns °C rounded to 0.1, or undefined when the value can't be understood. */
export function parseTemperature(value: unknown): number | undefined {
  let celsius: number | undefined;
  if (typeof value === 'number') {
    celsius = Number.isFinite(value) ? value : undefined;
  } else if (typeof value === 'string') {
    const text = value.replace(/℃/g, '°C').replace(/℉/g, '°F').trim();
    const n = toNumber(text);
    if (n === undefined) return undefined;
    celsius = /°\s*F\b|\bF$|°F$|\d\s*F\b/i.test(text) ? ((n - 32) * 5) / 9 : n;
  }
  if (celsius === undefined) return undefined;
  if (celsius < TEMP_MIN_C || celsius > TEMP_MAX_C) return undefined;
  return Math.round(celsius * 10) / 10;
}

/** Returns relative humidity in % (0–100), or undefined. */
export function parseHumidity(value: unknown): number | undefined {
  let n: number | undefined;
  if (typeof value === 'number') n = Number.isFinite(value) ? value : undefined;
  else if (typeof value === 'string') n = toNumber(value.trim());
  if (n === undefined) return undefined;
  if (n > 0 && n <= 1 && typeof value === 'number') n *= 100; // a fraction
  if (n < 0 || n > 100) return undefined;
  return Math.round(n);
}
