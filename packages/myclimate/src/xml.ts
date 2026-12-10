/**
 * A deliberately small, tolerant XML parser for the module's flat documents.
 * No dependencies; handles declarations, comments, CDATA, attributes and entities.
 */
import type { XmlNode } from './types.js';

export class XmlParseError extends Error {
  override name = 'XmlParseError';
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (match, entity: string) => {
    if (entity.startsWith('#')) {
      const hex = entity[1] === 'x' || entity[1] === 'X';
      const code = hex ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match;
    }
    return NAMED_ENTITIES[entity] ?? match;
  });
}

export function escapeText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// The lookbehind makes a match start only at the beginning of a name. Without it, a long run of
// name characters with no "=" is retried from every position: quadratic (about 3.5 s for 60 KB).
const ATTR_RE = /(?<![\w.:-])([A-Za-z_][\w.:-]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/g;

function parseAttrs(source: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const m of source.matchAll(ATTR_RE)) {
    const value = m[3] ?? m[4] ?? m[5] ?? '';
    attrs[m[1]!] = decodeEntities(value);
  }
  return attrs;
}

/** Deepest element nesting accepted; the module's protocol uses two or three levels. */
const MAX_NESTING = 50;

/** Parse a document and return a synthetic `#document` node whose children are the top-level elements. */
export function parseXml(doc: string): XmlNode {
  const root: XmlNode = { name: '#document', text: '', attrs: {}, children: [] };
  const stack: XmlNode[] = [root];
  const top = (): XmlNode => stack[stack.length - 1]!;
  let i = 0;

  while (i < doc.length) {
    const lt = doc.indexOf('<', i);
    if (lt === -1) {
      top().text += decodeEntities(doc.slice(i));
      break;
    }
    if (lt > i) top().text += decodeEntities(doc.slice(i, lt));

    if (doc.startsWith('<!--', lt)) {
      const end = doc.indexOf('-->', lt + 4);
      if (end === -1) throw new XmlParseError('unterminated comment');
      i = end + 3;
      continue;
    }
    if (doc.startsWith('<![CDATA[', lt)) {
      const end = doc.indexOf(']]>', lt + 9);
      if (end === -1) throw new XmlParseError('unterminated CDATA section');
      top().text += doc.slice(lt + 9, end);
      i = end + 3;
      continue;
    }
    if (doc.startsWith('<?', lt)) {
      const end = doc.indexOf('?>', lt + 2);
      if (end === -1) throw new XmlParseError('unterminated processing instruction');
      i = end + 2;
      continue;
    }
    if (doc.startsWith('<!', lt)) {
      const end = doc.indexOf('>', lt + 2);
      if (end === -1) throw new XmlParseError('unterminated declaration');
      i = end + 1;
      continue;
    }

    const gt = doc.indexOf('>', lt + 1);
    if (gt === -1) throw new XmlParseError('unterminated tag');
    const inner = doc.slice(lt + 1, gt).trim();
    i = gt + 1;

    if (inner.startsWith('/')) {
      const name = inner.slice(1).trim();
      const node = stack.pop();
      if (!node || node === root || node.name !== name) {
        throw new XmlParseError(`mismatched closing tag </${name}>`);
      }
      continue;
    }

    const selfClosing = inner.endsWith('/');
    const body = selfClosing ? inner.slice(0, -1).trim() : inner;
    const m = /^([A-Za-z_][\w.:-]*)([\s\S]*)$/.exec(body);
    if (!m) throw new XmlParseError(`bad tag <${inner}>`);
    const node: XmlNode = { name: m[1]!, text: '', attrs: parseAttrs(m[2] ?? ''), children: [] };
    top().children.push(node);
    if (!selfClosing) {
      // The module's protocol is flat (PROTOCOL.md §3). Refuse deep nesting with a clean error,
      // so an adversarial document cannot grow the stack without bound.
      if (stack.length > MAX_NESTING) throw new XmlParseError('elements nested too deeply');
      stack.push(node);
    }
  }

  if (stack.length !== 1) throw new XmlParseError(`unclosed <${top().name}>`);
  return root;
}
