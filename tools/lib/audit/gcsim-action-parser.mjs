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
  vodyanitsa: 'origin/pr-3274',
  linnea: 'origin/pr-2596',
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

export function resolveTravelerInfo(charId) {
  const match = charId.match(/^(aether|lumine)(?:-(anemo|geo|electro|dendro|hydro|pyro|cryo))?$/);
  if (!match) return null;
  const [, sibling, element] = match;
  if (!element || !TRAVELER_ELEMENTS.includes(element)) return null;
  return { sibling, element, gender: sibling === 'aether' ? 0 : 1 };
}

export function loadGcsimFilesForCharacter(root, charId, options = {}) {
  const gcsimRoot = resolve(root, '.references/gcsim');
  if (!existsSync(gcsimRoot)) return null;

  const includeAuxiliary = Boolean(options.includeAuxiliary);
  const actionFileNames = ['attack.go', 'charge.go', 'aimed.go', 'plunge.go', 'skill.go', 'burst.go', 'dash.go', 'jump.go', 'walk.go'];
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
        : actionFileNames;
      for (const fn of list) {
        const full = resolve(commonDir, fn);
        if (existsSync(full)) files[fn] = readFileSync(full, 'utf8');
      }
    }
    if (includeAuxiliary && existsSync(siblingDir)) {
      for (const fn of readdirSync(siblingDir)) {
        if (fn === 'config.yml' || (fn.endsWith('.go') && !fn.endsWith('_test.go'))) {
          files[fn] = readFileSync(resolve(siblingDir, fn), 'utf8');
        }
      }
    }
  } else {
    const charDir = resolve(gcsimRoot, 'internal/characters', key);
    if (existsSync(charDir)) {
      sourcePrefix = `gcsim:internal/characters/${key}`;
      const list = includeAuxiliary
        ? readdirSync(charDir).filter(fn => fn === 'config.yml' || (fn.endsWith('.go') && !fn.endsWith('_test.go')))
        : actionFileNames;
      for (const fn of list) {
        const full = resolve(charDir, fn);
        if (existsSync(full)) files[fn] = readFileSync(full, 'utf8');
      }
    } else if (GCSIM_PR_REFS[charId]) {
      const ref = GCSIM_PR_REFS[charId];
      sourcePrefix = `gcsim:${ref}:internal/characters/${key}`;
      let list = actionFileNames;
      if (includeAuxiliary) {
        try {
          const out = execFileSync(
            'git',
            ['-C', gcsimRoot, 'ls-tree', '--name-only', ref, `internal/characters/${key}/`],
            { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
          );
          list = out.split(/\r?\n/).map(s => s.split('/').pop()).filter(fn => fn && (fn === 'config.yml' || (fn.endsWith('.go') && !fn.endsWith('_test.go'))));
        } catch {
          list = actionFileNames;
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
    if (str[i] === '{') depth++;
    else if (str[i] === '}') {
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
    if (ch === '{' || ch === '(' || ch === '[') depth++;
    else if (ch === '}' || ch === ')' || ch === ']') depth--;
    else if (ch === ',' && depth === 0) {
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

  // Resolve len(ident) and len(ident[idx]) first
  expr = expr.replace(/len\(\s*([A-Za-z_]\w*)(?:\[([^\]]+)\])?\s*\)/g, (_, name, idxExpr) => {
    const arr = env.arrays?.[name];
    if (!Array.isArray(arr)) return 'NaN';
    if (idxExpr === undefined) return String(arr.length);
    const idx = evalGoNumericExpr(idxExpr, env);
    if (idx === null || !Array.isArray(arr[Math.trunc(idx)])) return 'NaN';
    return String(arr[Math.trunc(idx)].length);
  });

  // Resolve array element access: ident[a][b] or ident[a]
  for (let pass = 0; pass < 4; pass++) {
    const next = expr.replace(/\b([A-Za-z_]\w*)\[([^\[\]]+)\](?:\[([^\[\]]+)\])?/g, (full, name, i1, i2) => {
      const arr = env.arrays?.[name];
      if (!Array.isArray(arr)) return full;
      const idx1 = evalGoNumericExpr(i1, env);
      if (idx1 === null) return full;
      const v1 = arr[Math.trunc(idx1)];
      if (i2 === undefined) {
        return typeof v1 === 'number' ? String(v1) : full;
      }
      if (!Array.isArray(v1)) return full;
      const idx2 = evalGoNumericExpr(i2, env);
      if (idx2 === null) return full;
      const v2 = v1[Math.trunc(idx2)];
      return typeof v2 === 'number' ? String(v2) : full;
    });
    if (next === expr) break;
    expr = next;
  }

  // Tokenize numbers (including leading-dot .03), identifiers, operators, parens
  const tokens = [];
  let pos = 0;
  while (pos < expr.length) {
    const ch = expr[pos];
    if (/\s/.test(ch)) { pos++; continue; }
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
    if (peek()?.type === '+') { consume(); return parseUnary(); }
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
    if (t.type === 'num') { consume(); return t.value; }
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

  // Collect scalar const/var declarations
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
        if (/\biota\b/.test(eq[2])) {
          env.scalars[eq[1]] = iotaVal++;
        } else {
          pendingScalars.push([eq[1], eq[2].trim()]);
        }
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

  // Resolve scalars in multiple passes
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

  // Extract 1D and 2D numeric / bool arrays
  const arrayDeclRe = /\b([A-Za-z_]\w*)\s*=\s*(\[\](?:\[\])?(?:int|float64|bool))\{/g;
  for (const m of clean.matchAll(arrayDeclRe)) {
    const name = m[1];
    const typeSpec = m[2];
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

  // One more scalar pass in case scalars referenced arrays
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

export function parseGcsimReference(refBundle) {
  const entries = new Map();
  const gender = refBundle.gender;

  // Build shared package-level scalar/array env so cross-file constants work
  const allCode = Object.entries(refBundle.files)
    .filter(([fn]) => fn.endsWith('.go') && !fn.startsWith('zz_'))
    .map(([, txt]) => txt)
    .join('\n');
  const pkgEnv = buildGoSymbolEnv(allCode);

  // 1. Normal attacks (attack.go)
  if (refBundle.files['attack.go']) {
    const code = refBundle.files['attack.go'];
    const env = buildGoSymbolEnv(code);
    env.scalars = { ...pkgEnv.scalars, ...env.scalars };
    env.arrays = { ...pkgEnv.arrays, ...env.arrays };
    env.boolArrays = { ...pkgEnv.boolArrays, ...env.boolArrays };
    const source = `${refBundle.sourcePrefix}/attack.go`;

    let hitmarksPerStep = [];
    const rawHitmarks = env.arrays.attackHitmarks;
    if (Array.isArray(rawHitmarks)) {
      if (gender !== null && Array.isArray(rawHitmarks[gender]) && typeof rawHitmarks[gender][0] === 'number') {
        hitmarksPerStep = rawHitmarks[gender].map(v => [Math.round(v)]);
      } else if (Array.isArray(rawHitmarks[0])) {
        hitmarksPerStep = rawHitmarks.map(row => row.map(v => Math.round(v)));
      } else if (typeof rawHitmarks[0] === 'number') {
        hitmarksPerStep = rawHitmarks.map(v => [Math.round(v)]);
      }
    }

    let haltPerStep = [];
    const rawHalt = env.arrays.attackHitlagHaltFrame ?? env.arrays.attackHitlagHaltFrames;
    if (Array.isArray(rawHalt)) {
      if (gender !== null && Array.isArray(rawHalt[gender]) && typeof rawHalt[gender][0] === 'number') {
        haltPerStep = rawHalt[gender].map(v => [v]);
      } else if (Array.isArray(rawHalt[0])) {
        haltPerStep = rawHalt;
      } else if (typeof rawHalt[0] === 'number') {
        haltPerStep = rawHalt.map(v => [v]);
      }
    }

    for (let i = 0; i < 8; i++) {
      const varExpr = gender !== null ? `attackFrames[${gender}][${i}]` : `attackFrames[${i}]`;
      const parsed = parseSingleCancelBlock(code, varExpr, env)
        ?? (gender !== null ? parseSingleCancelBlock(code, `attackFrames[${i}]`, env) : null);
      if (!parsed) continue;
      const stepHitmarks = hitmarksPerStep[i] ?? null;
      const stepHalt = haltPerStep[i] ?? null;
      const haltVal = stepHalt && stepHalt.length === 1 ? normalizeHaltFrames(stepHalt[0]) : null;
      entries.set(`normal:a${i + 1}`, {
        anim: parsed.anim,
        hit: stepHitmarks?.length ? stepHitmarks[stepHitmarks.length - 1] : null,
        lands: stepHitmarks?.length > 1 ? stepHitmarks : null,
        cancels: parsed.cancels,
        hitlagHalt: haltVal,
        hitlagHalts: stepHalt ? stepHalt.map(normalizeHaltFrames) : null,
        source,
      });
    }
  }

  // 2. Charged attack (charge.go)
  if (refBundle.files['charge.go']) {
    const code = refBundle.files['charge.go'];
    const fileEnv = buildGoSymbolEnv(code);
    const env = {
      scalars: { ...pkgEnv.scalars, ...fileEnv.scalars },
      arrays: { ...pkgEnv.arrays, ...fileEnv.arrays },
      boolArrays: { ...pkgEnv.boolArrays, ...fileEnv.boolArrays },
    };
    const source = `${refBundle.sourcePrefix}/charge.go`;

    const parsed = (gender !== null ? parseSingleCancelBlock(code, `chargeFrames[${gender}]`, env) : null)
      ?? parseSingleCancelBlock(code, 'chargeFrames', env);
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

    if (parsed) {
      entries.set('charged:charged', {
        anim: parsed.anim,
        hit: chargeHit,
        lands: chargeLands && chargeLands.length > 1 ? chargeLands : null,
        cancels: parsed.cancels,
        hitlagHalt: null,
        source,
      });
    }
  }

  // 3. Aimed shot (aimed.go)
  if (refBundle.files['aimed.go']) {
    const code = refBundle.files['aimed.go'];
    const env = buildGoSymbolEnv(code);
    env.scalars = { ...pkgEnv.scalars, ...env.scalars };
    env.arrays = { ...pkgEnv.arrays, ...env.arrays };
    const source = `${refBundle.sourcePrefix}/aimed.go`;

    const hitmarks = Array.isArray(env.arrays.aimedHitmarks)
      ? env.arrays.aimedHitmarks.map(v => Math.round(v))
      : [];
    const level0 = parseSingleCancelBlock(code, 'aimedFrames[0]', env);
    const level1 = parseSingleCancelBlock(code, 'aimedFrames[1]', env);
    const level2 = parseSingleCancelBlock(code, 'aimedFrames[2]', env);
    const single = parseSingleCancelBlock(code, 'aimedFrames', env);

    if (level0) {
      entries.set('aim:unaimed', {
        anim: level0.anim,
        hit: hitmarks[0] ?? null,
        lands: null,
        cancels: level0.cancels,
        hitlagHalt: null,
        source,
      });
    }
    if (level2) {
      if (level1) {
        entries.set('aim:aim-lv1', {
          anim: level1.anim,
          hit: hitmarks[1] ?? null,
          lands: null,
          cancels: level1.cancels,
          hitlagHalt: null,
          source,
        });
      }
      entries.set('aim:aim', {
        anim: level2.anim,
        hit: hitmarks[2] ?? null,
        lands: null,
        cancels: level2.cancels,
        hitlagHalt: null,
        source,
      });
    } else if (level1) {
      entries.set('aim:aim', {
        anim: level1.anim,
        hit: hitmarks[1] ?? null,
        lands: null,
        cancels: level1.cancels,
        hitlagHalt: null,
        source,
      });
    } else if (single) {
      entries.set('aim:aim', {
        anim: single.anim,
        hit: hitmarks[0] ?? extractFirstNumberVar(env, ['aimedHitmark', 'hitmark']),
        lands: null,
        cancels: single.cancels,
        hitlagHalt: null,
        source,
      });
    }
  }

  // 4. Skill (skill.go)
  if (refBundle.files['skill.go']) {
    const code = refBundle.files['skill.go'];
    const fileEnv = buildGoSymbolEnv(code);
    const env = {
      scalars: { ...pkgEnv.scalars, ...fileEnv.scalars },
      arrays: { ...pkgEnv.arrays, ...fileEnv.arrays },
      boolArrays: { ...pkgEnv.boolArrays, ...fileEnv.boolArrays },
    };
    const source = `${refBundle.sourcePrefix}/skill.go`;

    const tapHit = extractFirstNumberVar(fileEnv, ['skillHitmark', 'skillInitHitmark', 'skillPressHitmark', 'pressHitmark', 'ousiaBubbleHitmark', 'hitmark']);
    const holdHit = extractFirstNumberVar(fileEnv, ['skillHoldHitmark', 'holdHitmark']);

    const plain = (gender !== null ? parseSingleCancelBlock(code, `skillFrames[${gender}]`, env) : null)
      ?? parseSingleCancelBlock(code, 'skillFrames', env);
    if (plain) {
      entries.set('skill:tap', { anim: plain.anim, hit: tapHit, lands: null, cancels: plain.cancels, hitlagHalt: null, source });
    }
    const ousia = parseSingleCancelBlock(code, 'skillFrames[ousia]', env);
    if (ousia) {
      entries.set('skill:tap', { anim: ousia.anim, hit: tapHit, lands: null, cancels: ousia.cancels, hitlagHalt: null, source });
    }
    const pneuma = parseSingleCancelBlock(code, 'skillFrames[pneuma]', env);
    if (pneuma) {
      entries.set('skill:pneuma', { anim: pneuma.anim, hit: null, lands: null, cancels: pneuma.cancels, hitlagHalt: null, source });
    }
    const press = parseSingleCancelBlock(code, 'skillPressFrames', env)
      ?? parseSingleCancelBlock(code, 'skillTapFrames', env)
      ?? (gender === null ? parseSingleCancelBlock(code, 'skillFrames[0]', env) : null);
    if (press && !entries.has('skill:tap')) {
      entries.set('skill:tap', { anim: press.anim, hit: tapHit, lands: null, cancels: press.cancels, hitlagHalt: null, source });
    }
    const hold = parseSingleCancelBlock(code, 'skillHoldFrames', env)
      ?? (gender === null ? parseSingleCancelBlock(code, 'skillFrames[1]', env) : null);
    if (hold) {
      entries.set('skill:hold', { anim: hold.anim, hit: holdHit, lands: null, cancels: hold.cancels, hitlagHalt: null, source });
    }
    const recast = parseSingleCancelBlock(code, 'skillRecastFrames', env);
    if (recast) {
      entries.set('skill:recast', { anim: recast.anim, hit: null, lands: null, cancels: recast.cancels, hitlagHalt: null, source });
    }
  }

  // 5. Burst (burst.go)
  if (refBundle.files['burst.go']) {
    const code = refBundle.files['burst.go'];
    const fileEnv = buildGoSymbolEnv(code);
    const env = {
      scalars: { ...pkgEnv.scalars, ...fileEnv.scalars },
      arrays: { ...pkgEnv.arrays, ...fileEnv.arrays },
      boolArrays: { ...pkgEnv.boolArrays, ...fileEnv.boolArrays },
    };
    const source = `${refBundle.sourcePrefix}/burst.go`;

    const parsed = (gender !== null ? parseSingleCancelBlock(code, `burstFrames[${gender}]`, env) : null)
      ?? parseSingleCancelBlock(code, 'burstFrames', env);
    let burstLands = null;
    if (Array.isArray(fileEnv.arrays.burstHitmarks) && typeof fileEnv.arrays.burstHitmarks[0] === 'number') {
      burstLands = fileEnv.arrays.burstHitmarks.map(v => Math.round(v));
    }
    const burstHit = burstLands?.length
      ? burstLands[burstLands.length - 1]
      : extractFirstNumberVar(fileEnv, ['burstHitmark', 'hitmark']);

    if (parsed) {
      entries.set('burst:burst', {
        anim: parsed.anim,
        hit: burstHit,
        lands: burstLands && burstLands.length > 1 ? burstLands : null,
        cancels: parsed.cancels,
        hitlagHalt: null,
        source,
      });
    }
  }

  // 6. Plunge (plunge.go)
  if (refBundle.files['plunge.go']) {
    const code = refBundle.files['plunge.go'];
    const env = buildGoSymbolEnv(code);
    env.scalars = { ...pkgEnv.scalars, ...env.scalars };
    env.arrays = { ...pkgEnv.arrays, ...env.arrays };
    const source = `${refBundle.sourcePrefix}/plunge.go`;

    const high = parseSingleCancelBlock(code, 'highPlungeFrames', env);
    const low = parseSingleCancelBlock(code, 'lowPlungeFrames', env);
    const highHit = extractFirstNumberVar(env, ['highPlungeHitmark', 'plungeHitmark']);
    const lowHit = extractFirstNumberVar(env, ['lowPlungeHitmark']);
    if (high) {
      entries.set('plunge:plunge', { anim: high.anim, hit: highHit, lands: null, cancels: high.cancels, hitlagHalt: null, source });
    }
    if (low) {
      entries.set('plunge:low-plunge', { anim: low.anim, hit: lowHit, lands: null, cancels: low.cancels, hitlagHalt: null, source });
    }
  }

  // 7. Dash (dash.go)
  if (refBundle.files['dash.go']) {
    const code = refBundle.files['dash.go'];
    const env = buildGoSymbolEnv(code);
    env.scalars = { ...pkgEnv.scalars, ...env.scalars };
    env.arrays = { ...pkgEnv.arrays, ...env.arrays };
    const source = `${refBundle.sourcePrefix}/dash.go`;

    const dash = parseSingleCancelBlock(code, 'dashFrames', env);
    if (dash) {
      entries.set('dash:dash', {
        anim: dash.anim,
        hit: extractFirstNumberVar(env, ['dashHitmark', 'hitmark']),
        lands: null,
        cancels: dash.cancels,
        hitlagHalt: null,
        source,
      });
    }
  }

  return entries;
}
