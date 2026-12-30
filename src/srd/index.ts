/**
 * Support for `.srd`, the raw-data format of the Nanofor-05 capillary sequencer.
 *
 * Layering inside: `mini-xml` (generic XML) → `srd-format` (document, no interpretation) → `srd-to-abif` (scaling and
 * tag mapping, with `srd-op-reconstruct` for the signal). What comes out is ABIF, which everything else here handles.
 */

export { isSrd, parseSrd } from './srd-format';
export type { SrdDocument, SrdTelemetry } from './srd-format';
export { canSeparateDyes, separateDyes } from './srd-op-separate';
export { convertSrdToAbif } from './srd-to-abif';
export type { SrdConvertOptions } from './srd-to-abif';
