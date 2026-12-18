import * as pdfjs from './lib/pdf.min.js';
import { parseBank } from './parser.js';
pdfjs.GlobalWorkerOptions.workerSrc = new URL('./lib/pdf.worker.min.js', import.meta.url).href;

const $ = s => document.querySelector(s);
const app = $('#app'), fileInput = $('#file');
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('tbq:' + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('tbq:' + k, JSON.stringify(v)); } catch { /* private mode */ } },
};

// el('p.notice', {onclick}, 'text', child…): text is always inserted as text, never as HTML
function el(tag, props, ...kids) {
  const [name, ...cls] = tag.split('.');
  const n = document.createElement(name);
  if (cls.length) n.className = cls.join(' ');
  for (const [k, v] of Object.entries(props || {}))
    if (k in n && !k.startsWith('aria')) n[k] = v; else if (v != null) n.setAttribute(k, v);
  n.append(...kids.flat().filter(k => k != null && k !== false));
  return n;
}
const rich = runs => runs.map(r => {
  let n = document.createTextNode(r.t);
  if (r.s) n = el(r.s > 0 ? 'sup' : 'sub', null, n);
  if (r.i) n = el('i', null, n);
  if (r.b) n = el('b', null, n);
  return n;
});
const paras = list => list.map(p => el('p', null, rich(p)));
const say = t => { $('#live').textContent = t; };
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

/* ---------- PDFs, kept in this browser so they are there next time ---------- */
const db = new Promise((ok, no) => {
  const r = indexedDB.open('test-bank-quiz', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('pdf', { keyPath: 'id' });
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
}).catch(() => null);
async function tx(mode, fn) {
  const d = await db;
  if (!d) return null;
  return new Promise(ok => {
    const r = fn(d.transaction('pdf', mode).objectStore('pdf'));
    r.onsuccess = () => ok(r.result); r.onerror = () => ok(null);
  });
}

const banks = []; // {id, name, pdf, questions, skipped, on}
const niceName = f => f.replace(/\.pdf$/i, '').replace(/^[0-9a-f]{8}-/, '').replace(/[_-]+/g, ' ').replace(/\b0+(\d)/g, '$1').trim();

async function addBank(id, filename, buffer, progress) {
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(buffer), isEvalSupported: false, verbosity: 0 }).promise;
  const all = await parseBank(pdf, pdfjs.OPS, progress);
  const questions = all.filter(q => q.answer && q.opts.some(o => o.letter === q.answer));
  if (!questions.length) throw new Error(all.length
    ? `found ${plural(all.length, 'question')} but no answer key`
    : 'no multiple-choice questions found. If it is a scan, run text recognition (OCR) on it first');
  const bank = { id, name: niceName(filename), pdf, questions, skipped: all.length - questions.length, on: true };
  questions.forEach(q => { q.id = id + '#' + q.num; q.bank = bank; });
  const i = banks.findIndex(b => b.id === id);
  if (i < 0) banks.push(bank); else banks[i] = bank;
  banks.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  return bank;
}

let notes = [], busy = '';
async function takeFiles(files) {
  if (busy) return;
  notes = [];
  for (const f of files) {
    busy = `Reading ${f.name}…`; setup();
    try {
      const data = await f.arrayBuffer(), id = f.name.replace(/^[0-9a-f]{8}-/, '') + ':' + f.size;
      const copy = data.slice(0); // pdf.js takes ownership of the buffer it is given
      const b = await addBank(id, f.name, data, (n, of) => { const t = $('#busy'); if (t) t.textContent = `Reading ${f.name}: page ${n} of ${of}`; });
      await tx('readwrite', s => s.put({ id, name: f.name, data: copy }));
      say(`${b.name}: ${plural(b.questions.length, 'question')} ready`);
    } catch (e) { notes.push(`${f.name}: ${e.message}.`); }
  }
  busy = ''; setup();
}
fileInput.onchange = () => { takeFiles([...fileInput.files]); fileInput.value = ''; };
addEventListener('dragover', e => { e.preventDefault(); $('.drop')?.classList.add('over'); });
addEventListener('dragleave', e => { if (!e.relatedTarget) $('.drop')?.classList.remove('over'); });
addEventListener('drop', e => {
  e.preventDefault(); $('.drop')?.classList.remove('over');
  if (!run || run.done) takeFiles([...e.dataTransfer.files]);
});

// Draw one area of a PDF page
async function crop(bank, page, [x0, y0, x1, y1], alt) {
  const p = await bank.pdf.getPage(page), [vx, vy] = p.view;
  const scale = 2.5, vp = p.getViewport({ scale });
  const [l, t] = vp.convertToViewportPoint(vx + x0, vy + y1), [r, b] = vp.convertToViewportPoint(vx + x1, vy + y0);
  const full = el('canvas', { width: Math.ceil(vp.width), height: Math.ceil(vp.height) });
  await p.render({ canvasContext: full.getContext('2d'), viewport: vp }).promise;
  const c = el('canvas.fig', { width: Math.round(r - l), height: Math.round(b - t), role: 'img', 'aria-label': alt });
  c.style.width = Math.round((x1 - x0) * 1.35) + 'px';
  c.getContext('2d').drawImage(full, -l, -t);
  return c;
}
function figures(q) {
  return q.figs.map(f => {
    const slot = el('div', null, 'Loading table…');
    const [a, b, c, d] = f.box;
    crop(q.bank, f.page, [a - 2, b - 2, c + 2, d + 2], 'Table for this question, shown as a picture from the PDF')
      .then(n => slot.replaceChildren(n), () => { slot.textContent = `The table is on page ${f.page} of the PDF.`; });
    return slot;
  });
}

/* ---------- setup ---------- */
const prefs = { mode: 'practice', count: 20, level: '', order: 'mixed', time: 0, from: 'all', off: [], ...store.get('prefs', {}) };
const save = () => store.set('prefs', prefs);
const missed = new Set(store.get('missed', []));
let run = null, ticking = 0;

function pool() {
  return banks.filter(b => b.on).flatMap(b => b.questions).filter(q =>
    !prefs.off.includes(q.topic) && (!prefs.level || q.level === prefs.level) && (prefs.from === 'all' || missed.has(q.id)));
}
function select(label, key, options, after) {
  const s = el('select', { id: 'set-' + key, onchange: () => { prefs[key] = typeof options[0][0] === 'number' ? +s.value : s.value; save(); after(); } },
    options.map(([v, t]) => el('option', { value: v, selected: v === prefs[key] }, t)));
  return el('label', null, label, s);
}

const ART = 'BEDACBEDBACD';
function hero() {
  return el('section.hero', null,
    el('div', null,
      el('h1', null, 'Add a test bank PDF and take it as a quiz'),
      el('p', null, 'The page reads the questions, tables, answer key and explanations straight from the file. Your PDF stays in this browser.'),
      el('div.drop', null,
        el('button.btn', { type: 'button', disabled: !!busy, onclick: () => fileInput.click() }, banks.length ? 'Add another PDF' : 'Choose PDFs'),
        el('span', { id: 'busy' }, busy || 'or drop them here'))),
    el('div.sheetart', { 'aria-hidden': 'true' }, [...ART].map((a, i) =>
      el('div', null, el('b', null, i + 1), [...'ABCDE'].map(l => el(l === a && i < 9 ? 'i.on' : 'i', null, l))))));
}

function setup() {
  run = null; clearInterval(ticking);
  $('#where').textContent = '';
  const body = el('section.setup');
  app.replaceChildren(hero(), body);
  const resume = store.get('run', null);
  if (resume && !busy) {
    const known = new Map(banks.flatMap(b => b.questions).map(q => [q.id, q]));
    const qs = resume.ids.map(id => known.get(id));
    if (qs.length && qs.every(Boolean)) body.append(el('div.row', null,
      el('p', null, `You have an unfinished quiz: ${Object.keys(resume.picks).length} of ${qs.length} answered.`),
      el('button.btn', { type: 'button', onclick: () => { run = { ...resume, qs }; quiz(); } }, 'Continue'),
      el('button.link', { type: 'button', onclick: () => { store.set('run', null); setup(); } }, 'Discard')));
  }
  for (const n of notes) body.append(el('p', { role: 'alert' }, 'Could not use ' + n));
  if (!banks.length) {
    if (!notes.length) body.append(el('p.notice', null, 'Works with multiple-choice PDFs that have an answer key: the correct letter in bold, an "Answer: B" line, or a list of answers at the end.'));
    return;
  }

  const go = el('button.btn', { type: 'button', onclick: start });
  const tally = el('p.meta');
  const count = el('input', { type: 'number', id: 'set-count', min: 1, oninput: () => { prefs.count = Math.max(1, Math.floor(+count.value) || 1); save(); update(); } });
  count.value = prefs.count;
  const everything = el('button.link', { type: 'button', onclick: () => { prefs.count = count.value = pool().length; save(); update(); } }, 'Use all');
  function update() {
    const n = pool().length, use = Math.min(n, prefs.count);
    go.disabled = !n; go.textContent = n ? `Start ${plural(use, 'question')}` : 'Start';
    tally.textContent = n ? `${plural(n, 'question')} match your choices.`
      : prefs.from === 'missed' ? 'No missed questions match. Switch to all questions.' : 'Nothing matches. Select a file, topic or difficulty.';
    count.max = n; everything.hidden = !n;
    timeRow.hidden = prefs.mode !== 'exam';
  }
  const timeRow = select('Time limit', 'time', [[0, 'No limit'], [60, '1 minute a question'], [90, '1.5 minutes a question'], [120, '2 minutes a question']], update);

  const topicBox = el('div.stack');
  function topics() {
    const n = new Map();
    for (const b of banks) if (b.on) for (const q of b.questions) if (q.topic) n.set(q.topic, (n.get(q.topic) || 0) + 1);
    const names = [...n.keys()].sort();
    const set = off => { prefs.off = off; save(); topics(); update(); };
    topicBox.replaceChildren(...(names.length < 2 ? [] : [
      el('div.row', null, el('h2', null, 'Topics'),
        el('button.link', { type: 'button', onclick: () => set([]) }, 'All'),
        el('button.link', { type: 'button', onclick: () => set(names) }, 'None')),
      el('div.chips', null, names.map(t => {
        const b = el('button', { type: 'button', 'aria-pressed': !prefs.off.includes(t), onclick: () => {
          prefs.off = prefs.off.includes(t) ? prefs.off.filter(x => x !== t) : [...prefs.off, t];
          b.setAttribute('aria-pressed', !prefs.off.includes(t)); save(); update();
        } }, `${t} (${n.get(t)})`);
        return b;
      }))]));
  }
  const levels = [...new Set(banks.flatMap(b => b.questions.map(q => q.level)))].filter(Boolean).sort();
  if (!levels.includes(prefs.level)) prefs.level = '';
  if (!missed.size) prefs.from = 'all';
  const mode = (v, t, d) => el('label', null,
    el('input', { type: 'radio', name: 'mode', value: v, checked: prefs.mode === v, onchange: () => { prefs.mode = v; save(); update(); } }),
    el('span', null, el('b', null, t), el('span', null, d)));

  body.append(
    el('div', null, banks.map(b => el('div.bank', null,
      el('label', null, el('input', { type: 'checkbox', checked: b.on, onchange: e => { b.on = e.target.checked; topics(); update(); } }), b.name),
      el('span', null, plural(b.questions.length, 'question') + (b.skipped ? `, ${b.skipped} left out (no answer found)` : '')),
      el('button.link', { type: 'button', 'aria-label': 'Remove ' + b.name, onclick: async () => {
        banks.splice(banks.indexOf(b), 1); await tx('readwrite', s => s.delete(b.id)); setup();
      } }, 'Remove')))),
    el('fieldset.modes', null, el('legend.sr', null, 'Mode'),
      mode('practice', 'Practice', 'See the answer and explanation after each question.'),
      mode('exam', 'Exam', 'Answer everything first, then get your score.')),
    el('div.opts', null,
      el('label', null, 'Number of questions', count),
      select('Order', 'order', [['mixed', 'Shuffled'], ['file', 'Same as the PDF']], update),
      levels.length > 1 && select('Difficulty', 'level', [['', 'All levels'], ...levels.map(l => [l, l])], update),
      missed.size > 0 && select('Questions from', 'from', [['all', 'All questions'], ['missed', `Only ones I missed (${missed.size})`]], update),
      timeRow),
    topicBox,
    el('div.row', null, go, everything, tally));
  topics(); update();
}

/* ---------- quiz ---------- */
function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
function begin(qs, mode, time) {
  run = { qs, ids: qs.map(q => q.id), mode, at: 0, picks: {}, flags: {}, ends: time ? Date.now() + time * 1000 * qs.length : 0 };
  quiz();
}
function start() {
  let qs = pool();
  if (prefs.order === 'mixed') shuffle(qs);
  qs = qs.slice(0, prefs.count);
  begin(qs, prefs.mode, prefs.mode === 'exam' ? prefs.time : 0);
}
const keep = () => { const { qs, ...r } = run; store.set('run', r); };
const isRight = (q, r = run) => r.picks[q.id] === q.answer;
function mark(q) {
  if (isRight(q)) missed.delete(q.id); else missed.add(q.id);
  store.set('missed', [...missed]);
}

function clock() {
  clearInterval(ticking);
  const draw = () => {
    if (!run || run.done) return clearInterval(ticking);
    let t = `${run.at + 1} of ${run.qs.length}`;
    if (run.ends) {
      const s = Math.max(0, Math.round((run.ends - Date.now()) / 1000));
      if (!s) return finish();
      t += `, ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} left`;
    }
    $('#where').textContent = t;
  };
  if (run.ends) ticking = setInterval(draw, 1000);
  draw();
}

function choices(q, shown, pick) {
  return el('div.choices', null, q.opts.map(o => {
    const mine = run.picks[q.id] === o.letter, right = o.letter === q.answer;
    const cls = shown ? (right ? '.ok' : mine ? '.no' : '') : '';
    return el('button.choice' + cls, { type: 'button', disabled: shown, 'aria-pressed': mine, onclick: () => pick?.(o.letter) },
      el('span.bub', null, o.letter), el('span', null, rich(o.runs)),
      shown && (right ? el('span.tag', null, mine ? 'Your answer, correct' : 'Correct') : mine ? el('span.tag', null, 'Your answer') : null));
  }));
}
function explain(q) {
  const { page, top, bottom } = q.at;
  const more = el('button.link', { type: 'button', onclick: async () => {
    more.disabled = true;
    try { more.replaceWith(await crop(q.bank, page, [20, bottom, 596, top], `Question ${q.num} as printed on page ${page} of the PDF`)); }
    catch { more.textContent = `See page ${page} of the PDF`; }
  } }, 'Show it in the PDF');
  return el('div.why', null,
    el('h3', null, !run.picks[q.id] ? `Not answered. The answer is ${q.answer}.` : isRight(q) ? 'Correct' : `The answer is ${q.answer}`),
    paras(q.why), more);
}
const about = q => [`${q.bank.name}, question ${q.num}`, q.topic, q.level].filter(Boolean).join(' · ');

function quiz(focus) {
  keep(); clock();
  const q = run.qs[run.at], practice = run.mode === 'practice', shown = practice && !!run.picks[q.id];
  const last = run.at === run.qs.length - 1;
  const go = i => { run.at = i; quiz('stem'); scrollTo(0, 0); };
  const left = run.qs.filter(x => !run.picks[x.id]).length;
  const end = el('button.btn' + (left ? '.alt' : ''), { type: 'button', onclick: () => {
    if (!left || end.dataset.sure) return finish();
    end.dataset.sure = 1; end.textContent = `${left} unanswered. Finish anyway?`;
  } }, practice ? 'Finish' : 'Submit exam');
  const pick = l => {
    if (practice && run.picks[q.id]) return;
    run.picks[q.id] = l;
    if (practice) { mark(q); say(isRight(q) ? 'Correct' : `Incorrect. The answer is ${q.answer}.`); }
    quiz(practice ? 'next' : l);
  };
  const oldList = $('.sheet ol')?.scrollTop || 0;
  const list = el('ol', null, run.qs.map((x, i) => {
    const p = run.picks[x.id];
    return el('li', null, el('button', { type: 'button', 'aria-current': i === run.at ? 'true' : null,
      'aria-label': `Question ${i + 1}, ${p ? 'answered ' + p : 'not answered'}${run.flags[x.id] ? ', flagged' : ''}`, onclick: () => go(i) },
      el('span.n', null, i + 1),
      x.opts.map(o => {
        const on = p === o.letter, c = !on ? '' : !practice ? '.on' : isRight(x) ? '.ok' : '.no';
        return el('span.dot' + c, null, o.letter);
      }),
      run.flags[x.id] && el('span.flagged', null, 'Flag')));
  }));
  const next = last
    ? el('button.btn', { type: 'button', id: 'next', disabled: practice && !shown, onclick: () => (left ? end.click() || end.scrollIntoView({ block: 'center' }) : finish()) }, practice ? 'See results' : 'Submit exam')
    : el('button.btn', { type: 'button', id: 'next', onclick: () => go(run.at + 1) }, practice && !shown ? 'Skip' : 'Next');
  const stem = el('div.stem', { tabIndex: -1 }, paras(q.stem.slice(0, 1)), figures(q), paras(q.stem.slice(1)));
  app.replaceChildren(el('section.quiz', null,
    el('article', null,
      el('p.meta', null, about(q)), stem,
      choices(q, shown, pick),
      shown && explain(q),
      el('div.row.nav', null,
        el('button.btn.alt', { type: 'button', disabled: !run.at, onclick: () => go(run.at - 1) }, 'Back'),
        el('button.link', { type: 'button', 'aria-pressed': !!run.flags[q.id], onclick: () => { run.flags[q.id] = !run.flags[q.id]; quiz(); } }, run.flags[q.id] ? 'Remove flag' : 'Flag for later'),
        next)),
    el('aside.sheet', { 'aria-label': 'Answer sheet' },
      el('h2', null, el('span', null, 'Answer sheet'), el('span', null, `${run.qs.length - left}/${run.qs.length}`)), list, end)));
  list.scrollTop = oldList;
  const cur = list.querySelector('[aria-current]');
  if (list.scrollHeight > list.clientHeight + 4) {
    const y = cur.offsetTop - list.offsetTop;
    if (y < list.scrollTop || y > list.scrollTop + list.clientHeight - 40) list.scrollTop = y - list.clientHeight / 2;
  }
  if (focus === 'stem') stem.focus({ preventScroll: true });
  else if (focus === 'next') $('#next').focus({ preventScroll: true });
  else if (focus) app.querySelectorAll('.choice')[focus.charCodeAt(0) - 65]?.focus({ preventScroll: true });
}

addEventListener('keydown', e => {
  if (!run || run.done || e.ctrlKey || e.metaKey || e.altKey || /INPUT|SELECT/.test(e.target.tagName)) return;
  const k = e.key.toUpperCase();
  if (/^[A-H]$/.test(k)) app.querySelectorAll('.choice')[k.charCodeAt(0) - 65]?.click();
  else if (e.key === 'ArrowRight' && run.at < run.qs.length - 1) $('#next').click();
  else if (e.key === 'ArrowLeft') app.querySelector('.nav .btn')?.click();
});

/* ---------- results ---------- */
function finish() {
  run.done = true; clearInterval(ticking); store.set('run', null);
  const { qs } = run, good = qs.filter(q => isRight(q)), bad = qs.filter(q => !isRight(q));
  if (run.mode === 'exam') qs.forEach(mark);
  $('#where').textContent = 'Results';
  const topics = new Map();
  for (const q of qs) { const t = topics.get(q.topic || q.bank.name) || [0, 0]; t[1]++; if (isRight(q)) t[0]++; topics.set(q.topic || q.bank.name, t); }
  const rows = [...topics].sort((a, b) => a[1][0] / a[1][1] - b[1][0] / b[1][1] || b[1][1] - a[1][1]);
  const list = el('div');
  const show = qsNow => list.replaceChildren(...qsNow.map(q => el('article.item', null,
    el('p.meta', null, about(q)),
    el('div.stem', null, paras(q.stem.slice(0, 1)), figures(q), paras(q.stem.slice(1))),
    choices(q, true), explain(q))));
  const chip = (t, set, on) => el('button', { type: 'button', 'aria-pressed': on, onclick: e => {
    e.currentTarget.parentNode.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b === e.currentTarget)); show(set);
  } }, `${t} (${set.length})`);
  const { mode } = run;
  app.replaceChildren(
    el('section.score', null, el('strong', null, Math.round(good.length / qs.length * 100) + '%'),
      el('h1', null, `${good.length} of ${qs.length} correct`)),
    el('section.results', null,
      el('div.row', null,
        bad.length > 0 && el('button.btn', { type: 'button', onclick: () => begin(shuffle([...bad]), mode, 0) }, `Retry ${bad.length} missed`),
        el('button.btn.alt', { type: 'button', onclick: setup }, 'New quiz')),
      rows.length > 1 && el('div', null, el('h2', null, 'Score by topic, weakest first'),
        rows.map(([t, [a, b]]) => { const f = el('b'); f.style.width = a / b * 100 + '%'; return el('div.bar', null, el('span', null, t), el('span', null, `${a}/${b}`), el('i', null, f)); })),
      el('div', null, el('div.row', null, el('h2', null, 'Review'),
        el('div.chips', null, chip('Missed', bad, bad.length > 0), chip('All', qs, !bad.length))), list)));
  show(bad.length ? bad : qs);
  scrollTo(0, 0);
}

$('#home').onclick = () => setup();

/* ---------- start-up: reopen the PDFs added last time ---------- */
setup();
const saved = await tx('readonly', s => s.getAll()) || [];
if (saved.length) {
  busy = 'Opening your saved PDFs…'; setup();
  for (const f of saved) try { await addBank(f.id, f.name, f.data); } catch (e) { notes.push(`${f.name}: ${e.message}.`); }
  busy = ''; setup();
}
