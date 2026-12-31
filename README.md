# @fishka/seqio

Part of [fishka.bio](https://fishka.bio) — free browser-based bioinformatics tools.

Browser- and Node-compatible sequencing file I/O.

Current API:

- **ABIF** (`.ab1` / `.abi`) parser, typed chromatogram view, raw reader/writer,
  and mutation helpers. **SCF** traces are read for their called sequence, or converted
  to ABIF with their signal.
- **SRD**, the raw data of the Nanofor-05 sequencer: read as recorded or with the dyes
  separated by the matrix of the file, and converted to ABIF.
- **FASTA / FASTQ / .qual**: readers, and text writers with Phred+33 quality encoding.
- **GenBank / GenPept**: the whole record as data — `LOCUS`, metadata, references and the
  feature table with every location parsed and resolved to coordinates — or just the sequences.
- **EMBL** flat files: the sequences, and the feature table in the same shape as GenBank's.
- **UniProtKB/Swiss-Prot** flat files, read for their sequences.
- **Alignments**: Clustal, Stockholm, PHYLIP, NEXUS, MSF, MEGA and PIR readers; Clustal and
  PHYLIP writers (`formatClustal`, `formatPhylip`): rows padded to a rectangle, names made one
  token, what is written reads back.
- **SAM / BAM**: the sequences, or the whole alignments with the place, CIGAR and
  qualities of every read.
- **GFA, GFF3, PDB, ACE**, read for the sequences they carry.
- **Phylogenetic trees**: Newick reader and writer, and the trees of a NEXUS
  file (`TRANSLATE` applied). Trees come back as plain nested data.
- **Format detection** by content, never by file extension (`detectFormat`).
- **Gzip**: `gunzip` unpacks a `.gz`, a BAM or a `bgzip` file — every member of it, checksums
  verified. The parsers take unpacked bytes, so call it first.

## Install

```sh
npm install @fishka/seqio
```

## ABIF

Use `parseAbif()` when you want a ready-to-render chromatogram, base calls, and
metadata from an `.ab1` file.

```ts
import { parseAbif } from '@fishka/seqio/abif';

const result = parseAbif(uint8ArrayOrArrayBuffer, 'sample.ab1');

result.baseCalls?.sequence; // preferred called sequence, upper-cased
result.baseCalls?.confidences; // PCON quality scores
result.baseCalls?.positions; // PLOC peak positions
result.baseCallVariants; // all PBAS/PCON/PLOC versions found
result.chromatogram.data9To12.A; // A trace mapped through FWO_
result.metadata.sampleName;
```

Use `readAbif()` / `writeAbif()` when you need entry-level access or want to
preserve unknown vendor tags during a round trip.

```ts
import { readAbif, writeAbif, findEntry, upsertEntry } from '@fishka/seqio/abif';
import { setAveragePeakSpacing, setConfidences, setPositions, setSequence } from '@fishka/seqio/abif';

const file = readAbif(bytes);

findEntry(file, 'SMPL', 1);
const commentPayload = new TextEncoder().encode('basecalled');
upsertEntry(file, 'CMNT', 1, commentPayload, {
  elementType: 2,
  elementSize: 1,
  elementCount: commentPayload.byteLength,
});

setSequence(file, 'ACGT...');
setConfidences(file, [40, 38, 41]);
setPositions(file, [13, 25, 38]);
setAveragePeakSpacing(file, 12.5, 'my-basecaller');

const out = writeAbif(file);
```

## SRD

The raw file of a Nanofor-05 capillary sequencer: four channels as the detector saw them, in
which the dyes are still mixed, with the matrix that separates them and the readings of the run.

```ts
import { convertSrdToAbif, isSrd } from '@fishka/seqio';

if (isSrd(bytes)) {
  // As recorded: the exact channels, the header and the telemetry go along in tags of their own.
  const recorded = convertSrdToAbif(bytes);
  // Dyes separated by the matrix of the file, background taken off: what a basecaller needs.
  const ready = convertSrdToAbif(bytes, { reconstruct: true });
}
```

The result is an ordinary ABIF file without letters. `SrdP1` in it says what was done: with no
usable matrix the dyes stay mixed, and the label says so. `separateDyes(file)` does later what was
not asked for at once.

Damaged XML or damaged scans throw: numbers read around damage would be a wrong signal with
nothing to show for it. A date that does not exist or an empty setting is left out.

## FASTA / FASTQ / .qual

```ts
import { formatFasta, formatFastq, formatQual, hasUsableQuality } from '@fishka/seqio';

const record = { id: 'sample.ab1', sequence, qualities };

formatFasta(record); // wrapped at 60 residues by default
formatFasta(record, { lineWidth: 0 }); // single sequence line

if (hasUsableQuality(qualities)) {
  formatFastq(record); // Phred+33, scores clamped to [0, 93]
  formatQual(record);
}
```

`parseFastq()`, `parseSam()`, `parseBam()` and `parseScf()` give `qualities` with every read that has them. A read
that SAM or BAM stores turned to face the reference is marked `reverseStrand: true`: to write what was sequenced,
take the reverse complement of `sequence` and the `qualities` backwards.

## GenBank

Use `parseGenbank()` when all you want is the sequences, and `parseGenbankDocument()` for the
record as a whole. A file may hold several records: both return one entry per record.

```ts
import { parseGenbank, parseGenbankDocument, resolveGenbankLocation } from '@fishka/seqio';

parseGenbank(text); // [{ id: 'J01749.1', description: 'Cloning vector pBR322…', sequence: 'ttctcatgt…' }]

const [record] = parseGenbankDocument(text);

record.locus.topology; // 'circular'
record.locus.moleculeType; // 'DNA'
record.definition;
record.sequence; // ORIGIN, with numbers and blanks removed

for (const feature of record.features) {
  feature.key; // 'CDS'
  feature.locationText; // '86..1276', as written
  feature.qualifiers; // [{ name: 'gene', value: 'tet', quoted: true, … }, …], in the order of the file

  // 0-based half-open segments in reading order, with strand; a range across the origin of a
  // circular molecule comes back as two segments.
  const resolved = resolveGenbankLocation(feature.location, {
    length: record.sequence.length,
    topology: record.locus.topology,
  });
  resolved.segments;
}

record.diagnostics; // what the reader had to forgive, with the line it was on
```

Every feature and location keeps the span of the source text it came from, so a viewer can
show the line a feature was read from. A location that cannot be placed on this molecule (a
remote accession, an expression that does not parse) is kept as written and resolves to
`unresolved`, never to a guess.
`parseGenbankDocument(text, { references: false, sections: false })` skips the parts a caller
does not need.

## Format detection

```ts
import { detectFormat } from '@fishka/seqio';

detectFormat(bytes); // 'abif' | 'fasta' | 'genbank' | 'clustal' | 'bam' | … | 'unknown'
```

The format is told from the first bytes of the content: a magic number where the format has
one, the leading line otherwise. The file name is never asked.

## Trees

```ts
import { formatNewick, parseNewick, parseNexusTrees, TreeParseError } from '@fishka/seqio';

const [tree] = parseNewick('((A:0.1,B:0.2)95:0.3,C:0.4);');

tree.root.children[0].name; // "95" — an internal label stays text, support value or not
tree.root.children[0].children[0]; // { name: 'A', length: 0.1, children: [] }

parseNexusTrees(nexusText); // every TREE of every TREES block, leaves named through TRANSLATE
formatNewick(tree); // "((A:0.1,B:0.2)95:0.3,C:0.4);\n"
```

Labels are kept verbatim: an underscore in an unquoted label stays an underscore,
so a leaf still matches the alignment row it was built from. `[...]` comments are
kept as text — on the node (`comments`) or on its branch (`branchComments`),
depending on the side of the `:` they were written on — which is where BEAST,
FigTree and MrBayes keep their annotations.

The readers forgive what can be read only one way (line breaks anywhere, a missing
final `;`, double-quoted labels, `NaN` lengths, a comment in the middle of an unquoted
label — `Homo_sapiens[9606].1` is the label `Homo_sapiens.1`), but not a damaged tree shape:
unmatched parentheses or a file that ends inside a tree throw a `TreeParseError`
with the line and column, carrying the trees read before the damage in
`completedTrees`.

## API

- `parseAbif(input, fileName?)`
- `readAbif(bytes)`, `writeAbif(file)`, `findEntry()`, `findEntries()`,
  `upsertEntry()`
- `getSequence()`, `getConfidences()`, `getPositions()`, `getDataChannel()`,
  `getChannelMap()`, `getSamplingRate()`, `getReverseComplemented()`
- `cropAbif()`, `unreverseAbif()` — a part of a read; a read saved as its reverse complement laid back the way it
  was recorded
- `setSequence()`, `setConfidences()`, `setPositions()`,
  `setAveragePeakSpacing()`, `ensureRawDataChannels()`
- `isSrd()`, `parseSrd()`, `convertSrdToAbif()`; `canSeparateDyes()`, `separateDyes()` for a file converted as recorded
- `isScf()`, `parseScf()`, `convertScfToAbif()`
- `parseFasta()`, `parseFastq()`, `formatFasta()`, `formatFastq()`, `formatQual()`,
  `hasUsableQuality()`
- `parseGenbank()`, `parseGenbankDocument()`, `parseGenbankLocation()`, `resolveGenbankLocation()`
- `parseEmbl()`, `parseEmblDocument()`, `parseSwissprot()`
- `parseSamAlignments()`, `parseBamAlignments()`, `SAM_FLAGS`
- `parseSam()`, `parseBam()`, `parseGfa()`, `parseGff()`, `parsePdb()`, `parseAce()`
- `detectFormat()`
- `isGzip()`, `gunzip()` (throws `GzipError` for a damaged file), `gunzipHead()` for the first bytes only
- `formatClustal()`, `formatPhylip()`
- `parsePir()` and the alignment readers (`parseClustal()`, `parseStockholm()`, `parsePhylip()`,
  `parseNexus()`, `parseMsf()`, `parseMega()`) return `SeqRecord`s; `molecule` is what the file
  declares the residues to be (PIR sequence type, NEXUS `DATATYPE`, MSF `Type:`, MEGA `DataType=`),
  never a guess from the letters. `parseGenbank()` sets it to `protein` for a GenPept record (a LOCUS
  in `aa`), and `parseSwissprot()` for every record
- `parseNewick()`, `formatNewick()`, `parseNexusTrees()`, `TreeParseError`

The library uses `Uint8Array` and `DataView`, with no Node `Buffer` dependency.
ABIF writing is meaning-lossless rather than byte-for-byte layout preserving:
unknown entries are kept, but payloads may be repacked and padding normalized.

## License

MIT
