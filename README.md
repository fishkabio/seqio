# @fishka/seqio

Part of [fishka.bio](https://fishka.bio) — free browser-based bioinformatics tools.

Browser- and Node-compatible sequencing file I/O.

Current API:

- **ABIF** (`.ab1` / `.abi`) parser, typed chromatogram view, raw reader/writer,
  and mutation helpers.
- **FASTA / FASTQ / .qual** text writers with Phred+33 quality encoding.
- **Clustal / PHYLIP** alignment writers (`formatClustal`, `formatPhylip`): rows padded to a
  rectangle, names made one token, what is written reads back.
- **Phylogenetic trees**: Newick reader and writer, and the trees of a NEXUS
  file (`TRANSLATE` applied). Trees come back as plain nested data.

Planned: SCF and FASTA/FASTQ readers.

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
  `getChannelMap()`, `getSamplingRate()`
- `setSequence()`, `setConfidences()`, `setPositions()`,
  `setAveragePeakSpacing()`, `ensureRawDataChannels()`
- `formatFasta()`, `formatFastq()`, `formatQual()`, `hasUsableQuality()`
- `formatClustal()`, `formatPhylip()`
- `parsePir()` and the alignment readers (`parseClustal()`, `parseStockholm()`, `parsePhylip()`,
  `parseNexus()`, `parseMsf()`, `parseMega()`) return `SeqRecord`s; `molecule` is what the file
  declares the residues to be (PIR sequence type, NEXUS `DATATYPE`, MSF `Type:`, MEGA `DataType=`),
  never a guess from the letters
- `parseNewick()`, `formatNewick()`, `parseNexusTrees()`, `TreeParseError`

The library uses `Uint8Array` and `DataView`, with no Node `Buffer` dependency.
ABIF writing is meaning-lossless rather than byte-for-byte layout preserving:
unknown entries are kept, but payloads may be repacked and padding normalized.

## License

MIT
