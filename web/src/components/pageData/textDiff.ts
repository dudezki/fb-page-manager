/**
 * Word-level diff of two short texts (profile fields, at most a few thousand characters), keeping both removed and
 * added words so a suggestion can show exactly what it changes. Words, whitespace and punctuation are separate
 * tokens, so "Sundays." and "Sundays" still share "Sundays".
 */
export interface DiffPart {
  text: string;
  kind: "same" | "removed" | "added";
}

const tokens = (s: string): string[] => Array.from(s.match(/\s+|[.,;:!?()"“”'’—–-]|[^\s.,;:!?()"“”'’—–-]+/g) ?? []);
const isSpace = (t: string) => /^\s+$/.test(t);
// Past this many cells the texts are compared as a whole: remove all, add all.
const MAX_CELLS = 4_000_000;

export function textDiff(prev: string, next: string): DiffPart[] {
  const a = tokens(prev);
  const b = tokens(next);
  const parts: DiffPart[] = [];
  const push = (text: string, kind: DiffPart["kind"]) => {
    const last = parts[parts.length - 1];
    if (last && last.kind === kind) last.text += text;
    else parts.push({ text, kind });
  };
  if (!a.length || !b.length || a.length * b.length > MAX_CELLS) {
    if (prev) push(prev, "removed");
    if (next) push(next, "added");
    return parts;
  }
  const n = a.length;
  const m = b.length;
  const lcs = new Uint32Array((n + 1) * (m + 1));
  const at = (i: number, j: number) => i * (m + 1) + j;
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[at(i, j)] = a[i] === b[j] ? lcs[at(i + 1, j + 1)]! + 1 : Math.max(lcs[at(i + 1, j)]!, lcs[at(i, j + 1)]!);
    }
  }
  // Token-level edit script.
  const ops: DiffPart[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      ops.push({ text: a[i]!, kind: "same" });
      i++;
      j++;
    } else if (j < m && (i >= n || lcs[at(i, j + 1)]! >= lcs[at(i + 1, j)]!)) {
      ops.push({ text: b[j]!, kind: "added" });
      j++;
    } else {
      ops.push({ text: a[i]!, kind: "removed" });
      i++;
    }
  }
  // Each changed region (changes joined by lone spaces) reads as one removed phrase followed by one added phrase.
  let removed = "";
  let added = "";
  const flush = () => {
    if (removed.trim()) push(removed, "removed");
    if (added.trim()) push(added, "added");
    else if (added) push(added, "same");
    removed = added = "";
  };
  for (let k = 0; k < ops.length; k++) {
    const op = ops[k]!;
    const inRegion = removed !== "" || added !== "";
    const bridge = op.kind === "same" && isSpace(op.text) && inRegion && ops[k + 1] && ops[k + 1]!.kind !== "same";
    if (op.kind === "removed") removed += op.text;
    else if (op.kind === "added") added += op.text;
    else if (bridge) {
      removed += op.text;
      added += op.text;
    } else {
      flush();
      push(op.text, "same");
    }
  }
  flush();
  return parts;
}
