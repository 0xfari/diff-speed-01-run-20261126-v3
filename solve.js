// Fast drop-in for makefun-diff 1.0.0 (v3): run(input) returns exactly makefun-diff's patch of
// { old, new }, as one JSON string. Same rule as vendor/makefun-diff/index.js: lines cut after
// every "\n" only; longest common prefix, then suffix; Myers greedy search between them,
// furthest into the old text per diagonal, deletion winning a tie, no move past either end, no
// edge-diagonal pruning, snakes to the end, first path to both ends wins; patch header + hunks
// with 3 lines of context, runs at most 6 kept lines apart merged, deletions before insertions,
// a line with no trailing newline written with one plus "%".
//
// v3 speed over v2, same edit script, no change to the computed path:
// (1) a two-sided greedy scan (next occurrence of each line in both texts, jump verified by
// the following lines) counts a valid edit script, an upper bound Dub on the true distance D
// (measured 1.05-1.22x D on the practice set); the forward search then only visits diagonals
// that can still reach the end in Dub-d edits — a diamond, about half the triangle's diagonals.
// A diagonal on a shortest path is never pruned: from it the end needs at most D-d edits, so
// its diagonal gap to the final diagonal is at most D-d <= Dub-d, and the same holds for both
// of its parents, so every V value the backtrack reads is exact. If the search ever misses,
// it re-runs unpruned.
// (2) while no stored x has reached the old end and no stored y can have reached the new end,
// every real parent move is valid and no diagonal is unreachable, so the unchecked max equals
// the checked rule exactly; once the bounds fail, the search stays on the checked loop.
// (3) lines are tokenized with one native split per text; the snapshot table is one Int32Array
// reused across the cases of a process (a scratch buffer: every value a search reads was
// written by that same search, so nothing carries from one case to the next).

/** The kept lines a hunk shows before and after each change run. */
const CONTEXT = 3;

const KEEP = 0;
const DEL = 1;
const INS = 2;

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, line, bare) { return bare ? `${op}${line}\n%\n` : `${op}${line}\n`; }

/**
 * A text's lines, interned to integer ids through the shared map so equal lines in both texts
 * share one id. Lines are split natively; a line is stored without its "\n" (every line but the
 * last has one, and the last has one exactly when the text ends in one), so the map key is the
 * bare part, with a "\x00" suffix for a bare last line — a mid-text "x" and a bare last "x" are
 * different lines, as the reference treats them. The empty text yields no lines.
 */
function tokenize(text, map, ids, lines) {
  if (text.length === 0) return;
  const endsNl = text.endsWith('\n');
  const parts = text.split('\n');
  if (endsNl) parts.pop();
  for (let i = 0; i < parts.length; i++) {
    const bare = i === parts.length - 1 && !endsNl;
    const key = bare ? parts[i] + '\x00' : parts[i];
    let id = map.get(key);
    if (id === undefined) { id = map.size; map.set(key, id); }
    ids.push(id); lines.push(parts[i]);
  }
}

/** Start index of row d in the triangular snapshot array: row d holds d+3 entries. */
function off(d) { return (d * (d + 5)) / 2; }

/** For each line id, the sorted positions where it occurs in arr, as one flat array plus offsets. */
function buildIndex(arr, distinct) {
  const cnt = new Int32Array(distinct + 1);
  for (let j = 0; j < arr.length; j++) cnt[arr[j]]++;
  const offs = new Int32Array(distinct + 2);
  for (let v = 0; v < distinct; v++) offs[v + 1] = offs[v] + cnt[v];
  const flat = new Int32Array(arr.length);
  const fill = offs.slice(0, distinct + 1);
  for (let j = 0; j < arr.length; j++) flat[fill[arr[j]]++] = j;
  return { offs, flat };
}

/**
 * Edit count of a valid script (match/insert/delete only), so >= the true edit distance.
 * Scans both texts at once: on a mismatch, the next occurrence of the old line in the new text
 * and of the new line in the old text decide whether lines were inserted or deleted (the nearer
 * gap wins), and a jump is taken only when the lines after it match too — a moved block is
 * deleted at its old place (the new line's next occurrence is nearer) and inserted at its new
 * place, never chased to its destination. Every step consumes an old line, a new line, or both,
 * so the scan always terminates with a script that transforms a into b.
 */
function upperBound(a, b, distinct) {
  const n = a.length, m = b.length;
  if (n === 0) return m;
  if (m === 0) return n;
  const ib = buildIndex(b, distinct), ia = buildIndex(a, distinct);
  const curB = ib.offs.slice(0, distinct + 1), curA = ia.offs.slice(0, distinct + 1);
  let i = 0, j = 0, edits = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) { i++; j++; continue; }
    if (j >= m) { edits += n - i; break; }
    if (i >= n) { edits += m - j; break; }
    let p = -1, q = -1;
    {
      const v = a[i]; let c = curB[v]; const end = ib.offs[v + 1];
      while (c < end && ib.flat[c] < j) c++;
      curB[v] = c; if (c < end) p = ib.flat[c];
    }
    {
      const v = b[j]; let c = curA[v]; const end = ia.offs[v + 1];
      while (c < end && ia.flat[c] < i) c++;
      curA[v] = c; if (c < end) q = ia.flat[c];
    }
    const gp = p === -1 ? 1e9 : p - j;
    const gq = q === -1 ? 1e9 : q - i;
    if (gp <= 512 && gp <= gq) {
      let ok = true;
      if (i + 1 < n && p + 1 < m) {
        ok = a[i + 1] === b[p + 1] || (i + 2 < n && p + 2 < m && a[i + 2] === b[p + 2]);
      }
      if (ok) { edits += gp; j = p; continue; }
    }
    if (gq <= 512 && gq < gp) {
      let ok = true;
      if (j + 1 < m && q + 1 < n) {
        ok = b[j + 1] === a[q + 1] || (j + 2 < m && q + 2 < n && b[j + 2] === a[q + 2]);
      }
      if (ok) { edits += gq; i = q; continue; }
    }
    edits++; i++;
  }
  return edits;
}

// Scratch snapshot buffer, reused across cases in one process: every value a search reads
// was written by that same search (row d reads only row d-1's written range, and row 0 is
// written first), so no information carries from one case to the next.
let flatBuf = null;
let flatCap = 0;

/**
 * The runs of the edit script of the middle slices a into b: [{ kind, count }], in order.
 * a and b are the slice's line ids with one guard element appended (a[n] and b[m] are fresh ids
 * that differ from each other and from every real line), so the snake needs no bounds checks:
 * it stops at the guard, and out-of-range reads never occur. All positions inside are relative
 * to the slice starts (x = old lines consumed, -1 for none). V snapshots: row d is
 * flat[off(d) .. off(d)+d+2] = [ -2, V_d[0..d], -2 ], so for index i (diagonal k = 2i-d) the
 * deletion parent is row[i] and the insertion parent row[i+1]. Only diagonals inside the
 * diamond are visited: |k - kf| <= dub - d, where kf = n - m is the final diagonal.
 */
function editRuns(a, b, dub) {
  const n = a.length - 1, m = b.length - 1;
  const n1 = n - 1, m1 = m - 1;
  if (n === 0 && m === 0) return [];
  const kf = n - m;
  let cap = ((dub + 2) * (dub + 7)) / 2 + 16;
  if (cap < 65536) cap = 65536;
  let flat;
  if (flatBuf !== null && flatCap >= cap) { flat = flatBuf; cap = flatCap; }
  else { flat = new Int32Array(cap); flatBuf = flat; flatCap = cap; }

  // d = 0, diagonal 0: the snake from (-1, -1).
  let x = -1;
  while (a[x + 1] === b[x + 1]) x++;
  flat[0] = -2;
  flat[1] = x;
  flat[2] = -2;
  if (x + 1 >= n && x + 1 >= m) return x >= 0 ? [{ kind: KEEP, count: x + 1 }] : [];

  let foundD = -1;
  let foundI = 0;
  let base = 0;
  // Safe prefix: while no stored x has reached the old end (maxX <= n-2) and no stored
  // y can have reached the new end (maxX + d <= m-1), every real parent move is valid and
  // no diagonal is unreachable, so the unchecked max below equals the checked rule exactly
  // (a pad parent -2 loses to any real parent, and ties at -1 agree). Once the bounds fail,
  // stay on the checked loop for the rest of the search.
  let safe = x <= n - 2 && x + 1 <= m - 1;
  let maxX = x;
  for (let d = 1; d <= dub; d++) {
    const prevBase = base;
    base += d + 2; // off(d)
    if (base + d + 3 > cap) {
      let ncap = cap * 2;
      while (base + d + 3 > ncap) ncap *= 2;
      const grown = new Int32Array(ncap);
      grown.set(flat.subarray(0, base));
      flat = grown; cap = ncap; flatBuf = flat; flatCap = cap;
    }
    const rem = dub - d;
    let kLo = kf - rem; if (kLo < -d) kLo = -d;
    let kHi = kf + rem; if (kHi > d) kHi = d;
    const iLo = (d + kLo + 1) >> 1; // ceil((d+kLo)/2); d+kLo >= 0 since kLo >= -d
    const iHi = (d + kHi) >> 1;     // floor((d+kHi)/2)
    flat[base + iLo] = -2;
    flat[base + iHi + 2] = -2;
    let vd = flat[prevBase + iLo];
    let k = 2 * iLo - d;
    if (safe && maxX <= n - 2 && maxX + d <= m - 1) {
      let rowMax = maxX;
      for (let i = iLo; i <= iHi; i++, k += 2) {
        const vu = flat[prevBase + i + 1];
        const xd = vd + 1;
        let xx = xd >= vu ? xd : vu;
        let yy = xx - k;
        while (a[xx + 1] === b[yy + 1]) { xx++; yy++; }
        flat[base + i + 1] = xx;
        if (xx > rowMax) rowMax = xx;
        if (xx === n1 && yy === m1) { foundD = d; foundI = i; break; }
        vd = vu;
      }
      maxX = rowMax;
      if (foundD !== -1) break;
      if (maxX > n - 2 || maxX + d + 1 > m - 1) safe = false;
      continue;
    }
    safe = false;
    for (let i = iLo; i <= iHi; i++, k += 2) {
      const vu = flat[prevBase + i + 1];
      const canDel = vd !== -2 && vd + 1 < n;
      const canIns = vu !== -2 && vu - k < m;
      if (!canDel && !canIns) {
        flat[base + i + 1] = -2;
        vd = vu;
        continue;
      }
      // The reference's tie-break: further into the old text, and the deletion on a tie.
      const byDel = canDel ? vd + 1 : -2;
      const byIns = canIns ? vu : -2;
      let xx = byDel >= byIns ? vd + 1 : vu;
      let yy = xx - k;
      while (a[xx + 1] === b[yy + 1]) { xx++; yy++; }
      flat[base + i + 1] = xx;
      if (xx === n1 && yy === m1) {
        foundD = d;
        foundI = i;
        break;
      }
      vd = vu;
    }
    if (foundD !== -1) break;
  }
  if (foundD === -1) {
    if (dub < n + m) return editRuns(a, b, n + m); // safety net: unpruned
    throw new Error('makefun-diff: the search ended without reaching both ends');
  }

  // Backtrack the recorded path, newest step first, with the same decision rule.
  const rev = [];
  let d = foundD;
  let i = foundI;
  let cur = n - 1; // V_d[i], the old position after the snake at this depth
  while (d > 0) {
    const prevBase = off(d - 1);
    const k = 2 * i - d;
    const vd = flat[prevBase + i];
    const vu = flat[prevBase + i + 1];
    const canDel = vd !== -2 && vd + 1 < n;
    const canIns = vu !== -2 && vu - k < m;
    const byDel = canDel ? vd + 1 : -2;
    const byIns = canIns ? vu : -2;
    let preX;
    let kind;
    let prevI;
    if (byDel >= byIns) {
      preX = vd + 1;
      kind = DEL;
      prevI = i - 1;
    } else {
      preX = vu;
      kind = INS;
      prevI = i;
    }
    if (cur > preX) rev.push({ kind: KEEP, count: cur - preX });
    rev.push({ kind, count: 1 });
    cur = kind === DEL ? vd : vu;
    i = prevI;
    d--;
  }
  if (cur >= 0) rev.push({ kind: KEEP, count: cur + 1 });
  rev.reverse();
  // The reference merges consecutive edits of one kind into a single component.
  const runs = [];
  for (const r of rev) {
    const last = runs.at(-1);
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else runs.push({ kind: r.kind, count: r.count });
  }
  return runs;
}

/** make.fun's own patch of input.old into input.new (the header). */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const map = new Map();
  const aIds = [];
  const aLines = [];
  const bIds = [];
  const bLines = [];
  tokenize(input.old, map, aIds, aLines);
  tokenize(input.new, map, bIds, bLines);
  const a = Int32Array.from(aIds);
  const b = Int32Array.from(bIds);
  const n = a.length;
  const m = b.length;
  const oldNl = input.old.length === 0 || input.old.endsWith('\n');
  const newNl = input.new.length === 0 || input.new.endsWith('\n');
  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  // The middle slices, each with a fresh guard id appended (the two guards differ).
  const midN = n - suffix - prefix;
  const midM = m - suffix - prefix;
  const midA = new Int32Array(midN + 1);
  midA.set(a.subarray(prefix, n - suffix));
  midA[midN] = map.size;
  const midB = new Int32Array(midM + 1);
  midB.set(b.subarray(prefix, m - suffix));
  midB[midM] = map.size + 1;
  const dub = upperBound(midA.subarray(0, midN), midB.subarray(0, midM), map.size);
  runs.push(...editRuns(midA, midB, dub));
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes.at(-1);
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DEL) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks.at(-1);
    const prev = h?.at(-1);
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h.at(-1);
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', aLines[at], at === n - 1 && !oldNl));
      for (let i = 0; i < c.dels; i++) out.push(written('-', aLines[c.o + i], c.o + i === n - 1 && !oldNl));
      for (let i = 0; i < c.ins; i++) out.push(written('+', bLines[c.p + i], c.p + i === m - 1 && !newNl));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', aLines[at], at === n - 1 && !oldNl));
  }
  return out.join('');
}
