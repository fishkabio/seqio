import * as fs from 'fs';
import * as path from 'path';
import { parsePir } from '../../src/pir';

const fixture = (name: string): string => fs.readFileSync(path.join(__dirname, '..', 'fixtures', name), 'utf8');

describe('parsePir', () => {
  it('reads the two-record fixture: id after ";", title, residues without the "*" terminator', () => {
    expect(parsePir(fixture('records.pir'))).toEqual([
      {
        id: 'CRAB_ANAPL',
        description: 'ALPHA CRYSTALLIN B CHAIN.',
        sequence: 'MDITIHNPLIRRPLFSWLAPSRIF',
        molecule: 'protein',
      },
      { id: 'TEST_DNA', description: 'test dna sequence.', sequence: 'ACGTACGTACGT', molecule: 'dna' },
    ]);
  });

  it('is lenient: keeps residues of a truncated record with no "*" and returns [] for empty input', () => {
    expect(parsePir('>P1;X\ntitle\n  ACDEF\n')).toEqual([
      { id: 'X', description: 'title', sequence: 'ACDEF', molecule: 'protein' },
    ]);
    expect(parsePir('')).toEqual([]);
  });

  it('reports the molecule each record declares by its sequence type, and none for XX or a missing code', () => {
    const codes = ['P1', 'F1', 'D1', 'DL', 'DC', 'RL', 'RC', 'N1', 'N3', 'XX', 'Q9', 'dl', 'constructor'];
    const text = [...codes.map(code => `>${code};${code}\nt\nACGU*`), '>bare\nt\nACGU*'].join('\n');
    expect(parsePir(text).map(record => [record.id, record.molecule])).toEqual([
      ['P1', 'protein'],
      ['F1', 'protein'],
      ['D1', 'dna'],
      ['DL', 'dna'],
      ['DC', 'dna'],
      ['RL', 'rna'],
      ['RC', 'rna'],
      ['N1', 'rna'],
      ['N3', 'rna'],
      ['XX', undefined],
      ['Q9', undefined],
      ['dl', 'dna'],
      ['constructor', undefined],
      ['bare', undefined],
    ]);
    // An undeclared record carries no molecule key at all, so records compare cleanly.
    expect(parsePir('>XX;x\nt\nACGT*')).toEqual([{ id: 'x', description: 't', sequence: 'ACGT' }]);
  });
});
