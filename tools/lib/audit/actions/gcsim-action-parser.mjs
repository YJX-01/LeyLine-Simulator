import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

export const GCSIM_KEY_ALIASES = {
  kaedeharakazuha: 'kazuha',
  kamisatoayaka: 'ayaka',
  kamisatoayato: 'ayato',
  raidenshogun: 'raiden',
  sangonomiyakokomi: 'kokomi',
  kujousara: 'sara',
  shikanoinheizou: 'heizou',
  aratakiitto: 'itto',
  yaemiko: 'yaemiko',
  kukishinobu: 'kuki',
  yumemizukimizuki: 'mizuki',
  hutao: 'hutao',
  yunjin: 'yunjin',
};

export const GCSIM_PR_REFS = {
  nefer: 'origin/pr-3285',
  kachina: 'origin/pr-2697',
};

export const GCSIM_ACTION_TO_CANCEL = {
  ActionAttack: 'normal',
  ActionCharge: 'charged',
  ActionLowPlunge: 'plunge',
  ActionHighPlunge: 'plunge',
  ActionSkill: 'skill',
  ActionBurst: 'burst',
  ActionDash: 'dash',
  ActionJump: 'jump',
  ActionWalk: 'walk',
  ActionSwap: 'swap',
  ActionAim: 'aim',
};

const TRAVELER_ELEMENTS = ['anemo', 'geo', 'electro', 'dendro', 'hydro', 'pyro', 'cryo'];
const ACTION_FILE_NAMES = [
  'attack.go',
  'charge.go',
  'aimed.go',
  'plunge.go',
  'skill.go',
  'burst.go',
  'dash.go',
  'jump.go',
  'walk.go',
];

export function resolveTravelerInfo(charId) {
  const match = charId.match(/^(aether|lumine)(?:-(anemo|geo|electro|dendro|hydro|pyro|cryo))?$/);
  if (!match) return null;
  const [, sibling, element] = match;
  if (!element || !TRAVELER_ELEMENTS.includes(element)) return null;
  return { sibling, element, gender: sibling === 'aether' ? 0 : 1 };
}

function isRelevantAuxFile(fn) {
  return fn === 'config.yml' || (fn.endsWith('.go') && !fn.endsWith('_test.go'));
}

function readLocalGoFiles(dir, files, includeAuxiliary) {
  const list = includeAuxiliary ? readdirSync(dir).filter(isRelevantAuxFile) : ACTION_FILE_NAMES;
  for (const fn of list) {
    const full = resolve(dir, fn);
    if (existsSync(full)) files[fn] = readFileSync(full, 'utf8');
  }
}

function readPrGoFiles(gcsimRoot, ref, key, files, includeAuxiliary) {
  let list = ACTION_FILE_NAMES;
  if (includeAuxiliary) {
    try {
      const out = execFileSync(
        'git',
        ['-C', gcsimRoot, 'ls-tree', '--name-only', ref, `internal/characters/${key}/`],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
      );
      list = out.split(/\r?\n/).map(s => s.split('/').pop()).filter(fn => fn && isRelevantAuxFile(fn));
    } catch {
      list = ACTION_FILE_NAMES;
    }
  }
  for (const fn of list) {
    try {
      const txt = execFileSync(
        'git',
        ['-C', gcsimRoot, 'show', `${ref}:internal/characters/${key}/${fn}`],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
      );
      if (txt) files[fn] = txt;
    } catch {
      // file absent on branch
    }
  }
}

function isStubActionFile(txt) {
  return /\bInitAbilSlice\(\s*0\s*\)/.test(txt) && /not implemented/i.test(txt);
}

export function loadGcsimFilesForCharacter(root, charId, options = {}) {
  const gcsimRoot = resolve(root, '.references/gcsim');
  const kqmsimRoot = resolve(root, '.references/kqmsim');
  if (!existsSync(gcsimRoot) && !existsSync(kqmsimRoot)) return null;

  const includeAuxiliary = Boolean(options.includeAuxiliary);
  const files = {};
  let sourcePrefix = '';
  let key = GCSIM_KEY_ALIASES[charId] ?? charId;
  let gender = null;

  const traveler = resolveTravelerInfo(charId);
  if (traveler) {
    gender = traveler.gender;
    key = `traveler/common/${traveler.element}`;
    const commonDir = resolve(gcsimRoot, 'internal/characters/traveler/common', traveler.element);
    const siblingDir = resolve(gcsimRoot, 'internal/characters/traveler', traveler.element, traveler.sibling);
    if (existsSync(commonDir)) {
      sourcePrefix = `gcsim:internal/characters/traveler/common/${traveler.element}`;
      const list = includeAuxiliary
        ? readdirSync(commonDir).filter(fn => fn.endsWith('.go') && !fn.endsWith('_test.go'))
        : ACTION_FILE_NAMES;
      for (const fn of list) {
        const full = resolve(commonDir, fn);
        if (existsSync(full)) files[fn] = readFileSync(full, 'utf8');
      }
    }
    if (includeAuxiliary && existsSync(siblingDir)) {
      readLocalGoFiles(siblingDir, files, true);
    }
  } else {
    const charDir = resolve(gcsimRoot, 'internal/characters', key);
    const kqmDir = resolve(kqmsimRoot, 'internal/characters', key);
    if (existsSync(charDir)) {
      sourcePrefix = `gcsim:internal/characters/${key}`;
      readLocalGoFiles(charDir, files, includeAuxiliary);
      if (existsSync(kqmDir)) {
        for (const [fn, txt] of Object.entries(files)) {
          if (!isStubActionFile(txt)) continue;
          const kqmFile = resolve(kqmDir, fn);
          if (existsSync(kqmFile)) files[fn] = readFileSync(kqmFile, 'utf8');
        }
      }
    } else if (GCSIM_PR_REFS[charId] && existsSync(gcsimRoot)) {
      const ref = GCSIM_PR_REFS[charId];
      sourcePrefix = `gcsim:${ref}:internal/characters/${key}`;
      readPrGoFiles(gcsimRoot, ref, key, files, includeAuxiliary);
    } else if (existsSync(kqmDir)) {
      sourcePrefix = `kqmsim:internal/characters/${key}`;
      readLocalGoFiles(kqmDir, files, includeAuxiliary);
    }
  }

  if (Object.keys(files).length === 0) return null;
  return { key, gender, sourcePrefix, files };
}

export function stripGoComments(code) {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');
}

function findMatchingBrace(str, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < str.length; i++) {
    if (str[i] === '{') {
      depth++;
    } else if (str[i] === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function splitTopLevelCommas(str) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === '{' || ch === '(' || ch === '[') {
      depth++;
    } else if (ch === '}' || ch === ')' || ch === ']') {
      depth--;
    } else if (ch === ',' && depth === 0) {
      parts.push(str.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = str.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

/**
 * Safe recursive-descent arithmetic evaluator supporting:
 * - numbers including Go leading-dot floats (.03, .5)
 * - +, -, *, / and parentheses
 * - symbol table lookup (constants & scalar vars)
 * - 1D / 2D array indexing: arr[i], arr[i][j], arr[i][len(arr[i])-1]
 */
export function evalGoNumericExpr(rawExpr, env = { scalars: {}, arrays: {} }) {
  if (!rawExpr) return null;
  let expr = stripGoComments(String(rawExpr)).trim();
  if (!expr) return null;

  expr = expr.replace(/len\(\s*([A-Za-z_]\w*)(?:\[([^\]]+)\])?\s*\)/g, (_, name, idxExpr) => {
    const arr = env.arrays?.[name];
    if (!Array.isArray(arr)) return 'NaN';
    if (idxExpr === undefined) return String(arr.length);
    const idx = evalGoNumericExpr(idxExpr, env);
    if (idx === null || !Array.isArray(arr[Math.trunc(idx)])) return 'NaN';
    return String(arr[Math.trunc(idx)].length);
  });

  for (let pass = 0; pass < 4; pass++) {
    const next = expr.replace(/\b([A-Za-z_]\w*)\[([^\[\]]+)\](?:\[([^\[\]]+)\])?/g, (full, name, i1, i2) => {
      const arr = env.arrays?.[name];
      if (!Array.isArray(arr)) return full;
      const idx1 = evalGoNumericExpr(i1, env);
      if (idx1 === null) return full;
      const v1 = arr[Math.trunc(idx1)];
      if (i2 === undefined) return typeof v1 === 'number' ? String(v1) : full;
      if (!Array.isArray(v1)) return full;
      const idx2 = evalGoNumericExpr(i2, env);
      if (idx2 === null) return full;
      const v2 = v1[Math.trunc(idx2)];
      return typeof v2 === 'number' ? String(v2) : full;
    });
    if (next === expr) break;
    expr = next;
  }

  const tokens = [];
  let pos = 0;
  while (pos < expr.length) {
    const ch = expr[pos];
    if (/\s/.test(ch)) {
      pos++;
      continue;
    }
    const numMatch = expr.slice(pos).match(/^(?:\d+(?:\.\d*)?|\.\d+)/);
    if (numMatch) {
      tokens.push({ type: 'num', value: Number(numMatch[0]) });
      pos += numMatch[0].length;
      continue;
    }
    const idMatch = expr.slice(pos).match(/^[A-Za-z_]\w*/);
    if (idMatch) {
      const val = env.scalars?.[idMatch[0]];
      if (typeof val !== 'number' || !Number.isFinite(val)) return null;
      tokens.push({ type: 'num', value: val });
      pos += idMatch[0].length;
      continue;
    }
    if ('+-*/()'.includes(ch)) {
      tokens.push({ type: ch, value: ch });
      pos++;
      continue;
    }
    return null;
  }
  if (!tokens.length) return null;

  let cursor = 0;
  const peek = () => tokens[cursor];
  const consume = () => tokens[cursor++];

  function parseAddSub() {
    let left = parseMulDiv();
    if (left === null) return null;
    while (peek() && (peek().type === '+' || peek().type === '-')) {
      const op = consume().type;
      const right = parseMulDiv();
      if (right === null) return null;
      left = op === '+' ? left + right : left - right;
    }
    return left;
  }

  function parseMulDiv() {
    let left = parseUnary();
    if (left === null) return null;
    while (peek() && (peek().type === '*' || peek().type === '/')) {
      const op = consume().type;
      const right = parseUnary();
      if (right === null) return null;
      if (op === '/' && right === 0) return null;
      left = op === '*' ? left * right : left / right;
    }
    return left;
  }

  function parseUnary() {
    if (peek()?.type === '+') {
      consume();
      return parseUnary();
    }
    if (peek()?.type === '-') {
      consume();
      const v = parseUnary();
      return v === null ? null : -v;
    }
    return parsePrimary();
  }

  function parsePrimary() {
    const t = peek();
    if (!t) return null;
    if (t.type === 'num') {
      consume();
      return t.value;
    }
    if (t.type === '(') {
      consume();
      const v = parseAddSub();
      if (v === null || peek()?.type !== ')') return null;
      consume();
      return v;
    }
    return null;
  }

  const result = parseAddSub();
  if (result === null || cursor !== tokens.length || !Number.isFinite(result)) return null;
  return result;
}

function parseBoolLiteral(str) {
  const s = stripGoComments(str).trim();
  if (s === 'true') return true;
  if (s === 'false') return false;
  return null;
}

function parse1DNumericArray(body, env) {
  const out = [];
  for (const part of splitTopLevelCommas(body)) {
    if (!part) continue;
    const val = evalGoNumericExpr(part, env);
    if (val === null) return null;
    out.push(val);
  }
  return out;
}

function parse2DNumericArray(body, env) {
  const rows = [];
  for (const part of splitTopLevelCommas(body)) {
    if (!part) continue;
    if (!part.startsWith('{') || !part.endsWith('}')) return null;
    const inner = parse1DNumericArray(part.slice(1, -1), env);
    if (!inner) return null;
    rows.push(inner);
  }
  return rows;
}

function parse1DBoolArray(body) {
  const out = [];
  for (const part of splitTopLevelCommas(body)) {
    if (!part) continue;
    const val = parseBoolLiteral(part);
    if (val === null) return null;
    out.push(val);
  }
  return out;
}

function parse2DBoolArray(body) {
  const rows = [];
  for (const part of splitTopLevelCommas(body)) {
    if (!part) continue;
    if (!part.startsWith('{') || !part.endsWith('}')) return null;
    const inner = parse1DBoolArray(part.slice(1, -1));
    if (!inner) return null;
    rows.push(inner);
  }
  return rows;
}

/**
 * Build a numeric & array symbol table for a Go file (or combined package files).
 */
export function buildGoSymbolEnv(code) {
  const clean = stripGoComments(code);
  const env = { scalars: {}, arrays: {}, boolArrays: {} };
  const pendingScalars = [];

  for (const m of clean.matchAll(/\bconst\s+([A-Za-z_]\w*)\s*(?:(?:int|float64)\s*)?=\s*([^\n;]+)/g)) {
    pendingScalars.push([m[1], m[2].trim()]);
  }
  for (const m of clean.matchAll(/\bconst\s*\(([\s\S]*?)\)/g)) {
    let iotaVal = 0;
    for (const line of m[1].split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const eq = trimmed.match(/^([A-Za-z_]\w*)\s*(?:[A-Za-z_][\w.*]*\s*)?=\s*(.+)$/);
      if (eq) {
        if (/\biota\b/.test(eq[2])) env.scalars[eq[1]] = iotaVal++;
        else pendingScalars.push([eq[1], eq[2].trim()]);
      } else if (/^[A-Za-z_]\w*$/.test(trimmed)) {
        env.scalars[trimmed] = iotaVal++;
      }
    }
  }
  for (const m of clean.matchAll(/^\s*([A-Za-z_]\w*)\s*=\s*([^\n{}[\]]+)$/gm)) {
    if (!pendingScalars.some(([k]) => k === m[1])) {
      pendingScalars.push([m[1], m[2].trim()]);
    }
  }

  for (let pass = 0; pass < 5; pass++) {
    let progress = false;
    for (const [name, expr] of pendingScalars) {
      if (Object.hasOwn(env.scalars, name)) continue;
      const val = evalGoNumericExpr(expr, env);
      if (val !== null) {
        env.scalars[name] = val;
        progress = true;
      }
    }
    if (!progress) break;
  }

  const arrayDeclRe = /\b([A-Za-z_]\w*)\s*=\s*(\[\](?:\[\])?(?:int|float64|bool))\{/g;
  for (const m of clean.matchAll(arrayDeclRe)) {
    const [, name, typeSpec] = m;
    const braceStart = m.index + m[0].length - 1;
    const braceEnd = findMatchingBrace(clean, braceStart);
    if (braceEnd < 0) continue;
    const body = clean.slice(braceStart + 1, braceEnd);
    if (typeSpec === '[]int' || typeSpec === '[]float64') {
      const parsed = parse1DNumericArray(body, env);
      if (parsed) env.arrays[name] = parsed;
    } else if (typeSpec === '[][]int' || typeSpec === '[][]float64') {
      const parsed = parse2DNumericArray(body, env);
      if (parsed) env.arrays[name] = parsed;
    } else if (typeSpec === '[]bool') {
      const parsed = parse1DBoolArray(body);
      if (parsed) env.boolArrays[name] = parsed;
    } else if (typeSpec === '[][]bool') {
      const parsed = parse2DBoolArray(body);
      if (parsed) env.boolArrays[name] = parsed;
    }
  }

  for (const [name, expr] of pendingScalars) {
    if (Object.hasOwn(env.scalars, name)) continue;
    const val = evalGoNumericExpr(expr, env);
    if (val !== null) env.scalars[name] = val;
  }

  return env;
}

export function parseSingleCancelBlock(code, varExpr, env) {
  const clean = stripGoComments(code);
  const escaped = varExpr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const abilMatch = clean.match(new RegExp(`${escaped}\\s*=\\s*frames\\.InitAbilSlice\\(([^)]+)\\)`));
  const normMatch = clean.match(new RegExp(`${escaped}\\s*=\\s*frames\\.InitNormalCancelSlice\\(([^,]+),([^)]+)\\)`));

  let anim = null;
  const cancels = {};

  if (abilMatch) {
    anim = evalGoNumericExpr(abilMatch[1], env);
  } else if (normMatch) {
    const hitmark = evalGoNumericExpr(normMatch[1], env);
    anim = evalGoNumericExpr(normMatch[2], env);
    if (hitmark !== null) {
      const h = Math.round(hitmark);
      cancels.aim = h;
      cancels.skill = h;
      cancels.burst = h;
      cancels.dash = h;
      cancels.jump = h;
      cancels.swap = h;
    }
  }
  if (anim === null) return null;

  const animInt = Math.round(anim);
  const assignRe = new RegExp(`${escaped}\\[action\\.(\\w+)\\]\\s*=\\s*([^\\n;]+)`, 'g');
  for (const m of clean.matchAll(assignRe)) {
    const cancelKey = GCSIM_ACTION_TO_CANCEL[m[1]];
    const val = evalGoNumericExpr(m[2], env);
    if (cancelKey && val !== null) cancels[cancelKey] = Math.round(val);
  }
  return { anim: animInt, cancels };
}

function normalizeHaltFrames(raw) {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  // gcsim arrays store seconds (e.g. 0.03, 0.06, 0.09, 0.12), multiplied by 60 when passed to AttackInfo
  const framesVal = raw > 0 && raw < 1 ? raw * 60 : raw;
  return Number(framesVal.toFixed(3));
}

function extractFirstNumberVar(env, names) {
  for (const name of names) {
    if (typeof env.scalars[name] === 'number') return Math.round(env.scalars[name]);
  }
  return null;
}

function mergeFileEnv(pkgEnv, code) {
  const fileEnv = buildGoSymbolEnv(code);
  const env = {
    scalars: { ...pkgEnv.scalars, ...fileEnv.scalars },
    arrays: { ...pkgEnv.arrays, ...fileEnv.arrays },
    boolArrays: { ...pkgEnv.boolArrays, ...fileEnv.boolArrays },
  };
  return { fileEnv, env };
}

function extractPerStepMatrix(raw, gender, roundValues) {
  if (!Array.isArray(raw)) return [];
  const normalize = v => (roundValues ? Math.round(v) : v);
  if (gender !== null && Array.isArray(raw[gender]) && typeof raw[gender][0] === 'number') {
    return raw[gender].map(v => [normalize(v)]);
  }
  if (Array.isArray(raw[0])) {
    return raw.map(row => (roundValues ? row.map(normalize) : row));
  }
  if (typeof raw[0] === 'number') {
    return raw.map(v => [normalize(v)]);
  }
  return [];
}

function setRefEntry(entries, key, parsed, hit, lands, source, extra = {}) {
  entries.set(key, {
    anim: parsed.anim,
    hit,
    lands,
    cancels: parsed.cancels,
    hitlagHalt: null,
    source,
    ...extra,
  });
}

function parseNormalAttacks(refBundle, pkgEnv, entries) {
  const code = refBundle.files['attack.go'];
  if (!code) return;
  const { gender } = refBundle;
  const { env } = mergeFileEnv(pkgEnv, code);
  const source = `${refBundle.sourcePrefix}/attack.go`;
  const hitmarksPerStep = extractPerStepMatrix(env.arrays.attackHitmarks, gender, true);
  const haltPerStep = extractPerStepMatrix(
    env.arrays.attackHitlagHaltFrame ?? env.arrays.attackHitlagHaltFrames,
    gender,
    false,
  );

  for (let i = 0; i < 8; i++) {
    const varExpr = gender !== null ? `attackFrames[${gender}][${i}]` : `attackFrames[${i}]`;
    const parsed = parseSingleCancelBlock(code, varExpr, env)
      ?? (gender !== null ? parseSingleCancelBlock(code, `attackFrames[${i}]`, env) : null);
    if (!parsed) continue;
    const stepHitmarks = hitmarksPerStep[i] ?? null;
    const stepHalt = haltPerStep[i] ?? null;
    const haltVal = stepHalt && stepHalt.length === 1 ? normalizeHaltFrames(stepHalt[0]) : null;
    setRefEntry(
      entries,
      `normal:a${i + 1}`,
      parsed,
      stepHitmarks?.length ? stepHitmarks[stepHitmarks.length - 1] : null,
      stepHitmarks?.length > 1 ? stepHitmarks : null,
      source,
      {
        hitlagHalt: haltVal,
        hitlagHalts: stepHalt ? stepHalt.map(normalizeHaltFrames) : null,
      },
    );
  }
}

function parseChargedAttack(refBundle, pkgEnv, entries) {
  const code = refBundle.files['charge.go'];
  if (!code) return;
  const { gender } = refBundle;
  const { fileEnv, env } = mergeFileEnv(pkgEnv, code);
  const source = `${refBundle.sourcePrefix}/charge.go`;

  const parsed = (gender !== null ? parseSingleCancelBlock(code, `chargeFrames[${gender}]`, env) : null)
    ?? parseSingleCancelBlock(code, 'chargeFrames', env);
  if (!parsed) return;

  let chargeLands = null;
  if (Array.isArray(fileEnv.arrays.chargeHitmarks)) {
    const row = gender !== null && Array.isArray(fileEnv.arrays.chargeHitmarks[gender])
      ? fileEnv.arrays.chargeHitmarks[gender]
      : fileEnv.arrays.chargeHitmarks;
    if (typeof row[0] === 'number') chargeLands = row.map(v => Math.round(v));
  }
  const chargeHit = chargeLands?.length
    ? chargeLands[chargeLands.length - 1]
    : extractFirstNumberVar(fileEnv, ['chargeHitmark', 'hitmark']);

  setRefEntry(
    entries,
    'charged:charged',
    parsed,
    chargeHit,
    chargeLands && chargeLands.length > 1 ? chargeLands : null,
    source,
  );
}

function parseAimedShot(refBundle, pkgEnv, entries) {
  const code = refBundle.files['aimed.go'];
  if (!code) return;
  const { env } = mergeFileEnv(pkgEnv, code);
  const source = `${refBundle.sourcePrefix}/aimed.go`;

  const hitmarks = Array.isArray(env.arrays.aimedHitmarks)
    ? env.arrays.aimedHitmarks.map(v => Math.round(v))
    : [];
  const level0 = parseSingleCancelBlock(code, 'aimedFrames[0]', env);
  const level1 = parseSingleCancelBlock(code, 'aimedFrames[1]', env);
  const level2 = parseSingleCancelBlock(code, 'aimedFrames[2]', env);
  const single = parseSingleCancelBlock(code, 'aimedFrames', env);

  if (level0) setRefEntry(entries, 'aim:unaimed', level0, hitmarks[0] ?? null, null, source);
  if (level2) {
    if (level1) setRefEntry(entries, 'aim:aim-lv1', level1, hitmarks[1] ?? null, null, source);
    setRefEntry(entries, 'aim:aim', level2, hitmarks[2] ?? null, null, source);
  } else if (level1) {
    setRefEntry(entries, 'aim:aim', level1, hitmarks[1] ?? null, null, source);
  } else if (single) {
    const hit = hitmarks[0] ?? extractFirstNumberVar(env, ['aimedHitmark', 'hitmark']);
    setRefEntry(entries, 'aim:aim', single, hit, null, source);
  }
}

function parseSkillActions(refBundle, pkgEnv, entries) {
  const code = refBundle.files['skill.go'];
  if (!code) return;
  const { gender } = refBundle;
  const { fileEnv, env } = mergeFileEnv(pkgEnv, code);
  const source = `${refBundle.sourcePrefix}/skill.go`;

  const tapHit = extractFirstNumberVar(fileEnv, [
    'skillHitmark',
    'skillTapHitmark',
    'skillInitHitmark',
    'skillPressHitmark',
    'pressHitmark',
    'ousiaBubbleHitmark',
    'hitmark',
  ]);
  const holdHit = extractFirstNumberVar(fileEnv, ['skillHoldHitmark', 'holdHitmark']);

  const plain = (gender !== null ? parseSingleCancelBlock(code, `skillFrames[${gender}]`, env) : null)
    ?? parseSingleCancelBlock(code, 'skillFrames', env);
  if (plain) setRefEntry(entries, 'skill:tap', plain, tapHit, null, source);

  const ousia = parseSingleCancelBlock(code, 'skillFrames[ousia]', env);
  if (ousia) setRefEntry(entries, 'skill:tap', ousia, tapHit, null, source);

  const pneuma = parseSingleCancelBlock(code, 'skillFrames[pneuma]', env);
  if (pneuma) setRefEntry(entries, 'skill:pneuma', pneuma, null, null, source);

  const press = parseSingleCancelBlock(code, 'skillPressFrames', env)
    ?? parseSingleCancelBlock(code, 'skillTapFrames', env)
    ?? (gender === null ? parseSingleCancelBlock(code, 'skillFrames[0]', env) : null);
  if (press && !entries.has('skill:tap')) setRefEntry(entries, 'skill:tap', press, tapHit, null, source);

  const hold = parseSingleCancelBlock(code, 'skillHoldFrames', env)
    ?? (gender === null ? parseSingleCancelBlock(code, 'skillFrames[1]', env) : null);
  if (hold) setRefEntry(entries, 'skill:hold', hold, holdHit, null, source);

  const recast = parseSingleCancelBlock(code, 'skillRecastFrames', env);
  if (recast) setRefEntry(entries, 'skill:recast', recast, null, null, source);
}

function parseBurstAction(refBundle, pkgEnv, entries) {
  const code = refBundle.files['burst.go'];
  if (!code) return;
  const { gender } = refBundle;
  const { fileEnv, env } = mergeFileEnv(pkgEnv, code);
  const source = `${refBundle.sourcePrefix}/burst.go`;

  const parsed = (gender !== null ? parseSingleCancelBlock(code, `burstFrames[${gender}]`, env) : null)
    ?? parseSingleCancelBlock(code, 'burstFrames', env);
  if (!parsed) return;

  let burstLands = null;
  if (Array.isArray(fileEnv.arrays.burstHitmarks) && typeof fileEnv.arrays.burstHitmarks[0] === 'number') {
    burstLands = fileEnv.arrays.burstHitmarks.map(v => Math.round(v));
  }
  const burstHit = burstLands?.length
    ? burstLands[burstLands.length - 1]
    : extractFirstNumberVar(fileEnv, ['burstHitmark', 'hitmark']);

  setRefEntry(
    entries,
    'burst:burst',
    parsed,
    burstHit,
    burstLands && burstLands.length > 1 ? burstLands : null,
    source,
  );
}

function parsePlungeActions(refBundle, pkgEnv, entries) {
  const code = refBundle.files['plunge.go'];
  if (!code) return;
  const { env } = mergeFileEnv(pkgEnv, code);
  const source = `${refBundle.sourcePrefix}/plunge.go`;

  const high = parseSingleCancelBlock(code, 'highPlungeFrames', env);
  const low = parseSingleCancelBlock(code, 'lowPlungeFrames', env);
  const highHit = extractFirstNumberVar(env, ['highPlungeHitmark', 'plungeHitmark']);
  const lowHit = extractFirstNumberVar(env, ['lowPlungeHitmark']);
  if (high) setRefEntry(entries, 'plunge:plunge', high, highHit, null, source);
  if (low) setRefEntry(entries, 'plunge:low-plunge', low, lowHit, null, source);
}

function parseDashAction(refBundle, pkgEnv, entries) {
  const code = refBundle.files['dash.go'];
  if (!code) return;
  const { env } = mergeFileEnv(pkgEnv, code);
  const source = `${refBundle.sourcePrefix}/dash.go`;

  const dash = parseSingleCancelBlock(code, 'dashFrames', env);
  if (dash) {
    setRefEntry(entries, 'dash:dash', dash, extractFirstNumberVar(env, ['dashHitmark', 'hitmark']), null, source);
  }
}

export function parseGcsimReference(refBundle) {
  const entries = new Map();
  const allCode = Object.entries(refBundle.files)
    .filter(([fn]) => fn.endsWith('.go') && !fn.startsWith('zz_'))
    .map(([, txt]) => txt)
    .join('\n');
  const pkgEnv = buildGoSymbolEnv(allCode);

  parseNormalAttacks(refBundle, pkgEnv, entries);
  parseChargedAttack(refBundle, pkgEnv, entries);
  parseAimedShot(refBundle, pkgEnv, entries);
  parseSkillActions(refBundle, pkgEnv, entries);
  parseBurstAction(refBundle, pkgEnv, entries);
  parsePlungeActions(refBundle, pkgEnv, entries);
  parseDashAction(refBundle, pkgEnv, entries);
  return entries;
}
