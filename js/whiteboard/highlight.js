/* Code block syntax colours: 19 languages, each with its own palettes and keywords. */

export const CODE_SIZE = 13;
export const CODE_LINE = 19;
export const CODE_PAD = 14;
export const CODE_HEAD = 28;
export const CODE_FONT = 'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace';
const CHAR_W = 7.85;

function set(list) {
  return new Set(String(list).split(/\s+/).filter(Boolean));
}

function escRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const NUM = String.raw`\b(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?)\b`;
const ID = String.raw`[A-Za-z_$][A-Za-z0-9_$]*`;

function stringPattern(q) {
  if (q === '`') return '`(?:' + String.raw`\\[\s\S]` + '|[^`\\\\])*`?';
  const qe = escRe(q);
  return qe + String.raw`(?:\\[\s\S]|[^` + qe + String.raw`\\\n])*` + qe + '?';
}

const DEFS = {
  javascript: {
    label: 'JavaScript',
    c: { bg: '#0d1526', bar: '#141f35', fg: '#dbe6f5', com: '#64748b', kw: '#f472b6', str: '#86efac', num: '#fdba74', fn: '#7dd3fc', type: '#fcd34d', accent: '#f472b6' },
    line: '//', block: ['/*', '*/'], quotes: ["'", '"', '`'],
    kw: 'const let var function return if else for while do switch case break continue new class extends super this typeof instanceof in of async await try catch finally throw delete void yield import export from default static get set true false null undefined',
    types: 'Array Object String Number Boolean Promise Map Set WeakMap WeakSet Date Math JSON console window document Error RegExp Symbol BigInt Intl fetch setTimeout clearTimeout setInterval clearInterval requestAnimationFrame localStorage parseInt parseFloat isNaN isFinite encodeURI decodeURI encodeURIComponent decodeURIComponent alert confirm prompt URL URLSearchParams Response Request Headers FormData Blob File FileReader Image Audio Event CustomEvent HTMLElement Node Element AbortController crypto navigator queueMicrotask structuredClone atob btoa',
  },
  typescript: {
    label: 'TypeScript',
    c: { bg: '#0f1230', bar: '#181d46', fg: '#e0e7ff', com: '#6b7280', kw: '#60a5fa', str: '#a7f3d0', num: '#fca5a5', fn: '#fde047', type: '#c4b5fd', accent: '#60a5fa' },
    line: '//', block: ['/*', '*/'], quotes: ["'", '"', '`'],
    kw: 'const let var function return if else for while do switch case break continue new class extends super this typeof instanceof in of async await try catch finally throw delete void yield import export from default static get set true false null undefined interface type enum implements namespace declare abstract readonly public private protected as keyof infer satisfies is unknown never any string number boolean void',
    types: 'Array Object String Number Boolean Promise Map Set Record Partial Required Readonly Pick Omit Date Math JSON console window document Error RegExp Symbol BigInt Intl fetch setTimeout',
  },
  python: {
    label: 'Python',
    c: { bg: '#0b1a24', bar: '#102833', fg: '#d7ecf3', com: '#5f7d8c', kw: '#38bdf8', str: '#a3e635', num: '#fbbf24', fn: '#f472b6', type: '#f9a8d4', accent: '#facc15' },
    line: '#', triple: ['"""', "'''"], extra: [{ re: String.raw`@[A-Za-z_][\w.]*`, k: 'fn' }],
    kw: 'def class return if elif else for while in not and or is None True False import from as with try except finally raise lambda yield pass break continue global nonlocal assert del async await match case self',
    types: 'print len range str int float list dict tuple set bool bytes object type Exception ValueError TypeError KeyError super open enumerate zip map filter sum min max sorted abs any all isinstance input hash hex oct bin chr ord repr format callable getattr setattr hasattr issubclass divmod pow round id eval exec next iter reversed frozenset bytearray',
  },
  pseudocode: {
    label: 'Pseudocode',
    c: { bg: '#101a1c', bar: '#172629', fg: '#e2f0ee', com: '#5f8680', kw: '#5eead4', str: '#fde68a', num: '#fdba74', fn: '#93c5fd', type: '#f0abfc', accent: '#5eead4' },
    line: '//', ci: true, quotes: ["'", '"'],
    kw: 'BEGIN END IF THEN ELSE ELIF ENDIF FOR TO STEP BY DO WHILE ENDWHILE REPEAT UNTIL FUNCTION PROCEDURE ENDFUNCTION ENDPROCEDURE RETURN CALL PRINT INPUT OUTPUT READ WRITE SET DECLARE CONSTANT VAR AND OR NOT TRUE FALSE CASE OF OTHERWISE SWITCH ENDSWITCH BREAK CONTINUE EACH IN FROM MOD DIV XOR LENGTH',
    types: 'INTEGER REAL STRING BOOLEAN ARRAY LIST MAP SET CHAR FLOAT DOUBLE OBJECT NULL NONE',
  },
  html: {
    label: 'HTML',
    c: { bg: '#1a1014', bar: '#27171e', fg: '#f3e8e6', com: '#8b7373', kw: '#fb7185', str: '#86efac', num: '#fdba74', fn: '#fbbf24', type: '#fca5a5', accent: '#fb923c' },
    custom: [
      { re: String.raw`<!--[\s\S]*?(?:-->|$)`, k: 'com' },
      { re: String.raw`<!DOCTYPE[^>]*>`, k: 'type' },
      { re: String.raw`</?[A-Za-z][\w:-]*`, k: 'kw' },
      { re: String.raw`[A-Za-z_:][\w:.-]*(?==)`, k: 'type' },
      { re: String.raw`"[^"]*"`, k: 'str' },
      { re: String.raw`'[^']*'`, k: 'str' },
      { re: String.raw`&[a-zA-Z#0-9]+;`, k: 'num' },
    ],
  },
  css: {
    label: 'CSS',
    c: { bg: '#0c1a18', bar: '#122823', fg: '#d9f2ec', com: '#5e8a80', kw: '#2dd4bf', str: '#fde68a', num: '#f0abfc', fn: '#f9a8d4', type: '#93c5fd', accent: '#2dd4bf' },
    custom: [
      { re: String.raw`/\*[\s\S]*?(?:\*/|$)`, k: 'com' },
      { re: String.raw`"[^"]*"|'[^']*'`, k: 'str' },
      { re: String.raw`@[A-Za-z-]+`, k: 'kw' },
      { re: String.raw`!important\b`, k: 'kw' },
      { re: String.raw`#[0-9a-fA-F]{3,8}\b`, k: 'num' },
      { re: String.raw`[.#][A-Za-z_][\w-]*`, k: 'fn' },
      { re: String.raw`-?[A-Za-z-]+(?=\s*:)`, k: 'type' },
      { re: String.raw`[-+]?\d*\.?\d+(?:px|em|rem|%|vh|vw|vmin|vmax|s|ms|deg|fr|pt|ch)?`, k: 'num' },
    ],
  },
  json: {
    label: 'JSON',
    c: { bg: '#14121f', bar: '#1f1b33', fg: '#eee9ff', com: '#7c7895', kw: '#a78bfa', str: '#6ee7b7', num: '#fcd34d', fn: '#c4b5fd', type: '#93c5fd', accent: '#a78bfa' },
    custom: [
      { re: String.raw`"(?:\\.|[^"\\])*"(?=\s*:)`, k: 'kw' },
      { re: String.raw`"(?:\\.|[^"\\])*"`, k: 'str' },
      { re: String.raw`\b(?:true|false|null)\b`, k: 'kw' },
      { re: String.raw`-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b`, k: 'num' },
    ],
  },
  sql: {
    label: 'SQL',
    c: { bg: '#170f24', bar: '#231738', fg: '#efe6ff', com: '#7f7194', kw: '#e879f9', str: '#86efac', num: '#fbbf24', fn: '#38bdf8', type: '#fcd34d', accent: '#e879f9' },
    line: '--', block: ['/*', '*/'], quotes: ["'"], ci: true,
    kw: 'SELECT FROM WHERE INSERT INTO VALUES UPDATE SET DELETE CREATE TABLE ALTER DROP INDEX VIEW JOIN INNER LEFT RIGHT FULL OUTER ON GROUP BY ORDER HAVING LIMIT OFFSET AS AND OR NOT NULL IS IN LIKE ILIKE BETWEEN DISTINCT UNION ALL CASE WHEN THEN ELSE END PRIMARY KEY FOREIGN REFERENCES DEFAULT UNIQUE CHECK EXISTS GRANT REVOKE BEGIN COMMIT ROLLBACK RETURNING WITH ASC DESC',
    types: 'COUNT SUM AVG MIN MAX COALESCE NOW UUID TEXT INT INTEGER BIGINT BOOLEAN JSONB TIMESTAMPTZ DATE VARCHAR NUMERIC SERIAL',
  },
  java: {
    label: 'Java',
    c: { bg: '#1c130c', bar: '#2b1d13', fg: '#f6ead9', com: '#8a735f', kw: '#fb923c', str: '#a3e635', num: '#facc15', fn: '#60a5fa', type: '#fca5a5', accent: '#fb923c' },
    line: '//', block: ['/*', '*/'], extra: [{ re: String.raw`@[A-Za-z_]\w*`, k: 'type' }],
    kw: 'public private protected class interface extends implements static final void new return if else for while do switch case break continue try catch finally throw throws import package this super instanceof abstract synchronized volatile transient native boolean byte char short int long float double true false null var record enum default yield',
    types: 'String Integer Long Double Float Boolean Character Object List ArrayList Map HashMap Set HashSet Arrays System Math Exception RuntimeException Thread Runnable println printf print parseInt parseDouble valueOf toString equals hashCode length',
  },
  cpp: {
    label: 'C/C++',
    c: { bg: '#0e1622', bar: '#162134', fg: '#dbe7f6', com: '#64809a', kw: '#93c5fd', str: '#86efac', num: '#fdba74', fn: '#fde047', type: '#f0abfc', accent: '#60a5fa' },
    line: '//', block: ['/*', '*/'], extra: [{ re: String.raw`^\s*#\s*[a-z]+`, k: 'kw' }],
    kw: 'include define if ifdef ifndef endif int float double char void bool auto const constexpr static struct class public private protected virtual override return if else for while do switch case break continue new delete try catch throw namespace using template typename this true false nullptr union enum sizeof',
    types: 'std string vector map unordered_map set pair size_t uint32_t int64_t printf scanf malloc free sizeof',
  },
  csharp: {
    label: 'C#',
    c: { bg: '#160f22', bar: '#211733', fg: '#eadfff', com: '#7d6f96', kw: '#c084fc', str: '#6ee7b7', num: '#fbbf24', fn: '#60a5fa', type: '#5eead4', accent: '#c084fc' },
    line: '//', block: ['/*', '*/'], extra: [{ re: String.raw`\[[A-Za-z_]\w*(?:\([^)\n]*\))?\]`, k: 'type' }],
    kw: 'using namespace class struct interface public private protected internal static readonly const void int string bool var new return if else for foreach while do switch case break continue try catch finally throw async await override virtual abstract sealed partial record enum true false null this base get set in out ref',
    types: 'Console List Dictionary Task IEnumerable String Int32 Double Boolean Object DateTime Guid Linq Exception WriteLine Write ReadLine Parse TryParse Format Join',
  },
  go: {
    label: 'Go',
    c: { bg: '#08202b', bar: '#0d2d3c', fg: '#d6f0fa', com: '#58808f', kw: '#22d3ee', str: '#86efac', num: '#fbbf24', fn: '#fde68a', type: '#93c5fd', accent: '#22d3ee' },
    line: '//', block: ['/*', '*/'], quotes: ['"', '`'],
    kw: 'package import func var const type struct interface map chan go defer return if else for range switch case default break continue select true false nil goto fallthrough',
    types: 'string int int8 int16 int32 int64 uint uint8 uint16 uint32 uint64 float32 float64 bool byte rune error make new len cap append copy delete panic recover fmt Println Printf Sprintf Scanf Errorf len cap',
  },
  rust: {
    label: 'Rust',
    c: { bg: '#1f120c', bar: '#2d1b12', fg: '#f5e6dc', com: '#8a6f5f', kw: '#fb7185', str: '#fde68a', num: '#fdba74', fn: '#38bdf8', type: '#a7f3d0', accent: '#fb7185' },
    line: '//', block: ['/*', '*/'],
    kw: 'fn let mut const static struct enum trait impl pub use mod crate super self Self return if else match for while loop in break continue as ref move where unsafe async await dyn true false',
    types: 'String str i8 i16 i32 i64 i128 u8 u16 u32 u64 f32 f64 bool char usize isize Vec Option Some None Result Ok Err Box HashMap println eprintln vec format assert matches',
  },
  php: {
    label: 'PHP',
    c: { bg: '#10142b', bar: '#181e42', fg: '#dfe4ff', com: '#6c769e', kw: '#818cf8', str: '#86efac', num: '#fbbf24', fn: '#f472b6', type: '#7dd3fc', accent: '#818cf8' },
    line: '//', block: ['/*', '*/'], extra: [{ re: String.raw`<\?php|\?>`, k: 'kw' }, { re: String.raw`\$[A-Za-z_]\w*`, k: 'type' }],
    kw: 'function class public private protected static return if else elseif foreach as while do switch case break continue echo print new try catch finally throw use namespace extends implements interface array isset unset empty true false null fn match abstract final const',
    types: 'string int float bool array object callable iterable self parent void mixed strlen str_replace explode implode count array_push json_encode json_decode preg_match sprintf printf',
  },
  ruby: {
    label: 'Ruby',
    c: { bg: '#200f18', bar: '#301723', fg: '#f7dfe8', com: '#8f6b7a', kw: '#f43f5e', str: '#86efac', num: '#fbbf24', fn: '#f0abfc', type: '#fda4af', accent: '#f43f5e' },
    line: '#', extra: [{ re: String.raw`@@?[A-Za-z_]\w*|\$[A-Za-z_]\w*`, k: 'type' }],
    kw: 'def end class module if elsif else unless while until for in do return yield begin rescue ensure raise puts require true false nil self super then when case',
    types: 'attr_accessor attr_reader attr_writer String Integer Float Array Hash Symbol puts print length each map select reject inject',
  },
  swift: {
    label: 'Swift',
    c: { bg: '#22120d', bar: '#321b13', fg: '#fbe6dc', com: '#9a7562', kw: '#fb923c', str: '#a3e635', num: '#fbbf24', fn: '#f472b6', type: '#fdba74', accent: '#f97316' },
    line: '//', block: ['/*', '*/'],
    kw: 'import func var let class struct enum protocol extension return if else guard for while repeat switch case default break continue in as is try catch throw throws do defer public private fileprivate internal static final override init deinit true false nil self Self weak lazy async await',
    types: 'String Int Double Float Bool Array Dictionary Set Optional Void URL Date print guard',
  },
  kotlin: {
    label: 'Kotlin',
    c: { bg: '#13122b', bar: '#1d1b40', fg: '#e4e2ff', com: '#74719c', kw: '#a78bfa', str: '#6ee7b7', num: '#fbbf24', fn: '#38bdf8', type: '#f0abfc', accent: '#a78bfa' },
    line: '//', block: ['/*', '*/'],
    kw: 'fun val var class object interface data sealed enum return if else when for while do break continue in is as try catch finally throw import package public private protected internal open override companion suspend lazy true false null this super',
    types: 'String Int Long Double Float Boolean List MutableList Map Set Array Any Unit Pair Triple println print',
  },
  bash: {
    label: 'Bash',
    c: { bg: '#0c140c', bar: '#132313', fg: '#dcecdc', com: '#668066', kw: '#4ade80', str: '#fde68a', num: '#fdba74', fn: '#7dd3fc', type: '#86efac', accent: '#4ade80' },
    line: '#', extra: [{ re: String.raw`\$[A-Za-z_]\w*|\$\{[^}\n]*\}`, k: 'type' }, { re: String.raw`(?<!\w)--?[A-Za-z][\w-]*`, k: 'fn' }],
    kw: 'if then elif else fi for in do done while until case esac function return export local readonly source echo cd exit set unset sudo apt npm node python git curl true false',
    types: 'PATH HOME PWD USER SHELL',
  },
  markdown: {
    label: 'Markdown',
    c: { bg: '#15151a', bar: '#1f1f27', fg: '#e8e8ef', com: '#767684', kw: '#f472b6', str: '#7dd3fc', num: '#fbbf24', fn: '#fde047', type: '#a5b4fc', accent: '#e879f9' },
    custom: [
      { re: String.raw`^#{1,6}[^\n]*`, k: 'kw' },
      { re: '^```[^\\n]*', k: 'com' },
      { re: String.raw`^>.*`, k: 'com' },
      { re: '`[^`\\n]+`', k: 'str' },
      { re: String.raw`\*\*[^*\n]+\*\*|__[^_\n]+__`, k: 'fn' },
      { re: String.raw`\[[^\]\n]+\]\([^)\n]+\)`, k: 'str' },
      { re: String.raw`^\s*(?:[-*+]|\d+\.)\s`, k: 'num' },
      { re: String.raw`\*[^*\n]+\*|_[^_\n]+_`, k: 'type' },
    ],
  },
};

const COMPILED = {};

for (const id of Object.keys(DEFS)) {
  const def = DEFS[id];
  const pats = [];
  if (def.custom) {
    for (const p of def.custom) pats.push(p);
  } else {
    if (def.block) pats.push({ re: escRe(def.block[0]) + String.raw`[\s\S]*?(?:` + escRe(def.block[1]) + '|$)', k: 'com' });
    if (def.line) pats.push({ re: escRe(def.line) + '[^\\n]*', k: 'com' });
    if (def.extra) for (const p of def.extra) pats.push(p);
    for (const t of def.triple || []) pats.push({ re: escRe(t) + String.raw`[\s\S]*?(?:` + escRe(t) + '|$)', k: 'str' });
    for (const q of def.quotes || ["'", '"']) pats.push({ re: stringPattern(q), k: 'str' });
    pats.push({ re: NUM, k: 'num' });
    pats.push({ re: ID, k: 'id' });
  }
  COMPILED[id] = {
    c: { ...def.c, punct: def.c.punct || def.c.fg },
    kw: set(def.kw || ''),
    types: set(def.types || ''),
    ci: !!def.ci,
    src: pats.map((p) => `(${p.re})`).join('|'),
    kinds: pats.map((p) => p.k),
  };
}

export const LANG_LIST = Object.keys(DEFS).map((id) => ({ id, label: DEFS[id].label }));

export function langLabel(langId) {
  return (DEFS[langId] || DEFS.javascript).label;
}

export function paletteOf(langId) {
  return (COMPILED[langId] || COMPILED.javascript).c;
}

function tokenize(code, L) {
  const tokens = [];
  if (!code) return tokens;
  const re = new RegExp(L.src, 'gm');
  let m;
  let last = 0;
  while ((m = re.exec(code)) !== null) {
    if (m[0] === '') {
      re.lastIndex += 1;
      continue;
    }
    const start = m.index;
    if (start > last) tokens.push({ t: code.slice(last, start), c: L.c.fg });
    let idx = 0;
    for (let i = 1; i < m.length; i += 1) {
      if (m[i] !== undefined) {
        idx = i - 1;
        break;
      }
    }
    const text = m[0];
    let key = L.kinds[idx];
    if (key === 'id') {
      if (L.kw.has(text) || (L.ci && L.kw.has(text.toUpperCase()))) key = 'kw';
      else if (L.types.has(text) || (L.ci && L.types.has(text.toUpperCase()))) key = 'type';
      else {
        let j = re.lastIndex;
        while (j < code.length && (code[j] === ' ' || code[j] === '\t')) j += 1;
        let p = start - 1;
        while (p >= 0 && (code[p] === ' ' || code[p] === '\t')) p -= 1;
        // Calls like print( and methods like list.push get the function colour.
        key = code[j] === '(' || code[p] === '.' ? 'fn' : 'fg';
      }
    }
    tokens.push({ t: text, c: L.c[key] || L.c.fg });
    last = re.lastIndex;
  }
  if (last < code.length) tokens.push({ t: code.slice(last), c: L.c.fg });
  const merged = [];
  for (const tok of tokens) {
    const prev = merged[merged.length - 1];
    if (prev && prev.c === tok.c) prev.t += tok.t;
    else merged.push({ t: tok.t, c: tok.c });
  }
  return merged;
}

/** Coloured tokens for the code, ready to draw line by line. */
export function highlight(code, langId) {
  const L = COMPILED[langId] || COMPILED.javascript;
  return tokenize(String(code ?? ''), L);
}

/** Split coloured tokens into lines (each line is an array of { t, c }). */
export function highlightLines(code, langId) {
  const tokens = highlight(code, langId);
  const lines = [[]];
  for (const tok of tokens) {
    const parts = tok.t.split('\n');
    for (let i = 0; i < parts.length; i += 1) {
      if (i > 0) lines.push([]);
      if (parts[i]) lines[lines.length - 1].push({ t: parts[i].replace(/\t/g, '  '), c: tok.c });
    }
  }
  return lines;
}

/**
 * Split coloured logical lines into wrapped visual lines.
 * Each item is { tokens, num } where num is the 1-based logical line number
 * on the first row of that line and 0 on continuation rows.
 */
export function wrapCodeLines(lines, maxCols) {
  const limit = Math.max(8, Math.floor(Number(maxCols) || 1));
  const out = [];
  for (let li = 0; li < lines.length; li += 1) {
    const line = lines[li] || [];
    let tokens = [];
    let col = 0;
    let first = true;
    const flush = () => {
      out.push({ tokens, num: first ? li + 1 : 0 });
      tokens = [];
      col = 0;
      first = false;
    };
    if (!line.length) {
      out.push({ tokens: [], num: li + 1 });
      continue;
    }
    for (const tok of line) {
      const text = String(tok.t ?? '');
      for (let i = 0; i < text.length; i += 1) {
        if (col >= limit) flush();
        const ch = text[i];
        const prev = tokens[tokens.length - 1];
        if (prev && prev.c === tok.c) prev.t += ch;
        else tokens.push({ t: ch, c: tok.c });
        col += 1;
      }
    }
    flush();
  }
  return out;
}

/** Size of a code block in world units. Width caps at 1080; long lines get clipped. */
export function measureCode(code, langId) {
  const lines = highlightLines(code, langId);
  let maxCol = 1;
  for (const line of lines) {
    let col = 0;
    for (const tok of line) col += tok.t.length;
    if (col > maxCol) maxCol = col;
  }
  const shownCols = Math.min(maxCol, 118);
  const gutter = lines.length > 1 ? String(lines.length).length * 8 + 14 : 0;
  const width = Math.max(240, Math.min(1080, 24 + gutter + shownCols * CHAR_W + 24));
  const height = CODE_HEAD + CODE_PAD * 2 + Math.max(1, lines.length) * CODE_LINE;
  return { lines, width, height, maxCol, gutter };
}
