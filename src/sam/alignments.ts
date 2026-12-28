/**
 * SAM and BAM read as ALIGNMENTS: where every read lies on its reference, not only what its bases are.
 *
 * `parseSam` and `parseBam` give the sequences a file carries. A viewer of an alignment needs the rest of
 * the record too, and gets the same records here whichever of the two formats they came in.
 */

/** A reference the reads were mapped to, as the file's header names it. */
export interface SamReference {
  readonly name: string;
  /** Its length; 0 when the header does not state one. */
  readonly length: number;
}

/** One alignment record. Every record of the file is here; `flag` tells what kind it is. */
export interface SamAlignment {
  /** QNAME, with /1 or /2 for the mates of a pair. */
  readonly name: string;
  /** The FLAG field, see `SAM_FLAGS`. */
  readonly flag: number;
  /** RNAME; null when the record names no reference. */
  readonly referenceName: string | null;
  /** 0-based position of the first aligned base (SAM's POS minus one); -1 when there is none. */
  readonly start: number;
  /** As SAM writes it; '*' when there is none. */
  readonly cigar: string;
  /** SEQ as stored: a read of the reverse strand is already turned to face the reference. '' when not stored. */
  readonly sequence: string;
  /** Phred scores, one per base of `sequence`; absent when not stored. */
  readonly qualities?: readonly number[];
}

export interface SamAlignments {
  readonly references: readonly SamReference[];
  readonly records: readonly SamAlignment[];
}
