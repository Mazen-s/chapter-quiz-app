// Turns a multiple-choice test bank PDF into an array of questions.
// Works on an already opened pdf.js document, so it has no dependencies of its own.
//
// The correct option is found in one of three ways:
//   1. its letter is bold in the answer key (McGraw-Hill style)
//   2. a line such as "Answer: B"
//   3. a list at the end of the file such as "12. B"

const META = /^(AACSB|Accessibility|Blooms?|Difficulty|Topic|Learning Objective|Gradable|Est Time|Section)\s*:\s*(.*)$/i;
const QUESTION = /^(\d{1,3})[.)]\s+(?=\S)/;
const OPTION = /^([A-H])[.)]\s*(?=\S)/;
const ANSWER = /^(?:correct\s+)?ans(?:wer)?\s*[:.]\s*\(?([A-H])\b\)?/i;
const ROMAN = /^\(?(?:I|II|III|IV|V|VI|VII)[).]\s/;
const PAINT_MIN = 40; // points: anything smaller is a rule or a logo

const mul = (a, b) => [
  a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
  a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
  a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5],
];

// Where pictures sit on a page, in PDF points: [left, bottom, right, top]
function findImages(list, OPS) {
  const stack = [], found = [];
  let m = [1, 0, 0, 1, 0, 0];
  list.fnArray.forEach((fn, i) => {
    const a = list.argsArray[i];
    if (fn === OPS.save) stack.push(m);
    else if (fn === OPS.restore) m = stack.pop() || m;
    else if (fn === OPS.transform) m = mul(m, a);
    else if (fn === OPS.paintFormXObjectBegin) { stack.push(m); if (a[0]) m = mul(m, a[0]); }
    else if (fn === OPS.paintFormXObjectEnd) m = stack.pop() || m;
    else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject) {
      const xs = [m[4], m[4] + m[0] + m[2]], ys = [m[5], m[5] + m[1] + m[3]];
      const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
      if (box[2] - box[0] > PAINT_MIN && box[3] - box[1] > PAINT_MIN / 2) found.push(box);
    }
  });
  return found;
}

const textOf = runs => runs.map(r => r.t).join('');

// One page -> lines of styled runs, plus pictures, from top to bottom
async function readPage(pdf, n, OPS) {
  const page = await pdf.getPage(n);
  const ops = await page.getOperatorList(); // also loads the fonts, whose names say "Bold"
  const { items } = await page.getTextContent();
  const [x0, y0, , y1] = page.view;
  const fontName = id => { try { return page.commonObjs.get(id).name || ''; } catch { return ''; } };

  const bits = items.filter(i => i.str.trim()).map(i => {
    const f = fontName(i.fontName);
    return { t: i.str, x: i.transform[4] - x0, y: i.transform[5] - y0, w: i.width, h: i.height || Math.abs(i.transform[3]),
      b: /bold|black|heavy/i.test(f), i: /ital|obli/i.test(f) };
  }).sort((a, b) => b.y - a.y || a.x - b.x);

  const rows = [];
  for (const bit of bits) {
    const row = rows.at(-1);
    if (row && Math.abs(row.y - bit.y) < 4) row.bits.push(bit); else rows.push({ y: bit.y, bits: [bit] });
  }
  const lines = rows.map(row => {
    row.bits.sort((a, b) => a.x - b.x);
    const size = Math.max(...row.bits.map(b => b.h));
    const runs = [];
    let end = null;
    for (const b of row.bits) {
      const small = b.h < size * 0.9 ? 1 : 0;
      const gap = end !== null && b.x - end > size * 0.12 && !/\s$/.test(runs.at(-1).t) && !/^\s/.test(b.t);
      let s = 0;
      if (small) s = /^[\d/]+\s*$/.test(b.t) && /[)\]]\s*$/.test(runs.at(-1)?.t || '') ? 1 : -1;
      if (gap) runs.at(-1).t += ' ';
      // test banks set sigma as an italic "s" in a symbol font that is then lost
      const prev = runs.at(-1);
      if (s === -1 && prev && /^[A-Z]$/.test(b.t.trim())) prev.t = prev.t.replace(/(^|[\s;])s$/, '$1σ');
      runs.push({ t: b.t, b: b.b, i: b.i, s });
      end = b.x + b.w;
    }
    return { page: n, y: row.y, size, right: end, runs, text: textOf(runs).trim() };
  });
  const pics = findImages(ops, OPS).map(box => ({ page: n, y: box[3] - y0, box, pic: true }));
  return { h: y1 - y0, flow: [...lines, ...pics].sort((a, b) => b.y - a.y) };
}

function dropFurniture(pages) {
  const shape = l => l.text.replace(/\d+/g, '#');
  const edge = (l, h) => l.y < h * 0.11 || l.y > h * 0.94;
  const plain = l => !l.pic && !META.test(l.text) && !OPTION.test(l.text);
  const seen = new Map();
  for (const p of pages) for (const s of new Set(p.flow.filter(l => plain(l) && edge(l, p.h)).map(shape)))
    seen.set(s, (seen.get(s) || 0) + 1);
  const often = Math.max(3, pages.length * 0.4);
  return pages.flatMap(p => p.flow.filter(l => !(plain(l) && edge(l, p.h) && seen.get(shape(l)) >= often)));
}

function cut(runs, n) { // remove the first n characters
  const out = [];
  for (const r of runs) {
    if (n >= r.t.length) { n -= r.t.length; continue; }
    out.push({ ...r, t: r.t.slice(n) }); n = 0;
  }
  return out;
}

// Lines -> paragraphs, keeping I) II) III) statements on lines of their own
function paragraphs(lines) {
  const out = [];
  let prev = null;
  for (const l of lines) {
    const sameBlock = prev && (prev.page === l.page
      ? prev.y - l.y < l.size * 1.6
      : !/[.:?]$/.test(prev.text));
    if (sameBlock && !ROMAN.test(l.text)) {
      const p = out.at(-1), last = p.at(-1);
      if (!/[-\s]$/.test(last.t)) last.t += ' ';
      p.push(...l.runs.map(r => ({ ...r })));
    } else out.push(l.runs.map(r => ({ ...r })));
    prev = l;
  }
  return out;
}

const squash = s => s.replace(/\s+/g, '').toLowerCase();

export async function parseBank(pdf, OPS, onPage = () => {}) {
  const pages = [];
  for (let n = 1; n <= pdf.numPages; n++) { pages.push(await readPage(pdf, n, OPS)); onPage(n, pdf.numPages); }
  const flow = dropFurniture(pages);

  const weight = {};
  for (const l of flow) if (!l.pic) { const k = Math.round(l.size); weight[k] = (weight[k] || 0) + l.text.length; }
  const body = +Object.entries(weight).sort((a, b) => b[1] - a[1])[0]?.[0] || 10;
  const margin = Math.max(0, ...flow.filter(l => !l.pic).map(l => l.right));

  // Split the file into passes: usually the blank paper, then the same questions with the key
  const passes = [[]];
  let q = null;
  for (const l of flow) {
    const pass = passes.at(-1);
    if (l.pic) { q?.figs.push({ page: l.page, box: l.box }); if (q) q.end = l; continue; }
    if (l.size > body * 1.15) { // heading
      if (/summary$/i.test(l.text)) break;
      if (/\bkey$/i.test(l.text) && pass.length) { passes.push([]); q = null; }
      continue;
    }
    const meta = l.text.match(META);
    if (meta) { if (q) q.meta[meta[1].toLowerCase()] = meta[2].trim(); continue; }

    const num = l.text.match(QUESTION);
    if (num) {
      const n = +num[1], last = pass.at(-1)?.num ?? 0;
      const restart = n === 1 && last >= 3;
      if (n === last + 1 || restart || (!pass.length && passes.length === 1)) {
        if (restart) passes.push([]);
        q = { num: n, stem: [], opts: [], tail: [], figs: [], meta: {}, answer: null, start: l, end: l };
        passes.at(-1).push(q);
        l.runs = cut(l.runs, textOf(l.runs).indexOf(num[0]) + num[0].length);
        const only = l.text.slice(num[0].length).trim();
        if (/^\(?[A-H]\)?\.?$/.test(only)) q.answer = only.match(/[A-H]/)[0];
        l.text = only;
        q.stem.push(l);
        continue;
      }
    }
    if (!q) continue;
    q.end = l;
    const ans = l.text.match(ANSWER);
    if (ans) { q.answer = ans[1].toUpperCase(); continue; }
    const opt = l.text.match(OPTION);
    if (opt && opt[1].charCodeAt(0) === 65 + q.opts.length && !q.tail.length) {
      const bold = l.runs[0].b && l.runs[0].t.trim().length <= 2;
      l.runs = cut(l.runs, textOf(l.runs).indexOf(opt[0]) + opt[0].length);
      q.opts.push({ letter: opt[1], lines: [l], bold });
    } else if (q.opts.length) q.opts.at(-1).lines.push(l);
    else q.stem.push(l);
  }

  // The last option of a keyed question runs straight into the explanation: pull them apart
  const join = ls => squash(ls.map(l => textOf(l.runs)).join(''));
  const paper = passes[0];
  const keyed = passes.length > 1 ? passes.slice(1).flat() : paper;
  const blank = new Map(passes.length > 1 ? paper.map(p => [p.num, p]) : []);
  for (const k of keyed) {
    const o = k.opts.at(-1);
    if (!o) continue;
    const twin = blank.get(k.num)?.opts.at(-1);
    const want = twin && join(twin.lines);
    let take = 1;
    if (want && want.startsWith(join(o.lines.slice(0, 1))))
      while (take < o.lines.length && join(o.lines.slice(0, take)).length < want.length) take++;
    else
      while (take < o.lines.length) {
        const a = o.lines[take - 1], b = o.lines[take];
        if (a.page === b.page && a.y - b.y < b.size * 1.4 && a.right > margin * 0.86) take++; else break;
      }
    k.tail = o.lines.splice(take);
    const marked = k.opts.filter(x => x.bold);
    if (!k.answer && marked.length === 1) k.answer = marked[0].letter;
  }

  const key = new Map(keyed.map(k => [k.num, k]));
  return paper.map(p => {
    const k = key.get(p.num) || p;
    const src = p.opts.length ? p : k;
    return {
      num: p.num,
      stem: paragraphs(src.stem),
      figs: src.figs.length ? src.figs : k.figs,
      opts: src.opts.map(o => ({ letter: o.letter, runs: paragraphs(o.lines).flat() })),
      answer: k.answer || p.answer,
      why: paragraphs(k.tail),
      topic: k.meta.topic || p.meta.topic || '',
      level: (k.meta.difficulty || p.meta.difficulty || '').replace(/^\d+\s*/, ''),
      at: { page: k.start.page, top: k.start.y + 14, bottom: k.end.page === k.start.page ? k.end.y - 6 : 0 },
    };
  }).filter(x => x.opts.length >= 2);
}
