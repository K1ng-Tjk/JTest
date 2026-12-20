import fs from 'node:fs';
import vm from 'node:vm';

const file = 'android/app/src/main/assets/index.html';
const html = fs.readFileSync(file, 'utf8');
const seed = html.match(/<script id="seed-data" type="application\/json">([\s\S]*?)<\/script>/);
const state = html.match(/<script id="embedded-state" type="application\/json">([\s\S]*?)<\/script>/);
if (!seed || !state) throw new Error('Embedded question bank or app state is missing.');

const tests = JSON.parse(seed[1]);
const publishedBank = JSON.parse(fs.readFileSync('tests.json', 'utf8'));
if (JSON.stringify(publishedBank) !== JSON.stringify(tests)) throw new Error('tests.json does not match the APK question bank.');
JSON.parse(state[1]);
if (!Array.isArray(tests) || tests.length !== 5) throw new Error(`Expected 5 subjects; found ${tests?.length ?? 'invalid'}.`);

let total = 0;
const ids = new Set();
const warnings = [];
const signatures = new Map();
let duplicateQuestionCount = 0;
for (const test of tests) {
  if (!test.id || !test.name || !Array.isArray(test.questions)) throw new Error('Invalid subject record.');
  for (const q of test.questions) {
    total++;
    if (!q.id || ids.has(q.id)) throw new Error(`Missing or duplicate question id: ${q.id}`);
    ids.add(q.id);
    if (typeof q.question !== 'string' || !q.question.trim()) throw new Error(`Empty question: ${q.id}`);
    const norm = value => String(value ?? '').normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, ' ').trim();
    const signature = JSON.stringify({
      type: q.type,
      question: norm(q.question),
      options: (q.options || []).map(o => [norm(o.label), norm(o.value)]).sort((a,b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
      correct: Array.isArray(q.correct) ? [...q.correct].sort() : q.correct,
      pairs: (q.pairs || []).map(p => [norm(p.left), norm(p.right)]).sort((a,b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
    });
    if (signatures.has(signature)) {
      duplicateQuestionCount++;
      warnings.push(`Duplicate question ${q.id} repeats ${signatures.get(signature)}`);
    } else signatures.set(signature, q.id);

    if (q.type === 'single' || q.type === 'multi') {
      if (!Array.isArray(q.options) || q.options.length < 2) throw new Error(`Invalid options: ${q.id}`);
      const values = q.options.map(o => String(o.value));
      if (new Set(values).size !== values.length || q.options.some(o => typeof o.label !== 'string' || !o.label.trim())) {
        throw new Error(`Duplicate or empty answer options: ${q.id}`);
      }
      const correct = Array.isArray(q.correct) ? q.correct : [q.correct];
      if (!correct.length || correct.some(v => !values.includes(String(v)))) throw new Error(`Invalid answer key: ${q.id}`);
      if (q.type === 'single' && correct.length !== 1) throw new Error(`Single-choice question has multiple keys: ${q.id}`);
    } else if (q.type === 'matching') {
      if (!Array.isArray(q.pairs) || q.pairs.length < 2 || q.pairs.some(p => !p.left?.trim?.() || !p.right?.trim?.())) {
        throw new Error(`Invalid matching pairs: ${q.id}`);
      }
      const left = q.pairs.map(p => p.left.trim().toLocaleLowerCase());
      const right = q.pairs.map(p => p.right.trim().toLocaleLowerCase());
      if (new Set(left).size !== left.length || new Set(right).size !== right.length) {
        warnings.push(`Ambiguous repeated matching item: ${q.id} — ${q.question}`);
      }
    } else {
      throw new Error(`Unknown question type "${q.type}" in ${q.id}`);
    }
  }
}
if (total !== 845) throw new Error(`Expected 845 questions; found ${total}.`);

const executableScripts = [...html.matchAll(/<script(?![^>]*type="application\/json")[^>]*>([\s\S]*?)<\/script>/gi)];
for (let i = 0; i < executableScripts.length; i++) new vm.Script(executableScripts[i][1], { filename: `inline-script-${i}.js` });

for (const required of [
  "function gradeFor(pct)",
  "grade:'FX'",
  "grade.grade==='FX'",
  "id=\"retakeTest\"",
  "function prepareQuestionForSession",
  "function persistSession",
  "function renderMatching",
  'id="languageSelect"',
  'const UI_TRANSLATIONS=',
  '"tg"',
  '"en"'
]) {
  if (!html.includes(required)) throw new Error(`Required feature missing: ${required}`);
}


function declaration(name) {
  const start = html.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`Missing function: ${name}`);
  const open = html.indexOf('{', start);
  let depth = 0, quote = '', escaped = false;
  for (let i = open; i < html.length; i++) {
    const ch = html[i];
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === '{') depth++;
    if (ch === '}' && --depth === 0) return html.slice(start, i + 1);
  }
  throw new Error(`Unclosed function: ${name}`);
}

const gradeContext = {};
vm.runInNewContext(declaration('gradeFor'), gradeContext);
for (const [score, expected] of [[44.99,'F'],[45,'FX'],[49.99,'FX'],[50,'D'],[95,'A']]) {
  const actual = gradeContext.gradeFor(score).grade;
  if (actual !== expected) throw new Error(`Grade boundary ${score}: expected ${expected}, got ${actual}`);
}

const logicContext = {};
vm.runInNewContext([declaration('shuffle'), declaration('prepareQuestionForSession')].join('\n'), logicContext);
for (const test of tests) for (const q of test.questions) {
  if (q.type !== 'single' && q.type !== 'multi') continue;
  const copy = logicContext.prepareQuestionForSession(q);
  const originalCorrect = Array.isArray(q.correct) ? q.correct : [q.correct];
  const expectedLabels = originalCorrect.map(key => q.options.find(o => o.value === key).label).sort();
  const actualLabels = (Array.isArray(copy.correct) ? copy.correct : [copy.correct])
    .map(key => copy.options.find(o => o.value === key).label).sort();
  if (JSON.stringify(expectedLabels) !== JSON.stringify(actualLabels)) throw new Error(`Answer key changed after randomization: ${q.id}`);
}

console.log(`PASS: ${tests.length} subjects, ${total} source records, ${total-duplicateQuestionCount} unique questions, answer keys, grade boundaries, answer randomization, JSON and JavaScript syntax.`);
if (warnings.length) {
  console.warn(`WARNING: ${warnings.length} data-quality warnings (duplicate questions or ambiguous matching pairs):`);
  for (const warning of warnings) console.warn(' - ' + warning);
}
