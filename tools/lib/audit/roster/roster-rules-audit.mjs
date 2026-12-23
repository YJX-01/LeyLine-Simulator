import { auditBuild, auditHit, bool, elements, novice } from '../shared/audit-harness.mjs';
import { blessings } from './roster-reference-damage.mjs';

// Each sentence must describe a noncombat outcome. A map marker can share a talent with healing or resource gain.
const NONCOMBAT_PASSIVE_SENTENCES = [
  /^在小地图上显示周围(?:的[^，。]+区域特产的位置|能产出锻造用矿石的矿脉位置)(?:，在影域中亦能提供相同的佑助)?$/,
  /^在[^，。]+执行(?:时长为\d+小时的)?探索派遣任务时，(?:获得的奖励增加|消耗的时间缩短)\d+%$/,
  /^完美烹饪[^，。]*食物时，有\d+%概率(?:获得\d+倍产出|额外获得一个「奇怪的」品质的同种料理)$/,
  /^合成[^，。]+时，有\d+%的?概率(?:获得\d+倍产出|返还部分合成材料|额外产生一份地区相同的其他随机天赋素材，等阶与合成(?:后获得|所消耗)的素材相同)$/,
  /^锻造[^，。]+时，返还\d+%消耗的矿石$/,
  /^制作[^，。]+类摆设时，有\d+%概率返还部分材料$/,
  /^突破[^，。]+时，消耗的摩拉数量减少\d+%$/,
  /^[^，。]+在队伍中时，队伍中自己的角色接近(?:产出禽肉、兽肉与冷鲜肉的小动物|晶蝶等部分生物)时，不会(?:轻易)?惊动它们$/,
  /^有效对象可参考图鉴中「生物志 \/ 野生动物」的「其他」分类$/,
  /^队伍中自己的角色通过攻击树木获取木材时，有\d+%的几率获得额外的木材$/,
  /^旅行者在稻妻成功钓鱼时，因为托马的帮助，有\d+%概率获得\d+倍产出$/,
  /^[^，。]+使用食物时，有\d+%概率获得一个调味剂食材$/,
  /^(?:此外，)?(?:在挪德卡莱，)?[^，。]*通过某种途径来改变[^，。]+的外观…$/,
  /^此外，菲林斯似乎能听懂狂猎的低语…$/,
  /^此外，对受到月矩力影响的部分小动物，菈乌玛似乎有着特殊的亲和力…$/,
];

const stripMarkup = text => text.replace(/\{LINK#[^}]+\}|\{\/LINK\}|<[^>]+>/g, '');

function hasOnlyNoncombatEffects(text) {
  const sentences = stripMarkup(text)
    .split(/[。！\n]+/)
    .map(sentence => sentence.trim())
    .filter(Boolean);
  return sentences.length > 0
    && sentences.every(sentence => NONCOMBAT_PASSIVE_SENTENCES.some(pattern => pattern.test(sentence)));
}

export function auditReactionBlessings(entities, engine) {
  const rows = [];
  const caps = [];
  const receiving = entities.characters.find(c => c.id === 'kaeya');
  const sword = entities.weapons.find(w => w.id === 'dullblade');
  const recipient = auditBuild(receiving, sword);

  for (const [id, source] of blessings) {
    const character = entities.characters.find(entry => entry.id === id);
    const weaponId = source.stat === 'elementalMastery'
      ? 'sacrificialfragments'
      : novice[character.identity.weaponType];
    const weapon = entities.weapons.find(entry => entry.id === weaponId);
    const owner = auditBuild(character, weapon);
    const prepared = engine.prepareStructuredBuilds([
      { id: 'actor', build: recipient },
      { id: 'source', build: owner },
    ]);
    if (!prepared.ok) {
      throw new Error(id + ': ' + JSON.stringify(prepared.diagnostics));
    }
    const talent = receiving.talents[0];
    const hit = talent.hits[0];
    const { setup, request } = auditHit(receiving, talent, hit);
    const sourceFacts = Object.fromEntries(
      Object.entries(character.metadata.facts ?? {})
        .filter(([, field]) => field.scope === 'owner' && field.type.kind === 'boolean')
        .map(([key]) => [key, bool(false)]),
    );
    if (Object.keys(sourceFacts).length) {
      request.frame.factOverrides.push({ subject: { kind: 'actor', id: 'source' }, facts: sourceFacts });
    }
    const context = engine.createStructuredCombatContext(prepared.team, setup);
    const basis = source.stat === 'attack'
      ? character.attributes.base.attack + weapon.baseAttack
      : source.stat === 'elementalMastery'
        ? (character.attributes.base.elementalMastery ?? 0) + weapon.baseStat * weapon.statCurve[1]
        : character.attributes.base[source.stat];
    const passiveIndex = character.metadata.passives.findIndex(p => p.id === id + '.passive3');
    const authored = character.metadata.passives[passiveIndex]?.buffs?.[0];
    const families = ['ordinary', 'lunar-charged', 'lunar-bloom', 'lunar-crystallize', 'stellar-conduct', 'stellar-swirl'];
    for (const family of families) {
      const channel = 'attribute.reaction.' + (family.startsWith('stellar-') ? family : 'lunar') + '.baseBonus';
      const key = authored?.modifiers.find(modifier => modifier.target === channel)?.target
        ?? authored?.modifiers[0]?.target
        ?? channel;
      const result = engine.evaluateCombatBindings(
        prepared.team.program,
        context,
        {
          amount: {
            kind: 'attribute',
            key: { namespace: 'builtin', id: key },
            actor: { role: 'owner' },
            at: { kind: 'current', phase: 'same' },
          },
        },
        {
          ...request.frame,
          ownerId: 'actor',
          recipientId: 'actor',
          contributorId: null,
          hit: {
            skillId: talent.id,
            hitId: hit.id,
            category: hit.category,
            element: hit.element,
            family,
            reactionId: null,
            origin: 'talent',
          },
        },
      );
      const value = result.outputs.amount?.value?.value ?? null;
      const expected = source.families.includes(family) ? Math.min(source.cap, basis * source.rate) : 0;
      const mismatch = value === null || Math.abs(value - expected) > 1e-9;
      rows.push({
        entity: id,
        field: '/passives/' + passiveIndex + '/buffs',
        recipient: 'kaeya',
        weapon: weaponId,
        family,
        target: key,
        stat: source.stat,
        basis,
        expected,
        value,
        ...(mismatch ? { issue: '祝赐的反应族、属性归属或倍率不符' } : {}),
      });
    }
    const expression = authored?.modifiers[0]?.value;
    const maximumBasis = source.cap / source.rate;
    for (const magnitude of [maximumBasis / 2, maximumBasis, maximumBasis * 1.5]) {
      const expected = Math.min(source.cap, magnitude * source.rate);
      const result = expression && engine.evaluateFormula(
        prepared.team.program,
        { namespace: 'builtin', id: expression.call },
        { basis: { kind: 'quantity', unit: source.stat, value: magnitude } },
        { outputs: ['value'] },
      );
      const value = result?.outputs.value?.value?.value ?? null;
      const mismatch = value === null || Math.abs(value - expected) > 1e-9;
      caps.push({
        entity: id,
        stat: source.stat,
        basis: magnitude,
        expected,
        value,
        ...(mismatch ? { issue: '祝赐属性换算或封顶不符' } : {}),
      });
    }
  }

  return {
    rows,
    caps,
    summary: {
      blessingScenarios: rows.length,
      blessingCapScenarios: caps.length,
      blessingMismatches: [...rows, ...caps].filter(row => row.issue).length,
    },
  };
}

export function auditResonances(entities, engine) {
  const rows = [];
  const roles = {
    pyro: 'amber',
    hydro: 'barbara',
    cryo: 'kaeya',
    geo: 'ningguang',
    dendro: 'collei',
    anemo: 'sucrose',
  };

  for (const [element, id] of Object.entries(roles)) {
    const character = entities.characters.find(entry => entry.id === id);
    const weapon = entities.weapons.find(entry => entry.id === novice[character.identity.weaponType]);
    const build = auditBuild(character, weapon);
    const talent = character.talents[0];
    const hit = talent.hits[0];
    const other = elements.filter(type => type !== 'physical' && type !== element);

    for (const [pair, size] of [[true, 4], [false, 4], [true, 3]]) {
      const members = [
        { id: 'actor', build },
        { id: 'partner', element: pair ? element : other[2] },
        { id: 'third', element: other[0] },
        { id: 'fourth', element: other[1] },
      ].slice(0, size);
      const prepared = engine.prepareStructuredBuilds(members);
      if (!prepared.ok) {
        throw new Error(id + ': ' + JSON.stringify(prepared.diagnostics));
      }
      const active = pair && size === 4;

      function check(key, baseline, delta, options = {}, qualifies = active, entity = 'resonance.' + element) {
        const { setup, request } = auditHit(character, talent, hit);
        const { events = [], buffs = [], shielded = false, aura = false, frozen = false, time = 1 } = options;
        setup.events[0].timeMs = time;
        setup.events.unshift(...events);
        if (buffs.length) {
          setup.buffs = [...(setup.buffs ?? []), ...buffs];
        }
        request.frame.factOverrides[0].facts.shielded = bool(shielded);
        request.frame.factOverrides.push({
          subject: { kind: 'target', id: 'enemy' },
          facts: { 'aura.cryo': bool(aura), 'aura.frozen': bool(frozen) },
        });
        const isTarget = key.startsWith('target.');
        const reference = { namespace: 'builtin', id: isTarget ? key : 'attribute.' + key };
        const binding = { kind: isTarget ? 'enemy' : 'attribute', key: reference, at: { kind: 'current', phase: 'same' } };
        if (!isTarget) binding.actor = { role: 'owner' };
        const context = engine.createStructuredCombatContext(prepared.team, setup);
        const result = engine.evaluateCombatBindings(
          prepared.team.program,
          context,
          { amount: binding },
          { ...request.frame, ownerId: 'actor', recipientId: 'actor', contributorId: null, hit: null },
        );
        const value = result.outputs.amount?.value?.value ?? null;
        const expected = baseline + (qualifies ? delta : 0);
        const mismatch = value === null || Math.abs(expected - value) > 1e-8;
        rows.push({
          entity,
          attribute: key,
          members: members.map(actor => actor.build?.character.identity.element ?? actor.element),
          ...options,
          expected,
          value,
          ...(mismatch ? { issue: '共鸣数值或生效条件不符' } : {}),
        });
      }

      if (element === 'pyro') check('attackPercent', 0, 0.25);
      if (element === 'hydro') check('hpPercent', 0, 0.25);
      if (element === 'anemo') {
        check('movementSpeed', 0, 0.1);
        check('staminaCostReduction', 0, 0.15);
        check('skillCooldownReduction', 0, 0.05);
        for (const type of elements) {
          check('resistance.' + type, 0, 0.15, {}, !pair && size === 4, 'resonance.protectiveCanopy');
        }
      }
      if (element === 'cryo') {
        for (const [aura, frozen] of [[false, false], [true, false], [false, true], [true, true]]) {
          check('critRate', 0.05, aura || frozen ? 0.15 : 0, { aura, frozen });
        }
      }
      if (element === 'dendro') {
        const reaction = (reactionId, timeMs) => ({
          id: reactionId,
          kind: 'reaction',
          actorId: 'partner',
          targetIds: ['enemy'],
          timeMs,
          order: 0,
          sourceEventIds: [],
          facts: {},
          reactionId,
        });
        const dendroBuff = (buffInstanceId, buffId, startMs, parentId) => ({
          id: buffInstanceId,
          actorId: 'actor',
          buff: { namespace: 'builtin', id: buffId },
          startMs,
          endMs: startMs + 6000,
          parentId,
        });
        check('elementalMastery', 0, 50);
        const dendroCases = [
          ['burning', 30, 'resonance.dendro.first'],
          ['quicken', 30, 'resonance.dendro.first'],
          ['bloom', 30, 'resonance.dendro.first'],
          ['lunar-bloom', 30, 'resonance.dendro.first'],
          ['aggravate', 20, 'resonance.dendro.second'],
          ['spread', 20, 'resonance.dendro.second'],
          ['hyperbloom', 20, 'resonance.dendro.second'],
          ['burgeon', 20, 'resonance.dendro.second'],
          ['vaporize', 0, null],
        ];
        for (const [reactionId, bonus, buffId] of dendroCases) {
          const events = [reaction(reactionId, 0)];
          const buffs = buffId ? [dendroBuff('res-dendro-' + reactionId, buffId, 0, reactionId)] : [];
          for (const time of [1, 6000]) {
            check('elementalMastery', 0, 50 + (time < 6000 ? bonus : 0), { events, buffs, time });
          }
        }
        check('elementalMastery', 0, 100, {
          events: [reaction('bloom', 0), reaction('spread', 1)],
          buffs: [
            dendroBuff('res-dendro-1', 'resonance.dendro.first', 0, 'bloom'),
            dendroBuff('res-dendro-2', 'resonance.dendro.second', 1, 'spread'),
          ],
          time: 2,
        });
      }
      if (element === 'geo') {
        check('shieldStrength', 0, 0.15);
        for (const shielded of [false, true]) {
          check('damageBonus', 0, shielded ? 0.15 : 0, { shielded });
        }
        for (const field of [false, true]) {
          for (const shielded of [false, true]) {
            const events = [{
              id: 'shield-hit',
              kind: 'hit',
              actorId: 'partner',
              targetIds: ['enemy'],
              timeMs: 0,
              order: 0,
              sourceEventIds: [],
              facts: {},
              subjectFacts: [{
                subject: { kind: 'actor', id: 'partner' },
                values: { onField: bool(field), shielded: bool(shielded) },
              }],
            }];
            const buffs = field && shielded
              ? [{
                id: 'res-geo-res',
                actorId: 'actor',
                buff: { namespace: 'builtin', id: 'resonance.geo.resistance' },
                startMs: 0,
                endMs: 15000,
                parentId: 'shield-hit',
              }]
              : [];
            for (const time of [1, 15000]) {
              check('target.resistance.geo', 0.1, field && shielded && time < 15000 ? -0.2 : 0, { events, buffs, time });
            }
          }
        }
      }
    }
  }

  return {
    rows,
    summary: {
      publicResonanceScenarios: rows.length,
      publicResonanceMismatches: rows.filter(row => row.issue).length,
    },
  };
}

/** Compare each granted talent-level change with the talent named by its local source clause. */
export function auditCharacterClauses(entities, engine, verifiedForms = new Set(), verifiedBuffs = new Set()) {
  const rows = [];
  const weapons = new Map(entities.weapons.map(weapon => [weapon.id, weapon]));

  for (const character of entities.characters) {
    const base = {
      ...auditBuild(character, weapons.get(novice[character.identity.weaponType])),
      level: 90,
      ascension: 6,
    };
    const grantCache = new Map();
    function grants(ascension, constellation) {
      const key = ascension + '/' + constellation;
      if (!grantCache.has(key)) {
        const effects = engine.grantedBuildEffects({ ...base, ascension, constellation });
        grantCache.set(key, new Set(effects.map(grant => grant.effect.identity.id)));
      }
      return grantCache.get(key);
    }
    const levelCache = new Map();
    function levels(rank) {
      if (!levelCache.has(rank)) {
        const team = engine.prepareStructuredBuilds([{ id: 'actor', build: { ...base, constellation: rank } }]);
        if (!team.ok) {
          throw new Error(character.id + ': invalid constellation build');
        }
        const setup = {
          targets: [],
          team: { inputs: {}, facts: {}, actorFacts: {} },
          events: [],
          factIntervals: [],
          sources: [],
        };
        const actor = engine.createStructuredCombatContext(team.team, setup).actors[0];
        levelCache.set(rank, new Map(actor.talents.map(t => [t.id, t.level])));
      }
      return levelCache.get(rank);
    }

    for (const group of ['passives', 'constellations']) {
      for (const [i, branch] of character[group].entries()) {
        const row = {
          entity: character.id,
          field: '/' + group + '/' + i,
          name: branch.name,
          text: stripMarkup(branch.description),
          grantIds: branch.ruleIds.map(r => r.id),
        };
        if (group === 'constellations' && branch.talentBonuses?.length) {
          const text = stripMarkup(branch.description).replaceAll('*', '');
          const named = character.talents.filter(
            t => text.includes(t.name) || (t.category === 'normal' && text.includes('普通攻击')),
          );
          const prior = levels(branch.rank - 1);
          const current = levels(branch.rank);
          row.levelChanges = character.talents.map(t => ({
            id: t.id,
            value: current.get(t.id) - prior.get(t.id),
            expected: named.includes(t) ? 3 : 0,
          }));
          row.verifiedLevels = named.length > 0
            && row.levelChanges.every(change => change.value === change.expected)
            && /3级/.test(text);
          const clauses = named.reduce((line, talent) => line.replaceAll(talent.name, '天赋'), text);
          const bonusOnly = clauses
            .split(/[。！\n]+/)
            .map(part => part.trim())
            .filter(Boolean)
            .every(part => /技能等级提[高升]3级|至多提升至15级/.test(part));
          if (row.verifiedLevels && bonusOnly) {
            row.status = '技能加级全条核对';
          }
        }
        if (row.grantIds.length) {
          const rules = new Map();
          for (const buff of character.metadata[group][i].buffs ?? []) {
            for (const [index, modifier] of buff.modifiers.entries()) {
              const id = index ? buff.id + '.' + index : buff.id;
              const ascension = Math.max(branch.unlockAscension ?? 0, buff.activation?.ascension ?? 0);
              const constellation = Math.max(branch.rank ?? 0, buff.activation?.constellation ?? 0, modifier.constellation ?? 0);
              const grantedAtGate = grants(ascension, constellation).has(id);
              const blockedBelowAsc = ascension === 0 || !grants(ascension - 1, constellation).has(id);
              const blockedBelowCon = constellation === 0 || !grants(ascension, constellation - 1).has(id);
              rules.set(id, grantedAtGate && blockedBelowAsc && blockedBelowCon);
            }
          }
          row.grantGate = rules.size === row.grantIds.length && row.grantIds.every(id => rules.get(id));
        }
        if (group === 'passives' && !row.status && !row.grantIds.length && hasOnlyNoncombatEffects(row.text)) {
          row.status = '生活用途';
        }
        if (verifiedForms.has(character.id) && group === 'passives') {
          row.status = i === 2 ? '生活用途' : '战斗贡献已按形态核对';
        }
        if (verifiedBuffs.has(character.id + row.field)) {
          row.status = '战斗贡献已逐条件核对';
        }
        const isAloyEmptyConstellation = character.id === 'aloy'
          && group === 'constellations'
          && row.text === '点亮此人一方星空之刻尚未到来。'
          && !row.grantIds.length
          && !branch.talentBonuses?.length;
        if (isAloyEmptyConstellation) {
          row.status = '未开放的命座';
        }
        row.status ??= '战斗贡献待逐条件验收';
        rows.push(row);
      }
    }
  }

  return {
    rows,
    summary: {
      passiveClauses: rows.filter(r => r.field.startsWith('/passives')).length,
      constellationClauses: rows.filter(r => r.field.startsWith('/constellations')).length,
      pureTalentLevelClauses: rows.filter(r => r.status === '技能加级全条核对').length,
      noncombatClauses: rows.filter(r => r.status === '生活用途').length,
      inactiveConstellations: rows.filter(r => r.status === '未开放的命座').length,
      clauseGrantChecks: rows.filter(r => r.grantGate !== undefined).length,
      clauseGateFailures: rows.filter(r => r.grantGate === false).length,
      characterCombatClausesPending: rows.filter(r => r.status === '战斗贡献待逐条件验收').length,
    },
  };
}
