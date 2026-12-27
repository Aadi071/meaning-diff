/** One version of a file, with its path from the repo root. */
export interface SourceFile {
  path: string;
  text: string;
}

export interface Found<T = unknown> {
  /** The name it belongs to, such as `PHONE`. It must stay the same when code moves, so it holds no line numbers. */
  address: string;
  line: number;
  /** How it is shown in the report. */
  text: string;
  value: T;
  /** Things the reader must know about it. */
  notes?: string[];
}

export type Certainty = "exact" | "sampled" | "unknown";

/** Something that is in both versions, but with another outcome. */
export interface Altered {
  example: string;
  before: string;
  after: string;
}

export interface Comparison {
  /** "exact" is a proof, "sampled" only means that examples were tried, and "unknown" that it could not be compared. */
  certainty: Certainty;
  gained: string[];
  lost: string[];
  altered?: Altered[];
  /** The result in one or two sentences. For "unknown", the reason. */
  summary?: string;
  /** Why the result is not exact, for example "a backreference". */
  because?: string;
  /** How many samples were tried. */
  samples?: number;
  /** Things the reader must know, such as what was not compared. */
  notes?: string[];
}

export interface Context {
  /** The file and address of the new version. */
  file: string;
  address: string;
  /** Test files of the repo that contain one of these words. */
  tests(words: string[]): Promise<SourceFile[]>;
}

/** How the examples of one kind are introduced. */
export interface Labels {
  lost: string;
  gained: string;
  /** Put examples in quotes, so that spaces at the ends are visible. */
  quote: boolean;
}

export interface MeaningPlugin<T = unknown> {
  kind: string;
  /** Which files to read. Tested on the path from the repo root, with forward slashes. */
  files: RegExp;
  labels?: Partial<Labels>;
  /**
   * Set this when items can take values from imported files. An unchanged file that contains this
   * is then checked too, when it imports a changed file, directly or through other files.
   */
  dependent?: RegExp;
  /**
   * Find items in one file version, each with a stable address. Throw when the file cannot be read.
   * `readFile` gives the text of another file in the same version, with its path from the repo root.
   */
  find(file: SourceFile, readFile?: (path: string) => string | undefined): Found<T>[];
  compare(before: T, after: T, context?: Context): Promise<Comparison>;
}

/** One side of a change. */
export interface Side {
  file: string;
  line: number;
  text: string;
}

export interface Change extends Comparison {
  kind: string;
  address: string;
  before: Side;
  after: Side;
}

/** An item without a partner in the other version. */
export interface Single extends Side {
  kind: string;
  address: string;
}

export interface Report {
  base: string;
  head: string;
  labels: Record<string, Labels>;
  changes: Change[];
  added: Single[];
  removed: Single[];
  /** Files that could not be read. They are never counted as unchanged. */
  unread: { file: string; problem: string }[];
}

/** A problem the user can fix. Shown without a stack trace. */
export class SetupError extends Error {}
