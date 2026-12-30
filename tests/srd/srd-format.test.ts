import { isSrd, parseSrd } from '../../src/srd';
import { srdBytes, srdPoint, srdXml } from './srd-fixture';

const SAMPLE = srdBytes([srdPoint([11763, 16992, 39978, 14671]), srdPoint([11478, 16728, 40207, 14536])]);

describe('isSrd', () => {
  it('accepts an SRD document', () => {
    expect(isSrd(SAMPLE)).toBe(true);
  });

  it('rejects other content, including an ABIF file', () => {
    expect(isSrd(new TextEncoder().encode('<?xml version="1.0"?><Other />'))).toBe(false);
    expect(isSrd(new Uint8Array([0x41, 0x42, 0x49, 0x46, 0, 101]))).toBe(false);
  });
});

describe('isSrd, by the root element only', () => {
  const sniff = (text: string): boolean => isSrd(new TextEncoder().encode(text));

  it('looks past what may stand before the root', () => {
    expect(sniff('\uFEFF<?xml version="1.0"?>\r\n<!-- a > b -->\n<RawDocument>')).toBe(true);
    expect(sniff('<RawDocument/>')).toBe(true);
  });

  it('is not misled by the name standing somewhere else', () => {
    expect(sniff('ABIF\u0000e <RawDocument xmlns:xsi="x">')).toBe(false);
    expect(sniff('>seq1 <RawDocument>\nACGT')).toBe(false);
    expect(sniff('<!-- <RawDocument> --><Other/>')).toBe(false);
    expect(sniff('<RawDocumentary>')).toBe(false);
    expect(sniff('<!--a--><Other><!--b--><RawDocument/></Other>')).toBe(false);
    // As many comments as there is room for: no time is lost on trying them in every way.
    expect(sniff('<!---->'.repeat(70))).toBe(false);
  });

  it('reads a view into a larger buffer', () => {
    const all = new Uint8Array(SAMPLE.length + 7);
    all.set(SAMPLE, 7);
    expect(isSrd(all.subarray(7))).toBe(true);
    expect(parseSrd(all.subarray(7)).scanCount).toBe(2);
  });
});

describe('parseSrd', () => {
  it('reads the four dye channels per scan, unscaled', () => {
    const doc = parseSrd(SAMPLE);
    expect(doc.scanCount).toBe(2);
    expect(Array.from(doc.channels[0])).toEqual([11763, 11478]);
    expect(Array.from(doc.channels[2])).toEqual([39978, 40207]);
  });

  it('reads per-scan telemetry off the Point attributes', () => {
    const { telemetry } = parseSrd(SAMPLE);
    expect(Array.from(telemetry.voltage ?? [])).toEqual([9893, 9893]);
    expect(Array.from(telemetry.c0 ?? [])).toEqual([1, 1]);
    expect(telemetry.current?.[0]).toBeCloseTo(57.79, 4);
    expect(telemetry.temperature?.[0]).toBeCloseTo(60.5, 4);
    expect(telemetry.temperature1?.[0]).toBeCloseTo(59.3, 4);
    expect(telemetry.temperature2?.[0]).toBeCloseTo(60.1, 4);
  });

  it('keeps the header verbatim with the Data block collapsed', () => {
    const points = [srdPoint([11763, 16992, 39978, 14671]), srdPoint([11478, 16728, 40207, 14536])];
    const source = srdXml(points);
    // Exact equality, not a spot check: everything outside the scan block must survive byte for byte,
    // line endings and indentation included.
    const expected = source.replace(`  <Data>\r\n${points.join('\r\n')}\r\n  </Data>`, '  <Data />');
    expect(parseSrd(new TextEncoder().encode(source)).header).toBe(expected);
  });

  it('reads a document with LF line endings too', () => {
    // The instrument writes CRLF, but a file that travelled through a text-normalizing tool must
    // still open — nothing in the format depends on the flavour of whitespace.
    const lf = srdXml([srdPoint([11763, 16992, 39978, 14671])]).replace(/\r\n/g, '\n');
    const doc = parseSrd(new TextEncoder().encode(lf));
    expect(Array.from(doc.channels[0])).toEqual([11763]);
    expect(doc.fields.get('InstrumentName')).toBe('Нанофор 5');
  });

  it('accepts single-quoted Point attributes', () => {
    const quoted = srdPoint([1, 2, 3, 4], "C0='7' Img='1' t='60.5' U='9893' I='57.79' T1='59.3' T2='60.1'");
    const { telemetry } = parseSrd(srdBytes([quoted]));
    // A regex sweep would skip these and report the series as absent instead of reading them.
    expect(telemetry.c0?.[0]).toBe(7);
    expect(telemetry.voltage?.[0]).toBe(9893);
  });

  it('collects scalar fields, decoding UTF-8 and entities', () => {
    const { fields } = parseSrd(SAMPLE);
    expect(fields.get('SampleName')).toBe('1_1');
    expect(fields.get('InstrumentName')).toBe('Нанофор 5');
    expect(fields.get('GelType')).toBe('ПДМА-6');
    expect(fields.get('ProjectName')).toBe('a & b');
    expect(fields.get('TimeStep')).toBe('250');
    expect(fields.get('Comment')).toBe('');
    // Nested under <Parameters>, and the <string>/<Data> value tags are not fields.
    expect(fields.get('UseMatrix')).toBe('false');
    expect(fields.has('string')).toBe(false);
    expect(fields.has('Data')).toBe(false);
  });

  it('reads dye names in channel order', () => {
    expect(parseSrd(SAMPLE).dyeNames).toEqual(['dR110', 'dR6G', 'dTAMRA', 'dROX']);
  });

  it('exposes the header tree for structures the interface does not name', () => {
    const extra =
      '  <SpectrCalibration>\r\n    <ArrayOfDouble>\r\n      <double>1</double>\r\n' +
      '      <double>0.45</double>\r\n    </ArrayOfDouble>\r\n  </SpectrCalibration>';
    const { root } = parseSrd(srdBytes([srdPoint([1, 2, 3, 4])], extra));
    const calibration = root.children.find(c => c.name === 'SpectrCalibration');
    expect(calibration?.children[0].children.map(d => Number(d.text))).toEqual([1, 0.45]);
  });

  it('is not confused by the Data element nested inside every Point', () => {
    const doc = parseSrd(srdBytes([srdPoint([1, 2, 3, 4]), srdPoint([5, 6, 7, 8]), srdPoint([9, 10, 11, 12])]));
    expect(doc.scanCount).toBe(3);
    expect(Array.from(doc.channels[3])).toEqual([4, 8, 12]);
  });

  it('tolerates a differing attribute order and spacing', () => {
    const odd = srdPoint([1, 2, 3, 4], 'T2="60.1" U = "10501" I="58.5" t="60.0" T1="59.3" Img="1" C0="2"');
    const { telemetry } = parseSrd(srdBytes([odd]));
    expect(telemetry.voltage?.[0]).toBe(10501);
    expect(telemetry.c0?.[0]).toBe(2);
  });

  it('omits a telemetry series the file does not carry at all', () => {
    const noTemp = srdPoint([1, 2, 3, 4], 'C0="1" Img="1" U="9893" I="57.79" T1="59.3" T2="60.1"');
    const { telemetry } = parseSrd(srdBytes([noTemp, noTemp]));
    // Absent rather than an array of zeros pretending to be readings.
    expect(telemetry.temperature).toBeUndefined();
    expect(Array.from(telemetry.voltage ?? [])).toEqual([9893, 9893]);
  });

  describe('rejects malformed input', () => {
    it('a document that is not SRD', () => {
      expect(() => parseSrd(new TextEncoder().encode('<?xml version="1.0"?><Other />'))).toThrow(/Not an SRD file/);
    });

    it('an SRD with no scans', () => {
      const empty = srdXml([]).replace('  <Data>\r\n  </Data>', '  <Data />');
      expect(() => parseSrd(new TextEncoder().encode(empty))).toThrow(/no <Point> elements/);
    });

    it('a Point short of its four values', () => {
      expect(() => parseSrd(srdBytes([srdPoint([1, 2, 3])]))).toThrow(/scan 0: expected <int> but found "<\/Data>/);
    });

    it('a Point with a fifth value', () => {
      expect(() => parseSrd(srdBytes([srdPoint([1, 2, 3, 4, 5])]))).toThrow(/expected <\/Data> but found/);
    });

    it('a comment that hides an <int> where a channel value belongs', () => {
      // A "find the next <int>" scan would read 999 as channel 1; the canonical-shape check rejects it.
      const sneaky = srdPoint([2, 3, 4]).replace('<Data>', '<Data>\r\n        <!-- <int>999</int> -->');
      expect(() => parseSrd(srdBytes([sneaky]))).toThrow(/expected <int> but found "<!-- <int>999/);
    });

    it('scans that are only in a comment, before the real ones or without any', () => {
      const point = srdPoint([9, 9, 9, 9]);
      const commented = `  <!-- <Data>${point}</Data> -->\r\n  <Data>`;
      const both = srdXml([srdPoint([1, 2, 3, 4])]).replace('  <Data>', commented);
      expect(() => parseSrd(new TextEncoder().encode(both))).toThrow(/not in the <Data> block of the document/);
      for (const real of ['', '<Data />', '<Data></Data>']) {
        const none = srdXml([]).replace('  <Data>\r\n  </Data>', `  <!-- <Data>${point}</Data> -->${real}`);
        expect(() => parseSrd(new TextEncoder().encode(none))).toThrow(/not in the <Data> block of the document/);
      }
    });

    it('channel values wrapped in something other than <Data>', () => {
      const wrong = srdPoint([1, 2, 3, 4]).replace('<Data>', '<Other>').replace('</Data>', '</Other>');
      expect(() => parseSrd(srdBytes([wrong]))).toThrow(/expected <Data> but found "<Other>/);
    });

    it('a short Point that would otherwise borrow its neighbour’s value', () => {
      // Three values here, four in the next scan: a bounded read must fail rather than shift silently.
      expect(() => parseSrd(srdBytes([srdPoint([1, 2, 3]), srdPoint([5, 6, 7, 8])]))).toThrow(
        /scan 0: expected <int> but found "<\/Data>/,
      );
    });

    it('a stray <int> between two Points', () => {
      const stray = srdPoint([1, 2, 3, 4]) + '\r\n    <int>999</int>';
      expect(() => parseSrd(srdBytes([stray, srdPoint([5, 6, 7, 8])]))).toThrow(
        /does not close right after its last <Point>/,
      );
    });

    it.each([
      ['empty', ''],
      ['not a number', 'abc'],
      ['fractional', '12.5'],
      ['out of 32-bit range', '99999999999'],
    ])('a channel value that is %s', (_case, text) => {
      const bad = srdPoint([1, 2, 3, 4]).replace('<int>3</int>', `<int>${text}</int>`);
      expect(() => parseSrd(srdBytes([bad]))).toThrow(/scan 0: channel 3/);
    });

    it('a non-numeric Point attribute', () => {
      const bad = srdPoint([1, 2, 3, 4], 'C0="1" Img="1" t="warm" U="9893" I="57.79" T1="59.3" T2="60.1"');
      expect(() => parseSrd(srdBytes([bad]))).toThrow(/attribute t is not a number/);
    });

    it.each([
      ['fractional', 'U="12.5"', /attribute U is not a 32-bit integer/],
      ['out of int32 range', 'U="99999999999"', /attribute U is not a 32-bit integer/],
    ])('an integral attribute that is %s', (_case, attr, message) => {
      const bad = srdPoint([1, 2, 3, 4], `C0="1" Img="1" t="60.5" ${attr} I="57.79" T1="59.3" T2="60.1"`);
      expect(() => parseSrd(srdBytes([bad]))).toThrow(message);
    });

    it('a float attribute too large for 32-bit float', () => {
      const bad = srdPoint([1, 2, 3, 4], 'C0="1" Img="1" t="60.5" U="9893" I="1e100" T1="59.3" T2="60.1"');
      expect(() => parseSrd(srdBytes([bad]))).toThrow(/attribute I is out of 32-bit float range/);
    });

    it('a document whose root is not RawDocument', () => {
      // The sniff only looks for the substring, so a decoy child must not be enough to pass.
      const xml = srdXml([srdPoint([1, 2, 3, 4])])
        .replace('<RawDocument ', '<Other ')
        .replace('  <TimeStep>250</TimeStep>', '  <RawDocumentHint />')
        .replace('</RawDocument>', '</Other>');
      expect(() => parseSrd(new TextEncoder().encode(xml))).toThrow(/root element is <Other>/);
    });

    it('an attribute that disappears midway through the file', () => {
      const full = srdPoint([1, 2, 3, 4]);
      const missing = srdPoint([5, 6, 7, 8], 'C0="1" Img="1" U="9893" I="57.79" T1="59.3" T2="60.1"');
      expect(() => parseSrd(srdBytes([full, missing]))).toThrow(/attribute t is missing but earlier scans have it/);
    });

    it('an attribute that only appears from the second scan on', () => {
      const missing = srdPoint([1, 2, 3, 4], 'C0="1" Img="1" U="9893" I="57.79" T1="59.3" T2="60.1"');
      expect(() => parseSrd(srdBytes([missing, srdPoint([5, 6, 7, 8])]))).toThrow(/attribute t appears only mid-file/);
    });

    it('an attribute with no quoted value', () => {
      const bad = srdPoint([1, 2, 3, 4], 'C0=1 Img="1" t="60.5" U="9893" I="57.79" T1="59.3" T2="60.1"');
      expect(() => parseSrd(srdBytes([bad]))).toThrow(/attribute C0 has no quoted value/);
    });

    it('attributes running together without a separator', () => {
      const bad = srdPoint([1, 2, 3, 4], 'C0="1"Img="2" t="60.5" U="9893" I="57.79" T1="59.3" T2="60.1"');
      expect(() => parseSrd(srdBytes([bad]))).toThrow(/attributes are not separated/);
    });

    it('the same attribute twice', () => {
      const bad = srdPoint([1, 2, 3, 4], 'C0="1" C0="7" Img="1" t="60.5" U="9893" I="57.79" T1="59.3" T2="60.1"');
      expect(() => parseSrd(srdBytes([bad]))).toThrow(/attribute C0 appears twice/);
    });

    it('an element whose name merely starts with "Point"', () => {
      const bogus = srdPoint([1, 2, 3, 4]).replace('<Point ', '<PointBogus ');
      expect(() => parseSrd(srdBytes([bogus]))).toThrow(/no <Point> elements/);
    });

    it('bytes that are not valid UTF-8', () => {
      const valid = srdBytes([srdPoint([1, 2, 3, 4])]);
      const broken = new Uint8Array(valid);
      broken[broken.length - 5] = 0xff; // a byte no UTF-8 sequence can contain
      expect(() => parseSrd(broken)).toThrow(/not valid UTF-8/);
    });

    it('Points that are not directly inside a Data block', () => {
      const xml = srdXml([srdPoint([1, 2, 3, 4])]).replace('  <Data>\r\n', '  <Data>\r\n    <Extra>x</Extra>\r\n');
      expect(() => parseSrd(new TextEncoder().encode(xml))).toThrow(/not directly inside a <Data> block/);
    });

    it('a second Data element after the scans (it must not swallow the gap)', () => {
      const xml = srdXml([srdPoint([1, 2, 3, 4])]).replace(
        '</RawDocument>',
        '  <Extra>keep</Extra>\r\n  <Data>tail</Data>\r\n</RawDocument>',
      );
      const { header, scanCount } = parseSrd(new TextEncoder().encode(xml));
      expect(scanCount).toBe(1);
      // Everything past the scans survives verbatim instead of being cut out with the block.
      expect(header).toContain('<Extra>keep</Extra>');
      expect(header).toContain('<Data>tail</Data>');
    });
  });
});
