/**
 * Marks which words of `next` are new compared with `prev` (a word-level longest common subsequence).
 * Removed words are not returned: the result is `next`, split into runs of kept and new text. `withRemoved` adds them, for rewriteDiff.
 * Whitespace is marked new only between new words, so a new phrase is one run.
 */
export interface DiffRun {
  text: string;
  added: boolean;
  /** Only from rewriteDiff: it was in `prev` and is gone. */
  removed?: boolean;
}

// Words, runs of whitespace, and punctuation each on their own, so "Page." and "Page" still share "Page".
const tokens = (s: string): string[] => Array.from(s.match(/\s+|[.,;:!?()"“”'’]|[^\s.,;:!?()"“”'’]+/g) ?? []);
const isSpace = (t: string) => /^\s+$/.test(t);

// Above this many LCS cells (after trimming the shared start and end), compare whole lines instead.
const MAX_CELLS = 9_000_000;

export function wordDiff(prev: string, next: string, withRemoved = false): DiffRun[] {
  if (!prev.trim()) return next ? [{ text: next, added: true }] : [];
  let a = tokens(prev);
  let b = tokens(next);
  // Text shared at the very start and end is kept as is; only the middle needs comparing.
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const before = b.slice(0, head).join("");
  const after = b.slice(b.length - tail).join("");
  a = a.slice(head, a.length - tail);
  b = b.slice(head, b.length - tail);
  if (a.length * b.length > MAX_CELLS) {
    a = a.join("").split(/(?<=\n)/);
    b = b.join("").split(/(?<=\n)/);
  }
  const n = a.length;
  const m = b.length;
  // lcs[i][j] = length of the LCS of a[i..] and b[j..], stored row by row (fits 16 bits under MAX_CELLS).
  const lcs = new Uint16Array((n + 1) * (m + 1));
  const at = (i: number, j: number) => i * (m + 1) + j;
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[at(i, j)] = a[i] === b[j] ? lcs[at(i + 1, j + 1)]! + 1 : Math.max(lcs[at(i + 1, j)]!, lcs[at(i, j + 1)]!);
    }
  }
  const runs: DiffRun[] = [];
  const push = (text: string, added: boolean, removed = false) => {
    if (removed && !withRemoved) return;
    const last = runs[runs.length - 1];
    if (last && last.added === added && !!last.removed === removed) last.text += text;
    else runs.push(removed ? { text, added, removed } : { text, added });
  };
  if (before) push(before, false);
  let i = 0;
  let j = 0;
  while (j < m) {
    if (i < n && a[i] === b[j]) {
      push(b[j]!, false);
      i++;
      j++;
    } else if (i < n && lcs[at(i + 1, j)]! >= lcs[at(i, j + 1)]!) {
      push(a[i]!, false, true);
      i++;
    } else {
      // A space between two new words joins them into one run; elsewhere whitespace counts as kept.
      push(b[j]!, !isSpace(b[j]!) || !!runs[runs.length - 1]?.added);
      j++;
    }
  }
  while (i < n) push(a[i++]!, false, true);
  if (after) push(after, false);
  return runs;
}

/** The change as a person reads it: each stretch of removed words once, then the new words in its place. */
export function rewriteDiff(prev: string, next: string): DiffRun[] {
  const out: DiffRun[] = [];
  let gone = "";
  let fresh = "";
  /** A space both share, between two changed words: it belongs to the stretch if that goes on. */
  let space = "";
  const flush = () => {
    if (gone) out.push({ text: gone, added: false, removed: true });
    if (gone && fresh && !/\s$/.test(gone) && !/^[\s.,;:!?)]/.test(fresh)) out.push({ text: " ", added: false });
    if (fresh) out.push({ text: fresh, added: true });
    if (space) out.push({ text: space, added: false });
    gone = fresh = space = "";
  };
  for (const r of wordDiff(prev, next, true)) {
    if (!r.added && !r.removed) {
      if ((gone || fresh) && !space && /^[^\S\n]+$/.test(r.text)) space = r.text;
      else {
        flush();
        out.push(r);
      }
      continue;
    }
    if (space) {
      if (gone) gone += space;
      if (fresh) fresh += space;
      space = "";
    }
    if (r.removed) gone += r.text;
    else fresh += r.text;
  }
  flush();
  return out;
}
