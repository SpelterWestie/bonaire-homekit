/**
 * Framing, parsing and serialisation for MyClimate v1 documents (docs/PROTOCOL.md §1, §3).
 */
import { StringDecoder } from 'node:string_decoder';
import {
  type Command,
  type Installation,
  type Message,
  type ModuleInfo,
  type Verb,
  type XmlNode,
  type ZoneInfo,
  ProtocolError,
  VERBS,
} from './types.js';
import { escapeText, parseXml } from './xml.js';

const OPEN_RE = /<myclimate[\s>/]/;
const SELF_CLOSING_RE = /^<myclimate\s*\/>/;
const OPEN_TAG = '<myclimate';
const CLOSE_TAG = '</myclimate>';

export interface FramerOptions {
  /** Drop the buffer if a document grows beyond this without closing. Default 64 KiB. */
  maxBufferChars?: number;
  /** Called with non-whitespace text that isn't part of any document. */
  onDiscard?: (text: string, reason: 'garbage' | 'overflow') => void;
}

/**
 * Turns an arbitrary stream of TCP chunks into complete `<myclimate>…</myclimate>` documents.
 * Handles documents split across chunks, several documents per chunk, and junk between them.
 * Framing on the real module is still VERIFY (PROTOCOL.md §6 Q10), so be tolerant.
 */
export class Framer {
  private buffer = '';
  private readonly decoder = new StringDecoder('utf8');
  private readonly maxBufferChars: number;

  constructor(private readonly options: FramerOptions = {}) {
    this.maxBufferChars = options.maxBufferChars ?? 64 * 1024;
  }

  push(chunk: Buffer | string): string[] {
    this.buffer += typeof chunk === 'string' ? chunk : this.decoder.write(chunk);
    const documents: string[] = [];

    for (;;) {
      const start = this.buffer.search(OPEN_RE);
      if (start === -1) {
        // Keep a possible partial "<myclimate" at the end; discard the rest.
        const lastLt = this.buffer.lastIndexOf('<');
        const tail = lastLt === -1 ? '' : this.buffer.slice(lastLt);
        if (tail && tail.length <= OPEN_TAG.length && OPEN_TAG.startsWith(tail)) {
          this.discard(this.buffer.slice(0, lastLt), 'garbage');
          this.buffer = tail;
        } else {
          this.discard(this.buffer, 'garbage');
          this.buffer = '';
        }
        break;
      }
      if (start > 0) {
        this.discard(this.buffer.slice(0, start), 'garbage');
        this.buffer = this.buffer.slice(start);
      }

      const selfClosing = SELF_CLOSING_RE.exec(this.buffer);
      if (selfClosing) {
        documents.push(selfClosing[0]);
        this.buffer = this.buffer.slice(selfClosing[0].length);
        continue;
      }

      const end = this.buffer.indexOf(CLOSE_TAG);
      // A second open tag before the close means the first document never finished: drop its
      // text and keep the one that starts at the second open tag.
      const nestedAt = this.buffer.slice(1, end === -1 ? undefined : end).search(OPEN_RE);
      if (nestedAt !== -1) {
        const cut = nestedAt + 1;
        this.discard(this.buffer.slice(0, cut), 'garbage');
        this.buffer = this.buffer.slice(cut);
        continue;
      }
      if (end === -1) {
        if (this.buffer.length > this.maxBufferChars) {
          this.discard(this.buffer, 'overflow');
          this.buffer = '';
        }
        break;
      }
      const docEnd = end + CLOSE_TAG.length;
      documents.push(this.buffer.slice(0, docEnd));
      this.buffer = this.buffer.slice(docEnd);
    }
    return documents;
  }

  /** Characters held back waiting for the rest of a document. */
  get pending(): number {
    return this.buffer.length;
  }

  reset(): void {
    this.buffer = '';
  }

  private discard(text: string, reason: 'garbage' | 'overflow'): void {
    if (text.trim().length > 0) this.options.onDiscard?.(text, reason);
  }
}

function addField(fields: Record<string, string>, key: string, value: string): void {
  if (!(key in fields)) {
    fields[key] = value;
    return;
  }
  let n = 2;
  while (`${key}#${n}` in fields) n++;
  fields[`${key}#${n}`] = value;
}

function flatten(node: XmlNode, prefix: string, fields: Record<string, string>): void {
  if (node.children.length === 0) {
    addField(fields, prefix, node.text.trim());
    return;
  }
  for (const child of node.children) flatten(child, `${prefix}.${child.name}`, fields);
}

/** Parse one document. Throws ProtocolError for anything that isn't a MyClimate message. */
export function decodeMessage(doc: string): Message {
  let tree: XmlNode;
  try {
    tree = parseXml(doc);
  } catch (err) {
    throw new ProtocolError(`unparseable document: ${(err as Error).message}`);
  }
  const root = tree.children.find((n) => n.name === 'myclimate');
  if (!root) throw new ProtocolError('missing <myclimate> root element');

  let verb: Verb | undefined;
  let name = '';
  const fields: Record<string, string> = {};
  for (const node of root.children) {
    if (verb === undefined && VERBS.has(node.name)) {
      verb = node.name as Verb;
      name = node.text.trim();
      continue;
    }
    flatten(node, node.name, fields);
  }
  if (verb === undefined)
    throw new ProtocolError('missing verb element (get/post/response/delete)');
  return { verb, name, fields, nodes: root.children, raw: doc };
}

/** Serialise a message. Field order is preserved as given. */
export function encodeMessage(
  verb: Verb,
  name: string,
  fields: ReadonlyArray<readonly [string, string]> = [],
): string {
  const body = fields.map(([k, v]) => `<${k}>${escapeText(v)}</${k}>`).join('');
  return `<myclimate><${verb}>${escapeText(name)}</${verb}>${body}</myclimate>`;
}

/** Fields of a postzoneinfo command in a stable order. */
export function commandFields(cmd: Command): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  if (cmd.system !== undefined) out.push(['system', cmd.system]);
  if (cmd.type !== undefined) out.push(['type', cmd.type]);
  if (cmd.mode !== undefined) out.push(['mode', cmd.mode]);
  if (cmd.zoneList !== undefined) out.push(['zoneList', cmd.zoneList.join(',')]);
  if (cmd.setPoint !== undefined) out.push(['setPoint', String(Math.round(cmd.setPoint))]);
  if (cmd.fanSpeed !== undefined) out.push(['fanSpeed', String(Math.round(cmd.fanSpeed))]);
  return out;
}

/** Request builders (PROTOCOL.md §3). */
export const requests = {
  /** platform/version mimic the Android app; keep them (PROTOCOL.md §3.1). */
  discovery: (clientIp: string): string =>
    encodeMessage('get', 'discovery', [
      ['ip', clientIp],
      ['platform', 'android'],
      ['version', '1.0.0'],
    ]),
  installation: (): string => encodeMessage('get', 'installation'),
  getZoneInfo: (): string => encodeMessage('get', 'getzoneinfo'),
  postZoneInfo: (cmd: Command): string => encodeMessage('post', 'postzoneinfo', commandFields(cmd)),
  deleteConnection: (): string => encodeMessage('delete', 'connection'),
};

function parseNumber(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (trimmed === '') return undefined;
  const n = Number(trimmed.replace(',', '.'));
  return Number.isFinite(n) ? n : undefined;
}

function splitList(value: string | undefined): string[] {
  if (value === undefined) return [];
  return value
    .split(',')
    .map((z) => z.trim())
    .filter((z) => z.length > 0);
}

const ZONE_INFO_KEYS = new Set([
  'system',
  'type',
  'mode',
  'setPoint',
  'roomTemp',
  'zoneList',
  'fanSpeed',
]);

/** Decode a getzoneinfo response or a postzoneinfo push. Every field is optional (PROTOCOL.md §3.4). */
export function decodeZoneInfo(msg: Message): ZoneInfo {
  const f = msg.fields;
  const info: ZoneInfo = { extra: {} };
  if (f.system === 'on' || f.system === 'off') info.system = f.system;
  else if (f.system !== undefined) info.extra.system = f.system;
  if (f.type !== undefined && f.type.trim() !== '') info.type = f.type.trim();
  if (f.mode !== undefined && f.mode.trim() !== '') info.mode = f.mode.trim();
  const setPoint = parseNumber(f.setPoint);
  if (setPoint !== undefined) info.setPoint = setPoint;
  const roomTemp = parseNumber(f.roomTemp);
  if (roomTemp !== undefined) info.roomTemp = roomTemp;
  // Per-zone readings: <roomTemp id="1">21</roomTemp><roomTemp id="2">21</roomTemp>
  const zoneTemps: Record<string, number> = {};
  for (const node of msg.nodes) {
    if (node.name !== 'roomTemp' || node.attrs.id === undefined) continue;
    const t = parseNumber(node.text);
    if (t !== undefined) zoneTemps[node.attrs.id.trim()] = t;
  }
  const perZone = Object.keys(zoneTemps).length > 0;
  if (perZone) info.zoneTemps = zoneTemps;
  if (f.zoneList !== undefined) info.zoneList = splitList(f.zoneList);
  const fanSpeed = parseNumber(f.fanSpeed);
  if (fanSpeed !== undefined) info.fanSpeed = fanSpeed;
  for (const [k, v] of Object.entries(f)) {
    if (ZONE_INFO_KEYS.has(k) || k === 'result') continue;
    if (perZone && /^roomTemp#\d+$/.test(k)) continue; // already in zoneTemps
    info.extra[k] = v;
  }
  return info;
}

/**
 * Decode an installation response (PROTOCOL.md §3.3). Zone-name format is UNVERIFIED, so this
 * accepts several plausible shapes and keeps anything unrecognised in `extra`.
 */
export function decodeInstallation(msg: Message): Installation {
  const appliances: Installation['appliances'] = [];
  const zoneNames: Record<string, string> = {};
  const extra: Record<string, string> = {};
  let ordinal = 0;

  const takeZoneName = (node: XmlNode): boolean => {
    const numbered = /^zone_?name_?(\w+)$/i.exec(node.name);
    const isZoneName = /^zone_?name$/i.test(node.name);
    if (!numbered && !isZoneName) return false;
    if (node.children.length > 0) {
      // e.g. <zoneName><id>1</id><name>Living</name></zoneName>
      const id = node.children.find((c) => /^(id|zone|number)$/i.test(c.name))?.text.trim();
      const label = node.children.find((c) => /^(name|label)$/i.test(c.name))?.text.trim();
      if (id && label) {
        zoneNames[id] = label;
        return true;
      }
      return false;
    }
    const text = node.text.trim();
    if (numbered && numbered[1]) {
      zoneNames[numbered[1]] = text;
      return true;
    }
    const id = node.attrs.id ?? node.attrs.zone ?? node.attrs.number;
    zoneNames[id ?? String(++ordinal)] = text;
    return true;
  };

  for (const node of msg.nodes) {
    if (node.name === msg.verb) continue;
    if (node.name === 'appliance') {
      const type = node.children.find((c) => c.name === 'type')?.text.trim() ?? '';
      const zones = splitList(node.children.find((c) => c.name === 'zoneList')?.text);
      if (type && zones.length > 0) appliances.push({ type, zones });
      continue;
    }
    if (takeZoneName(node)) continue;
    if (/^zone_?names$/i.test(node.name) && node.children.length > 0) {
      let handled = false;
      for (const child of node.children) handled = takeZoneName(child) || handled;
      if (handled) continue;
    }
    const sub: Record<string, string> = {};
    flatten(node, node.name, sub);
    Object.assign(extra, sub);
  }
  return { appliances, zoneNames, extra };
}

const MODULE_INFO_KEYS = new Set(['ip', 'serial', 'version', 'port', 'status']);

/** Decode the module's `<response>discovery</response>` (PROTOCOL.md §3.2). */
export function decodeModuleInfo(msg: Message): ModuleInfo {
  const f = msg.fields;
  const info: ModuleInfo = { extra: {} };
  if (f.ip?.trim()) info.ip = f.ip.trim();
  if (f.serial?.trim()) info.serial = f.serial.trim();
  if (f.version?.trim()) info.version = f.version.trim();
  const port = parseNumber(f.port);
  if (port !== undefined && Number.isInteger(port)) info.port = port;
  if (f.status?.trim()) info.status = f.status.trim();
  for (const [k, v] of Object.entries(f)) {
    if (!MODULE_INFO_KEYS.has(k)) info.extra[k] = v;
  }
  return info;
}

export function isResponse(msg: Message, name: string): boolean {
  return msg.verb === 'response' && msg.name === name;
}

/** A state push from the module: `<post>postzoneinfo</post>` received (PROTOCOL.md §3.6). */
export function isStatePush(msg: Message): boolean {
  return msg.verb === 'post' && msg.name === 'postzoneinfo';
}

/** True when a postzoneinfo ack reports success. A missing result is treated as success but flagged by callers. */
export function ackSucceeded(msg: Message): boolean {
  const result = msg.fields.result;
  return result === undefined || result.trim().toLowerCase() === 'ok';
}
