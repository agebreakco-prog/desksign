// Read-back check: compares what staff meant to say with what the signing
// avatar's output reads back as (avatar video -> IRIS 5 recognition -> English).
// Pure functions, no DOM, so they run in the browser and in node tests.

const NUMBER_WORDS = {
  zero: 0, none: 0, one: 1, once: 1, a: null, two: 2, twice: 2, three: 3, thrice: 3, four: 4, five: 5,
  six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14,
  fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30,
  forty: 40, fifty: 50, sixty: 60, hundred: 100, half: 0.5,
};

// Words that flip the meaning of an instruction if they get lost.
const NEGATIONS = new Set(['not', 'no', 'never', "don't", 'dont', "doesn't", "can't", 'cannot', "won't",
  "isn't", "aren't", "shouldn't", 'without', 'avoid', 'stop']);

const UNITS = new Set(['mg', 'ml', 'pill', 'pills', 'tablet', 'tablets', 'capsule', 'capsules', 'drop', 'drops',
  'dose', 'doses', 'day', 'days', 'daily', 'week', 'weeks', 'weekly', 'hour', 'hours', 'minute', 'minutes',
  'month', 'months', 'morning', 'evening', 'night', 'bedtime', 'noon', 'am', 'pm', 'dollar', 'dollars', 'euro',
  'euros', 'cents', 'floor', 'room', 'window', 'door']);

const DAYS = new Set(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'today',
  'tomorrow', 'tonight', 'yesterday']);

const STOP = new Set(['the', 'a', 'an', 'is', 'are', 'am', 'be', 'to', 'of', 'and', 'or', 'in', 'on', 'at', 'for',
  'it', 'this', 'that', 'your', 'you', 'i', 'we', 'my', 'me', 'please', 'with', 'here', 'there', 'will', 'can',
  'do', 'does', 'have', 'has', 'so', 'but', 'if', 'by', 'up', 'just', 'now', 'ok', 'okay', 'hello', 'hi']);

export function tokens(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/(\d)([a-z])/g, '$1 $2') // 500mg -> 500 mg
    .split(/[^a-z0-9'.:]+/)
    .map((t) => t.replace(/^[.':]+|[.':]+$/g, ''))
    .filter(Boolean);
}

// Crude stemmer: enough to match pill/pills, taking/take, refilled/refill.
export function stem(w) {
  if (w.length <= 3) return w;
  return w.replace(/(ing|ed|es|s)$/, '') || w;
}

function numberValue(t) {
  if (/^\d+(\.\d+)?$/.test(t)) return Number(t);
  if (/^\d{1,2}:\d{2}$/.test(t)) return t; // clock time kept as string
  if (t in NUMBER_WORDS && NUMBER_WORDS[t] !== null) return NUMBER_WORDS[t];
  return undefined;
}

// Pull out the things that must survive translation.
export function criticalItems(text) {
  const toks = tokens(text);
  const items = [];
  const seen = new Set();
  const add = (kind, key, label) => {
    const id = kind + ':' + key;
    if (seen.has(id)) return;
    seen.add(id);
    items.push({ kind, key, label });
  };
  toks.forEach((t) => {
    const n = numberValue(t);
    if (n !== undefined) add('number', String(n), t);
    else if (NEGATIONS.has(t)) add('negation', 'neg', t);
    else if (UNITS.has(t)) add('unit', stem(t), t);
    else if (DAYS.has(t)) add('day', t, t);
  });
  // Marked terms: *Amoxicillin* or capitalised words that are not sentence starts.
  const marked = String(text || '').match(/\*([^*]+)\*/g) || [];
  marked.forEach((m) => { const w = m.slice(1, -1).trim(); add('term', w.toLowerCase(), w); });
  const words = String(text || '').replace(/\*[^*]+\*/g, '').split(/\s+/);
  words.forEach((w, i) => {
    const clean = w.replace(/[^A-Za-z-]/g, '');
    const prev = i > 0 ? words[i - 1] : '';
    const sentenceStart = i === 0 || /[.!?:]$/.test(prev);
    const low = clean.toLowerCase();
    if (clean.length > 2 && /^[A-Z][a-z]/.test(clean) && !sentenceStart && !DAYS.has(low) && !UNITS.has(low)) {
      add('term', clean.toLowerCase(), clean);
    }
  });
  return items;
}

// Small synonym groups so harmless rewordings are not flagged.
const SYNONYMS = [
  ['restroom', 'bathroom', 'toilet', 'washroom'],
  ['medicine', 'medication', 'meds', 'drug'],
  ['doctor', 'dr', 'physician'],
  ['hello', 'hi', 'hey'],
  ['pill', 'tablet', 'capsule'],
];
const CANON = new Map();
SYNONYMS.forEach((g) => g.forEach((w) => CANON.set(stem(w), stem(g[0]))));
const canon = (w) => CANON.get(w) || w;

function contentStems(text) {
  return new Set(tokens(text).filter((t) => !STOP.has(t) && numberValue(t) === undefined).map((t) => canon(stem(t))));
}

// Compare intended text with the read-back. Returns a verdict and per-item detail.
export function compare(intended, readBack) {
  const items = criticalItems(intended);
  const rbToks = tokens(readBack);
  const rbNums = new Set(rbToks.map(numberValue).filter((n) => n !== undefined).map(String));
  const rbStems = new Set(rbToks.map(stem));
  const rbNeg = rbToks.some((t) => NEGATIONS.has(t));

  const checked = items.map((it) => {
    let ok;
    if (it.kind === 'number') ok = rbNums.has(it.key);
    else if (it.kind === 'negation') ok = rbNeg;
    else if (it.kind === 'term') ok = it.key.split(/\s+/).every((w) => rbStems.has(stem(w)));
    else ok = rbStems.has(it.key) || rbStems.has(stem(it.key)) || [...rbStems].some((w) => canon(w) === canon(stem(it.key)));
    return { ...it, ok };
  });

  // A negation that appears in the read-back but was never intended is also dangerous.
  const intendedNeg = items.some((i) => i.kind === 'negation');
  const addedNegation = rbNeg && !intendedNeg;

  const a = contentStems(intended);
  const b = contentStems(readBack);
  let hit = 0;
  a.forEach((w) => { if (b.has(w)) hit += 1; });
  const overlap = a.size ? hit / a.size : 1;

  // Long content words (usually the key noun: allergies, prescription) must come back.
  const lostKeyWords = [...a].filter((w) => w.length >= 6 && !b.has(w));

  const missing = checked.filter((c) => !c.ok);
  const severe = missing.some((c) => c.kind === 'number' || c.kind === 'negation') || addedNegation;
  let verdict = 'clear';
  if (severe) verdict = 'risky';
  else if (missing.length || lostKeyWords.length || overlap < 0.7) verdict = 'check';

  return {
    verdict,
    overlap: Math.round(overlap * 100) / 100,
    items: checked,
    missing,
    addedNegation,
    lostKeyWords,
    // What to show as a large text card next to the avatar when not clear.
    card: verdict === 'clear' ? [] : checked.map((c) => c.label),
  };
}

export const VERDICT_TEXT = {
  clear: 'Reads back clearly',
  check: 'Check wording: some words did not come back',
  risky: 'Risky: a number or a "not" was lost. Show the text card too.',
};
