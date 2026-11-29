import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  Framer,
  ackSucceeded,
  commandFields,
  decodeInstallation,
  decodeMessage,
  decodeModuleInfo,
  decodeZoneInfo,
  encodeMessage,
  isStatePush,
  requests,
} from '../src/codec.js';
import { ProtocolError } from '../src/types.js';
import { decodeEntities, parseXml } from '../src/xml.js';

const fixtureDir = path.join(import.meta.dirname, 'fixtures');
const fixture = (name: string): string =>
  fs.readFileSync(path.join(fixtureDir, name), 'utf8').trim();

describe('xml', () => {
  it('decodes entities', () => {
    expect(decodeEntities('a &amp; b &lt;c&gt; &#65;&#x42; &unknown;')).toBe(
      'a & b <c> AB &unknown;',
    );
  });

  it('skips declarations and comments, keeps CDATA and attributes', () => {
    const tree = parseXml(
      '<?xml version="1.0"?><!-- hi --><a x="1" y=\'2\'><b><![CDATA[<raw>]]></b><c/></a>',
    );
    const a = tree.children[0]!;
    expect(a.attrs).toEqual({ x: '1', y: '2' });
    expect(a.children.map((c) => c.name)).toEqual(['b', 'c']);
    expect(a.children[0]!.text).toBe('<raw>');
  });

  it('rejects mismatched tags', () => {
    expect(() => parseXml('<a><b></a>')).toThrow(/mismatched/);
  });
});

describe('Framer', () => {
  const doc1 = '<myclimate><get>installation</get></myclimate>';
  const doc2 = '<myclimate><response>postzoneinfo</response><result>ok</result></myclimate>';

  it('reassembles a document split across chunks', () => {
    const framer = new Framer();
    expect(framer.push(doc1.slice(0, 7))).toEqual([]);
    expect(framer.push(doc1.slice(7, 20))).toEqual([]);
    expect(framer.push(doc1.slice(20))).toEqual([doc1]);
    expect(framer.pending).toBe(0);
  });

  it('splits several documents in one chunk', () => {
    expect(new Framer().push(doc1 + doc2)).toEqual([doc1, doc2]);
  });

  it('discards garbage between documents and reports it', () => {
    const discarded: string[] = [];
    const framer = new Framer({ onDiscard: (t) => discarded.push(t) });
    expect(framer.push(`junk${doc1}\r\n  ${doc2}tail`)).toEqual([doc1, doc2]);
    expect(discarded).toEqual(['junk', 'tail']);
  });

  it('keeps a partial opening tag at the end of a chunk', () => {
    const framer = new Framer();
    expect(framer.push('noise<mycli')).toEqual([]);
    expect(framer.push('mate><get>getzoneinfo</get></myclimate>')).toEqual([
      '<myclimate><get>getzoneinfo</get></myclimate>',
    ]);
  });

  it('handles an XML declaration before the root', () => {
    expect(new Framer().push(`<?xml version="1.0"?>${doc1}`)).toEqual([doc1]);
  });

  it('drops an unterminated document that grows too large', () => {
    const reasons: string[] = [];
    const framer = new Framer({ maxBufferChars: 50, onDiscard: (_t, r) => reasons.push(r) });
    framer.push(`<myclimate>${'x'.repeat(60)}`);
    expect(reasons).toEqual(['overflow']);
    expect(framer.pending).toBe(0);
  });

  it('decodes UTF-8 split inside a multi-byte character', () => {
    const doc =
      '<myclimate><response>installation</response><zoneName id="1">Café</zoneName></myclimate>';
    const bytes = Buffer.from(doc, 'utf8');
    const cut = bytes.indexOf(0xc3) + 1; // inside "é"
    const framer = new Framer();
    expect(framer.push(bytes.subarray(0, cut))).toEqual([]);
    expect(framer.push(bytes.subarray(cut))).toEqual([doc]);
  });
});

describe('messages', () => {
  it('builds requests exactly as documented', () => {
    expect(requests.discovery('192.0.2.20')).toBe(fixture('discovery-request.xml'));
    expect(requests.installation()).toBe('<myclimate><get>installation</get></myclimate>');
    expect(requests.getZoneInfo()).toBe('<myclimate><get>getzoneinfo</get></myclimate>');
    expect(requests.deleteConnection()).toBe(fixture('delete-connection.xml'));
    expect(
      requests.postZoneInfo({
        setPoint: 21,
        zoneList: ['1', '2'],
        mode: 'thermo',
        type: 'heat',
        system: 'on',
      }),
    ).toBe(
      '<myclimate><post>postzoneinfo</post><system>on</system><type>heat</type><mode>thermo</mode><zoneList>1,2</zoneList><setPoint>21</setPoint></myclimate>',
    );
  });

  it('orders command fields and rounds numbers', () => {
    expect(commandFields({ fanSpeed: 3.6, setPoint: 20.4 })).toEqual([
      ['setPoint', '20'],
      ['fanSpeed', '4'],
    ]);
  });

  it('escapes text when encoding', () => {
    expect(encodeMessage('post', 'x', [['a', '<&>']])).toBe(
      '<myclimate><post>x</post><a>&lt;&amp;&gt;</a></myclimate>',
    );
  });

  it('decodes a getzoneinfo response', () => {
    const msg = decodeMessage(fixture('getzoneinfo-heat.xml'));
    expect(msg.verb).toBe('response');
    expect(msg.name).toBe('getzoneinfo');
    expect(decodeZoneInfo(msg)).toEqual({
      system: 'on',
      type: 'heat',
      mode: 'thermo',
      setPoint: 21,
      roomTemp: 19,
      zoneList: ['1', '2'],
      fanSpeed: 3,
      extra: {},
    });
  });

  it('tolerates a missing fanSpeed and keeps unknown fields', () => {
    const msg = decodeMessage(
      fixture('getzoneinfo-no-fanspeed.xml').replace(
        '</myclimate>',
        '<humidity>48</humidity></myclimate>',
      ),
    );
    const info = decodeZoneInfo(msg);
    expect(info.fanSpeed).toBeUndefined();
    expect(info.system).toBe('off');
    expect(info.extra).toEqual({ humidity: '48' });
  });

  it('recognises a state push', () => {
    const msg = decodeMessage(fixture('postzoneinfo-push.xml'));
    expect(isStatePush(msg)).toBe(true);
    expect(decodeZoneInfo(msg).mode).toBe('boost');
  });

  it('reads acks', () => {
    expect(ackSucceeded(decodeMessage(fixture('postzoneinfo-ack.xml')))).toBe(true);
    expect(
      ackSucceeded(
        decodeMessage(
          '<myclimate><response>postzoneinfo</response><result>error</result></myclimate>',
        ),
      ),
    ).toBe(false);
  });

  it('decodes an installation response, skipping empty appliances', () => {
    const inst = decodeInstallation(decodeMessage(fixture('installation-response.xml')));
    expect(inst.appliances).toEqual([
      { type: 'heat', zones: ['1', '2', '3', '4'] },
      { type: 'evap', zones: ['Common'] },
    ]);
    expect(inst.zoneNames).toEqual({ '1': 'Living', '2': 'Bedrooms' });
  });

  it('accepts other plausible zone-name shapes (format UNVERIFIED)', () => {
    const numbered = decodeInstallation(
      decodeMessage(
        '<myclimate><response>installation</response><zoneName1>Living</zoneName1><zoneName2>Beds</zoneName2><version>2.1</version></myclimate>',
      ),
    );
    expect(numbered.zoneNames).toEqual({ '1': 'Living', '2': 'Beds' });
    expect(numbered.extra).toEqual({ version: '2.1' });
    const nested = decodeInstallation(
      decodeMessage(
        '<myclimate><response>installation</response><zoneNames><zoneName><id>3</id><name>Study</name></zoneName></zoneNames></myclimate>',
      ),
    );
    expect(nested.zoneNames).toEqual({ '3': 'Study' });
  });

  it('flattens nested and repeated fields', () => {
    const msg = decodeMessage(
      '<myclimate><response>x</response><a><b>1</b></a><c>2</c><c>3</c></myclimate>',
    );
    expect(msg.fields).toEqual({ 'a.b': '1', c: '2', 'c#2': '3' });
  });

  it('rejects documents that are not MyClimate messages', () => {
    expect(() => decodeMessage('<other/>')).toThrow(ProtocolError);
    expect(() => decodeMessage('<myclimate><foo>1</foo></myclimate>')).toThrow(/verb/);
    expect(() => decodeMessage('<myclimate><get>x</get>')).toThrow(ProtocolError);
  });

  it('parses every fixture', () => {
    for (const file of fs.readdirSync(fixtureDir).filter((f) => f.endsWith('.xml'))) {
      expect(() => decodeMessage(fixture(file)), file).not.toThrow();
    }
  });
});

describe('discovery response (VERIFIED 2026-11-29, sanitised)', () => {
  it('decodes what the module says about itself', () => {
    const info = decodeModuleInfo(decodeMessage(fixture('discovery-response.xml')));
    expect(info).toEqual({
      ip: '192.0.2.42',
      serial: '000-0000-000000',
      version: '1.2.3',
      port: 10002,
      status: 'router',
      extra: {},
    });
  });

  it('keeps unknown fields and tolerates missing ones', () => {
    const info = decodeModuleInfo(
      decodeMessage('<myclimate><response>discovery</response><mac>x</mac></myclimate>'),
    );
    expect(info).toEqual({ extra: { mac: 'x' } });
  });
});

describe('real documents from the module (VERIFIED 2026-11-29)', () => {
  it('installation: heat and cool on zones 1 and 2, evap listed with no zones, names by id', () => {
    const inst = decodeInstallation(decodeMessage(fixture('installation-two-zone.xml')));
    expect(inst.appliances).toEqual([
      { type: 'heat', zones: ['1', '2'] },
      { type: 'cool', zones: ['1', '2'] },
    ]);
    expect(inst.zoneNames).toEqual({ '1': 'downstairs', '2': 'upstairs' });
    expect(inst.extra).toEqual({});
  });

  it('push after a command: a state update with the new setpoint', () => {
    const msg = decodeMessage(fixture('push-after-command.xml'));
    expect(isStatePush(msg)).toBe(true);
    expect(decodeZoneInfo(msg)).toMatchObject({
      system: 'on',
      setPoint: 21,
      zoneTemps: { '1': 22, '2': 22 },
    });
  });

  it('ack: result ok', () => {
    expect(ackSucceeded(decodeMessage(fixture('postzoneinfo-ack.xml')))).toBe(true);
  });

  it('getzoneinfo: a room temperature per zone, no fan speed in thermo', () => {
    const info = decodeZoneInfo(decodeMessage(fixture('getzoneinfo-per-zone.xml')));
    expect(info).toEqual({
      system: 'off',
      type: 'heat',
      zoneList: ['1', '2'],
      mode: 'thermo',
      setPoint: 20,
      roomTemp: 21,
      zoneTemps: { '1': 21, '2': 21 },
      extra: {},
    });
  });
});
