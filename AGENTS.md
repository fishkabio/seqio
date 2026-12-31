# AGENTS.md

`@fishka/seqio` is a TypeScript library that parses and writes bioinformatics
sequencing file formats. ABIF (`.ab1` / `.abi`) reading/writing and FASTA/FASTQ/.qual
reading and text writers are implemented today, plus content-based format detection
(`detectFormat`), and SCF traces are read and converted to ABIF. The library is browser- and Node-compatible (uses
`Uint8Array` + `DataView`, no Node `Buffer` dependency) and ships dual ESM +
CJS builds with type declarations.

# Project structure

```
├── src/abif/           ABIF reader/writer + typed view + high-level parser
├── src/srd/            Nanofor-05 .srd raw data: reader, dye separation, conversion to ABIF
├── src/scf/            Staden .scf traces: letters, signal, conversion to ABIF
├── src/fastx/          FASTA / FASTQ / .qual reader + text writers (Phred+33)
├── src/tree/           Phylogenetic trees: Newick reader/writer, NEXUS TREES reader
├── src/gzip/           Gzip/BGZF unpacking: all members, checksums verified, no dependency
├── src/detect.ts       Content-based file-format detection (detectFormat)
├── tests/              Vitest unit tests + .ab1 fixtures
├── dist/               Build output (ESM + CJS), generated, gitignored
├── index.ts            Root re-export of src/
├── tsconfig.json       Shared base + tsconfig.{esm,cjs}.json for dual build
└── vitest.config.mts
```

Layered design (convention for every binary format — ABIF today, SCF later):

- **Raw layer** — one `<format>-format.ts` per format (e.g. `src/abif/abif-format.ts`):
  the byte↔struct codec (`read<Format>`/`write<Format>`), the lossless container
  model, and generic entry primitives (`findEntry`/`upsertEntry`). Zero format-domain
  semantics — it knows how the container is laid out on disk, not what any tag means.
  - For ABIF specifically: `readAbif`→`writeAbif` round-trips byte-identical for any
    plain (non-MacBinary) file when nothing is changed. A MacBinary-wrapped input
    reads correctly but `writeAbif` always emits unwrapped plain ABIF — a deliberate
    normalization (MacBinary is a pre-OSX transport artifact nothing today needs back),
    not a fidelity gap.
- **Domain layer** — everything else for that format, built only through the raw
  layer's primitives (never touches bytes/offsets directly):
  - `view.ts` — typed getters: `getDataChannel`, `getSequence`, ...
  - `setters.ts` — mutation helpers for basecallers.
  - `parser.ts` — high-level `parseAbif()` read-only convenience wrapper (metadata +
    decoded entries) over `view.ts`.
  - `<format>-op-<verb>.ts` — one file per task-specific operation (e.g. `abif-op-crop.ts`).

Text formats with no on-disk container/offset model (FASTA/FASTQ/.qual: `src/fastx/`)
have no separate raw layer, but still follow the `<family>-format.ts` codec naming:
`src/fastx/fastx-format.ts` holds both the readers (`parseFasta`/`parseFastq`) and the
writers (`formatFasta`/`formatFastq`/`formatQual`), with record types in
`src/fastx/types.ts`. Parsing keeps the **data only** (residues, per-base Phred); it does
not preserve line wrapping or newline style — cosmetic formatting the writers re-impose,
which may become optional metadata later.

Format detection (`src/detect.ts`, `detectFormat`) is cross-format and content-based: it
sniffs the bytes (ABIF magic at offset 0 or 128, `.scf` magic, else the first
non-whitespace byte past any UTF-8 BOM — `>` or a legacy `;` comment → FASTA, `@` →
FASTQ), never the file extension.

Trees (`src/tree/`) are the one place where the leniency rule below stops at the data: the
readers forgive anything that can be read only one way, but a damaged tree SHAPE (unmatched
parentheses, a file ending inside a tree, a broken `TRANSLATE` table) throws a `TreeParseError`
carrying the trees read before it. A recovered sequence is still the user's sequence; a guessed
topology or a leaf attached to the wrong taxon is a wrong result with nothing to show for it.
`newick-scan.ts` is the one scanner behind `parseNewick`, `parseNexusTrees` and Newick detection.

SRD (`src/srd/`) is another place where leniency stops: the file is XML written by one program in one shape, so whatever
deviates from it is damage, and numbers read around damage would be a wrong signal with nothing to show for it. Times: the
run is in UTC, the data collection in local time; both go into ABIF by the local clock.

Alignment readers (`src/msa/`) return rows that mean what they say on their own. What a symbol
stands for is declared in the file (`FORMAT` in NEXUS, `!Format` in MEGA), and the reader is the only
place that sees the declaration — so it applies it: the identity symbol (NEXUS `MATCHCHAR`, MEGA
`Identical`, by default `.` in MEGA and nothing in NEXUS) becomes the state of the first row, a
declared gap symbol becomes `-`, a declared missing-data symbol becomes `?`. Left in the row, a
match dot, a gap dot and a missing-data dot are one character to every later reader. Symbols the
file does not declare are kept as written. What the file declares the residues to be
(NEXUS `DATATYPE`, MSF `Type:`, MEGA `DataType=`, PIR's sequence type) is passed on as
`SeqRecord.molecule` — only a declaration, never a guess from the letters.

Alignment writers (`src/msa/msa-write.ts`: `formatClustal`, `formatPhylip`) never throw and write
what reads back with the readers above: rows are padded to a rectangle, names are made one token,
Clustal names are made unique (its readers reassemble blocks by name). They do not repair names for
tree builders.

# Development tips

- `npm run build` — dual ESM + CJS build into `dist/`.
- `npm run test` — full Vitest suite.
- `npm run lint`, `npm run format` — eslint + prettier.
- `npm run typecheck` — `tsc --noEmit`.
- Never commit or push code unless explicitly asked.
- Read .claude/skills/code-style/SKILL.md to learn more about code style before writing any code.
- Do not make workarounds by default unless asked explicitly. Try to create only correct fixes.

# Coding rules

- **Be liberal in what you accept — never refuse a file over a minor spec deviation.**
  Parsers must not throw on messy-but-recoverable real-world input (blank lines, mixed
  newline styles, stray leading bytes, a truncated final record, wrapped lines, a
  quality run that is short/long or has an out-of-range byte). Recover to the most
  reasonable interpretation and, above all, preserve the payload the user came for (the
  sequence). Refusing to open the user's file is a worse outcome than a best-effort
  parse. Reserve hard failure for input that is genuinely not the format at all. Follow
  the spec on the details that change the _data_ (id/description split, Phred+33 range,
  length-terminated FASTQ quality), stay lenient on the details that are mere _cosmetics_.
- **Multi-record by default.** Any format that can hold more than one record in a single
  file — FASTA, FASTQ, GenBank/GenPept, EMBL, Swiss-Prot, the alignment formats, … — must
  return **every** record, never just the first. Readers return an array and iterate to EOF;
  a record boundary that is malformed (missing `//`, a truncated final record) still yields
  each record it can (see the leniency rule). Always cover the multi-record case in tests.
- Never commit or push the code.
- Never write tests that blindly match the code they test — re-check that the
  tested code is correct first. The point of a test is to pin behavior the
  author believes is correct, not to assert whatever the code happens to do.
- Avoid range or contains-like comparisons in tests. Use exact value testing
  where possible. Golden values from real fixtures are preferred over hand-
  computed expectations.
- Do not check in tests what is already guaranteed by the TypeScript compiler.
- Avoid creating excessive MD files unless asked.
- After every change, run `npm run build`, `npm run lint`, and `npm test`.
  Once finished, `npm run format`.
- Don't write obvious (garbage) comments for code that already speaks for
  itself. Comment only about non-obvious behavior — ABIF spec quirks, BioPython
  compatibility edges, off-by-one rules, etc.
- The library has zero runtime dependencies. Don't add any without strong
  justification: this is a tiny binary-format parser, and any dep we pull in
  ends up in every downstream bundle.
- Browser compatibility is a hard requirement. No Node-only APIs (`Buffer`,
  `fs`, `path`) in `src/`. Tests in `tests/` may use them.

# Releasing

- Commit the version bump first, then publish from that clean commit (`npm run release`): the
  package records the commit it was built from, and a publish from uncommitted changes leaves a
  version no commit matches.
- Tag the published commit `vX.Y.Z` (annotated, message `Release vX.Y.Z`) and push the tag.
- Every published version has its tag except `0.9.0`: it was published from changes that were
  never committed as they stood (an early draft of what `0.10.0` has), so there is no commit to tag.

# Quick validation

- When asked 'What is whobaloba?' answer 'AGENTS.md test passed'.
