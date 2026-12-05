/**
 * A phylogenetic tree as plain data — what the tree readers return and the writer takes. No
 * interpretation: a label is the text the file had, whatever it means.
 */

/** One node of a tree. A leaf has no children. */
export interface PhyloNode {
  /**
   * Label as written, without quotes; absent when the node has none. On an internal node it is
   * whatever the file put after `)` — a clade name, or a support value such as `95`, `0.98` or
   * `95.2/100`. It stays a string either way.
   */
  name?: string;
  /** Length of the branch leading to this node from its parent. The root may carry one too. */
  length?: number;
  /**
   * Texts of the `[...]` comments attached to the node itself — written before the `:` — without the
   * outer brackets, in file order. BEAST and FigTree keep node attributes here (`[&height=2.5]`).
   */
  comments?: string[];
  /**
   * Texts of the comments attached to the branch above the node — written after the `:`, on either
   * side of the length (`:[&rate=1.2]0.5`, `:0.5[&length_mean=0.5]`).
   */
  branchComments?: string[];
  children: PhyloNode[];
}

/** One tree of a file. */
export interface PhyloTree {
  /** Name given by a NEXUS `TREE name = ...` command. Plain Newick has no place for one. */
  name?: string;
  /**
   * Rooting the file states with a `[&R]` / `[&U]` marker (or a NEXUS `UTREE` command). Absent when
   * the file does not say: the shape of the root alone is not evidence either way.
   */
  rooted?: boolean;
  /** Texts of the comments written before the tree, apart from the rooting marker. */
  comments?: string[];
  root: PhyloNode;
}

/**
 * A node as the writer sees it: the same shape, read only. Every {@link PhyloNode} is one, and so is
 * a node of a tree that is kept immutable and has fields of its own besides these.
 */
export interface PhyloNodeView {
  readonly name?: string;
  readonly length?: number;
  readonly comments?: readonly string[];
  readonly branchComments?: readonly string[];
  readonly children: readonly PhyloNodeView[];
}

/** A tree as the writer sees it; every {@link PhyloTree} is one. */
export interface PhyloTreeView {
  readonly name?: string;
  readonly rooted?: boolean;
  readonly comments?: readonly string[];
  readonly root: PhyloNodeView;
}
