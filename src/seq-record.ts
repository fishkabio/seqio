/**
 * What a file declares its residues to be. `nucleotide` is a nucleic acid the file does not say is
 * DNA or RNA.
 */
export type Molecule = 'dna' | 'rna' | 'nucleotide' | 'protein';

/**
 * The common "a sequence with a name" record produced by every reader that extracts
 * sequences for downstream picking/export (GenBank, EMBL, Swiss-Prot, the alignment
 * formats, …). Data only — same shape as {@link FastaRecord}, so all readers feed one
 * uniform list regardless of source format.
 */
export interface SeqRecord {
  /** Identifier (accession/version/locus/name, per the source format's convention). */
  id: string;
  /** Free-text description/definition when the format carries one. */
  description?: string;
  /**
   * Residues with line wrapping removed. Case is preserved as written; alignment gap
   * characters ('-', '.') are kept (an aligned row is stored verbatim, not de-gapped).
   */
  sequence: string;
  /**
   * The molecule the file declares the sequence to be (PIR's sequence type, NEXUS `DATATYPE`, MSF
   * `Type:`, MEGA `DataType=`, a GenPept LOCUS in `aa`, any Swiss-Prot record). Only a declaration is
   * reported, never a guess from the residues: absent when the file says nothing, or says something
   * that is none of these.
   */
  molecule?: Molecule;
  /**
   * Phred scores, one per letter of `sequence`; absent when the format has none or the file did not keep them.
   * Not always an array: the readers of large files give a `Uint8Array`, a byte per score.
   */
  qualities?: ArrayLike<number>;
  /**
   * Set for a read that SAM and BAM store turned to face the reference (FLAG 0x10): what was sequenced is the
   * reverse complement of `sequence`, with `qualities` backwards.
   */
  reverseStrand?: true;
}

/** Build a {@link SeqRecord}, dropping an empty description and an unknown molecule so records compare cleanly. */
export function makeSeqRecord(id: string, description: string, sequence: string, molecule?: Molecule): SeqRecord {
  const record: SeqRecord = description ? { id, description, sequence } : { id, sequence };
  return molecule ? { ...record, molecule } : record;
}
