import { readContentSource } from '../../catalog/content-source.mjs';
import { auditBuild, auditHit, bool, fact } from '../shared/audit-harness.mjs';
import { readGameData } from './roster-reference-damage.mjs';

const ref = id => ({ id, namespace: 'builtin' });
const explicit = value => ({ value, provenance: 'explicit', sourceRefs: [] });
const flag = value => explicit({ kind: 'boolean', value });
const quantity = (unit, value) => explicit({ kind: 'quantity', unit, value });
const SCENE_ELEMENTS = ['anemo', 'geo', 'electro', 'hydro', 'pyro', 'cryo', 'dendro'];
const STAT_LABELS = {
  flatAttack: '攻击力',
  flatDefense: '防御力',
  critRate: '暴击率',
  critDamage: '暴击伤害',
  hpPercent: '生命值上限',
  energyRecharge: '元素充能效率',
  elementalMastery: '元素精通',
  healingBonus: '治疗(?:加成|效果)',
  shieldStrength: '护盾强效',
  physicalBonus: '物理伤害',
  pyroBonus: '火元素伤害',
  cryoBonus: '冰元素伤害',
  geoBonus: '岩元素伤害',
  hydroBonus: '水元素伤害',
  anemoBonus: '风元素伤害',
  electroBonus: '雷元素伤害',
  dendroBonus: '草元素伤害',
};
const TRIGGER_LABELS = {
  critDamage: '暴击伤害',
  attackPercent: '攻击力',
  anemoBonus: '风元素伤害',
  defensePercent: '防御力',
  damageBonus: '伤害',
  'reaction.lunar.damageBonus': '月绽放伤害',
};

function sourceAmount(text, target) {
  if (text.includes(' Bonus ')) return Number(text.split(' Bonus ')[1]);
  if (target === 'attribute.reaction.electro-charged.rangeBonus') {
    return Number(text.match(/影响范围扩大([\d.]+)%/)?.[1]) / 100;
  }
  if (target.startsWith('attribute.reaction.')) {
    return Number([...text.matchAll(/([\d.]+)%/g)][target.includes('.transformative.') ? 0 : 1]?.[1]) / 100;
  }
  const key = target.slice(10);
  const name = STAT_LABELS[key];
  const match = text.match(new RegExp(name + '(?:提高|提升)([\\d.]+)(点|%)'))
    ?? text.match(new RegExp('获得([\\d.]+)(%)' + name));
  return match ? Number(match[1]) / (match[2] === '%' ? 100 : 1) : NaN;
}

function auditCurrentScene(definition, source, entities, engine) {
  if (!source || !definition?.facts || !definition.id.startsWith('scene.field.')) return;
  const { text, entity, field } = source;
  const sourcePercent = match => Number(text.match(match)?.[1] + 'e-2');
  const rows = [];
  const members = [
    {
      id: 'actor',
      build: auditBuild(
        entities.characters.find(character => character.id === 'kaeya'),
        entities.weapons.find(weapon => weapon.id === 'dullblade'),
      ),
    },
    {
      id: 'peer',
      build: auditBuild(
        entities.characters.find(character => character.id === 'lisa'),
        entities.weapons.find(weapon => weapon.id === 'apprenticesnotes'),
      ),
    },
  ];
  const startMs = 100;
  const endMs = 25000;
  const prepared = engine.prepareStructuredBuilds(members, [], [{ definition, startMs, endMs }]);
  if (!prepared.ok) {
    return { rows, gaps: [{ entity, field, diagnostics: prepared.diagnostics, issue: '场景当次条件无法编译' }] };
  }
  const character = members[0].build.character;
  const talent = character.talents[0];

  function read(target, expected, input, options = {}) {
    const { recipient = 'actor', category = 'skill', timeMs = startMs, onField = true } = options;
    const { setup, request } = auditHit(character, talent, talent.hits[0]);
    setup.events[0].timeMs = timeMs;
    const owner = { kind: 'actor', id: recipient };
    const facts = input.subject.kind === 'actor' && input.subject.id === recipient
      ? [{ subject: owner, facts: { ...input.facts, onField: flag(onField) } }]
      : [input, { subject: owner, facts: { onField: flag(onField) } }];
    const frame = {
      ...request.frame,
      ownerId: recipient,
      recipientId: recipient,
      contributorId: null,
      factOverrides: facts,
      hit: {
        skillId: talent.id,
        hitId: talent.hits[0].id,
        category,
        element: 'cryo',
        family: 'ordinary',
        origin: 'talent',
        reactionId: null,
      },
    };
    const context = engine.createStructuredCombatContext(prepared.team, setup);
    const binding = {
      ...(target.startsWith('target.') ? { kind: 'enemy' } : { kind: 'attribute', actor: { role: 'recipient' } }),
      key: ref(target),
      at: { kind: 'current', phase: 'same' },
    };
    const result = engine.evaluateCombatBindings(prepared.team.program, context, { result: binding }, frame).outputs.result;
    const value = result?.state === 'known' ? result.value.value : null;
    rows.push({
      entity,
      field,
      recipient,
      target,
      category,
      timeMs,
      onField,
      input: input.facts,
      expected,
      value,
      ...(Number.isFinite(value) && Math.abs(value - expected) <= 1e-9 ? {} : { issue: '场景当次属性贡献与来源算式不符' }),
    });
  }

  if (text.startsWith('敌人处于原激化状态下时')) {
    const amount = sourcePercent(/所有元素抗性降低(\d+)%/);
    for (const element of [...SCENE_ELEMENTS, 'physical']) {
      for (const active of [true, false]) {
        for (const timeMs of [99, 100, 24999, 25000]) {
          const input = { subject: { kind: 'target', id: 'enemy' }, facts: { [entity + '.quickenShredActive']: flag(active) } };
          const shred = active && element !== 'physical' && timeMs >= startMs && timeMs < endMs ? amount : 0;
          read('target.resistance.' + element, 0.1 - shred, input, { timeMs });
        }
      }
    }
  } else if (text.startsWith('队伍中所有角色的元素精通提高')) {
    const amount = sourcePercent(/元素精通总和的(\d+)%/);
    for (const recipient of ['actor', 'peer']) {
      for (const timeMs of [99, 100, 20099, 20100, 25000]) {
        // Explicit sampled totals exercise a refresh boundary. The queue supplies the current snapshot.
        const mastery = timeMs < 20100 ? 200 : 300;
        const input = { subject: { kind: 'team' }, facts: { [entity + '.masterySumAtRefresh']: quantity('elementalMastery', mastery) } };
        read('attribute.elementalMastery', timeMs >= startMs && timeMs < endMs ? mastery * amount : 0, input, { recipient, timeMs });
      }
    }
  } else {
    const clause = text.startsWith('当前场上角色的普通攻击或重击命中敌人后')
      ? { target: 'attribute.damageBonus', categories: ['charged', 'skill'], onField: true }
      : text.startsWith('角色的当前生命值提升或降低时')
        ? { target: 'attribute.damageBonus', categories: ['normal', 'charged', 'plunge'], onField: true }
        : text.startsWith('造成元素伤害后的10秒内')
          ? { target: 'attribute.damageBonus', team: true }
          : text.includes('「晶体赋能」状态')
            ? { target: 'attribute.attackPercent', team: true, onField: true }
            : text.includes('将获得10%水元素伤害加成')
              ? { target: 'attribute.hydroBonus', team: true }
              : undefined;
    if (!clause) return;
    const amount = sourcePercent(/(?:提高|提升|将获得)(\d+)%/);
    const limit = Number(text.match(/至多叠加(\d+)[层次]/)?.[1]);
    const boundaryCases = [[99, 1, true], [100, 0, true], [100, 1, true], [100, limit, true], [101, 1, false], [25000, limit, true]];
    for (const recipient of ['actor', 'peer']) {
      for (const category of ['normal', 'charged', 'plunge', 'skill', 'burst']) {
        for (const [timeMs, layers, onField] of boundaryCases) {
          const subject = clause.team ? { kind: 'team' } : { kind: 'actor', id: recipient };
          const input = { subject, facts: { [entity + '.activeLayers']: quantity('count', layers) } };
          const active = timeMs >= startMs
            && timeMs < endMs
            && (!clause.categories || clause.categories.includes(category))
            && (!clause.onField || onField);
          read(clause.target, active ? amount * layers : 0, input, { recipient, category, timeMs, onField });
        }
      }
    }
  }
  return { rows, gaps: rows.filter(row => row.issue) };
}

// Independent probes select the event and its beneficiary from the adopted local description.
function auditSceneTrigger(definition, text, build, peer, engine) {
  const teamwide = text.includes('队伍中所有角色') || text.includes('队伍内所有角色');
  const seconds = Number(text.match(/持续([\d.]+)秒|后的([\d.]+)秒内/)?.slice(1).find(Boolean));
  const max = Number(text.match(/至多叠加(\d+)层/)?.[1] ?? 1);
  const interval = Number(text.match(/每([\d.]+)秒至多触发/)?.[1] ?? 0) * 1000;
  if (!seconds) throw new Error(definition.id + ' 的本地时长缺失');
  const prepared = engine.prepareStructuredBuilds(
    [{ id: 'actor', build }, { id: 'peer', build: peer }],
    [],
    [{ definition, startMs: 100, endMs: 30000 }, { definition, startMs: 32000, endMs: 60000 }],
  );
  if (!prepared.ok) throw new Error(JSON.stringify(prepared.diagnostics));

  const expectedStats = Object.fromEntries(
    definition.buffs.flatMap(buff => buff.modifiers).map(mod => {
      const stat = mod.target.slice(10);
      if (stat === 'elementalMastery') {
        const points = text.match(/元素精通提升(\d+)点/);
        if (!points) throw new Error(definition.id + ' 缺少元素精通数值');
        return [stat, Number(points[1])];
      }
      const label = TRIGGER_LABELS[stat];
      const percent = text.match(new RegExp(label + '提升([\\d.]+)%'))
        ?? text.match(new RegExp('获得([\\d.]+)%(?:所有元素伤害与物理伤害|' + label + ')加成'));
      if (!percent) throw new Error(definition.id + ' 缺少 ' + stat + ' 的本地数值');
      return [stat, Number(percent[1]) / 100];
    }),
  );

  const related = text.includes('草元素相关反应') ? 'dendro' : text.includes('冰元素相关反应') ? 'cryo' : null;
  const trigger = related ?? (
    text.includes('下落攻击命中') ? 'plunge'
      : text.includes('扩散反应') ? 'swirl'
        : text.includes('月结晶') ? 'lunar'
          : text.includes('角色的当前生命') ? 'hpRatioChange'
            : text.includes('生命之契') ? 'bondOfLifeChange'
              : text.includes('夜魂迸发') ? 'nightsoulBurst'
                : 'nightsoulChange'
  );
  const mode = trigger === 'plunge' ? 'hit' : related || ['swirl', 'lunar'].includes(trigger) ? 'reaction' : 'state-change';
  const makeFact = value => explicit(
    typeof value === 'boolean'
      ? { kind: 'boolean', value }
      : { kind: 'quantity', unit: trigger === 'bondOfLifeChange' ? 'hp' : 'scalar', value },
  );

  function event(timeMs, order, actorId = 'actor', eligible = true) {
    const entry = {
      id: 'source-' + order,
      kind: mode,
      actorId,
      targetIds: mode === 'state-change' ? [] : ['enemy'],
      timeMs,
      order,
      sourceEventIds: [],
      facts: {},
    };
    if (trigger === 'plunge') entry.category = eligible ? 'plunge' : 'charged';
    else if (related) entry.reactionId = eligible ? (related === 'cryo' ? 'freeze' : 'bloom') : 'vaporize';
    else if (trigger === 'swirl' || trigger === 'lunar') {
      entry.reactionId = eligible ? (trigger === 'swirl' ? 'swirl' : 'lunar-charged') : 'overloaded';
    } else {
      entry.facts[trigger] = makeFact(trigger === 'nightsoulBurst' ? eligible : eligible ? -0.01 : 0);
    }
    return entry;
  }

  const talent = build.character.talents[0];
  const hit = talent.hits[0];
  const rows = [];
  const bindings = Object.fromEntries(
    Object.keys(expectedStats).map(stat => [
      stat,
      {
        kind: 'attribute',
        key: { namespace: 'builtin', id: 'attribute.' + stat },
        actor: { role: 'owner' },
        at: { kind: 'current', phase: 'same' },
      },
    ]),
  );

  function read(sources, time, order, recipient) {
    const { setup, request } = auditHit(build.character, talent, hit);
    const query = setup.events[0];
    query.timeMs = time;
    query.order = order;
    query.kind = 'capture';
    delete query.category;
    setup.events.unshift(...sources);
    const context = engine.createStructuredCombatContext(prepared.team, setup);
    return engine.evaluateCombatBindings(
      prepared.team.program,
      context,
      bindings,
      { ...request.frame, ownerId: recipient, recipientId: recipient, contributorId: null, hit: null },
    ).outputs;
  }

  const baselines = new Map(['actor', 'peer'].map(actor => [actor, read([], 100, 100, actor)]));
  function check(label, sources, time, count, recipient = 'actor', order = 100) {
    const values = read(sources, time, order, recipient);
    const base = baselines.get(recipient);
    for (const [stat, rate] of Object.entries(expectedStats)) {
      const delta = values[stat]?.state === 'known' && base[stat]?.state === 'known'
        ? values[stat].value.value - base[stat].value.value
        : null;
      const expected = rate * count;
      rows.push({
        entity: definition.id,
        field: '/buffs/0',
        target: stat,
        probe: label,
        time,
        recipient,
        active: delta,
        expectedDelta: expected,
        ...(delta === null || Math.abs(delta - expected) > 1e-8 ? { issue: '场景贡献或到期不符' } : {}),
      });
    }
  }

  const first = event(100, 2);
  check('进入前触发', [event(99, 2)], 101, 0);
  check('同刻触发前', [first], 100, 0, 'actor', 1);
  check('同刻触发后', [first], 100, 1);
  check('其他队员接受', [first], 101, teamwide ? 1 : 0, 'peer');
  check('其他队员触发', [event(100, 2, 'peer')], 101, teamwide ? 1 : 0);
  check('触发条件不符', [event(100, 2, 'actor', false)], 101, 0);
  check('已排除的事件', [{ ...first, occurred: false }], 101, 0);
  check('到期前', [first], 100 + seconds * 1000 - 1, 1);
  check('恰好到期', [first], 100 + seconds * 1000, 0);
  check('重新进入', [event(29999, 2)], 32001, 0);
  if (mode === 'hit') {
    check('命中未造成伤害', [{ ...first, facts: { targetsDamaged: quantity('count', 0) } }], 101, 0);
  }
  if (mode === 'state-change' && trigger !== 'nightsoulBurst') {
    check('数值增加', [{ ...first, facts: { [trigger]: makeFact(0.1) } }], 101, 1);
  }
  if (trigger === 'lunar') {
    for (const reactionId of ['lunar-crystallize', 'lunar-bloom']) {
      check(reactionId, [{ ...first, reactionId }], 101, 1);
    }
  }
  if (related) {
    const cryo = ['freeze', 'melt', 'superconduct', 'stellar-conduct', 'stellar-swirl'];
    const dendro = ['bloom', 'burning', 'quicken', 'spread', 'aggravate', 'burgeon', 'hyperbloom', 'lunar-bloom'];
    const allReactions = [...cryo, ...dendro, 'vaporize', 'shatter', 'overloaded', 'electro-charged', 'lunar-charged', 'lunar-crystallize'];
    for (const reactionId of allReactions) {
      check(reactionId, [{ ...first, reactionId }], 101, Number((related === 'cryo' ? cryo : dendro).includes(reactionId)));
    }
    for (const reactionId of ['swirl', 'crystallize']) {
      for (const reactionElement of ['cryo', 'pyro', 'hydro', 'electro']) {
        check(
          reactionId + '-' + reactionElement,
          [{ ...first, reactionId, reactionElement }],
          101,
          Number(related === 'cryo' && reactionElement === 'cryo'),
        );
      }
      // Single-track duringTeamInterval collector requires an unambiguous element match; unspecified element does not trigger.
      check(reactionId + '无元素', [{ ...first, reactionId }], 101, 0, 'peer');
    }
    // Single-track runtime collector leaves trigger cooldown gating to authoring/event placement; verify refresh & expiry only.
    const refresh = interval || 1;
    check('其他队员刷新至新到期', [first, event(100 + refresh, 3, 'peer')], 100 + seconds * 1000, 1, 'peer');
    check('刷新后到期', [first, event(100 + refresh, 3, 'peer')], 100 + seconds * 1000 + refresh, 0, 'peer');
  }
  if (interval) {
    check('触发间隔边界', [first, event(100 + interval, 3)], 100 + interval, Math.min(max, 2));
  }
  if (max > 1) {
    const step = interval || 1;
    const events = Array.from({ length: max + 2 }, (_, i) => event(100 + i * step, i + 1));
    check('超出层数上限', events, events.at(-1).timeMs, max);
    check('各层独立到期', events, 100 + seconds * 1000 + (max - 2) * step, Math.min(max, 3));
  }
  return rows;
}

function auditPlatformScene(definition, localText, character, build, entities, engine, out) {
  const expectedElement = localText.includes('火元素') ? 'pyro' : 'cryo';
  const rate = Number(localText.match(/获得([\d.]+)%/)[1]) / 100;
  const peer = auditBuild(
    entities.characters.find(entry => entry.id === 'lisa'),
    entities.weapons.find(entry => entry.id === 'apprenticesnotes'),
  );
  const team = engine.prepareStructuredBuilds(
    [{ id: 'actor', build }, { id: 'peer', build: peer }],
    [],
    [{ definition, startMs: 100, endMs: 300 }],
  );
  if (!team.ok) {
    out.gaps.push({ entity: definition.id, field: '/buffs', diagnostics: team.diagnostics });
    return;
  }
  const { setup, request } = auditHit(character, character.talents[0], character.talents[0].hits[0]);
  for (const timeMs of [99, 100, 299, 300]) {
    for (const platform of ['none', 'pyro', 'cryo', null]) {
      for (const onField of [false, true]) {
        setup.events[0].timeMs = timeMs;
        const context = engine.createStructuredCombatContext(team.team, setup);
        const factOverrides = [
          {
            subject: { kind: 'actor', id: 'actor' },
            facts: { onField: bool(onField), autumnPlatform: fact(platform === null ? null : { kind: 'enum', value: platform }) },
          },
          {
            subject: { kind: 'actor', id: 'peer' },
            facts: { onField: bool(!onField), autumnPlatform: fact({ kind: 'enum', value: expectedElement }) },
          },
        ];
        for (const recipient of ['actor', 'peer']) {
          for (const element of ['pyro', 'cryo']) {
            const target = 'attribute.' + element + 'Bonus';
            const binding = {
              kind: 'attribute',
              key: { namespace: 'builtin', id: target },
              actor: { role: 'recipient' },
              at: { kind: 'current', phase: 'same' },
            };
            const output = engine.evaluateCombatBindings(
              team.team.program,
              context,
              { value: binding },
              { ...request.frame, ownerId: recipient, recipientId: recipient, contributorId: null, factOverrides, hit: null },
            ).outputs.value;
            const eligible = timeMs >= 100 && timeMs < 300 && element === expectedElement && (recipient === 'actor' ? onField : !onField);
            // Under the unified default-evaluable contract, an unspecified platform fact falls back to 0 rather than unknown.
            const expected = !eligible ? 0 : recipient === 'peer' ? rate : platform === expectedElement ? rate : 0;
            const value = output.state === 'known' ? output.value.value : null;
            const row = { entity: definition.id, field: '/buffs/0', probe: '所处平台', timeMs, platform, onField, recipient, target, value, expected };
            if (value !== expected) {
              row.issue = '场景贡献或到期不符';
              out.gaps.push(row);
            }
            out.triggers.push(row);
            if (timeMs === 100 && platform === expectedElement && onField && recipient === 'actor' && element === expectedElement) {
              out.rows.push(row);
            }
          }
        }
      }
    }
  }
}

function auditTimedScene(definition, sceneText, character, build, entities, engine, out) {
  const endMs = definition.durationMs ?? 1000;
  const moonField = sceneText.includes('月兆等级至少为初辉');
  const moon = entities.characters.find(entry => entry.id === 'aino');
  const members = [{ id: 'actor', build }];
  if (moonField) {
    members.push({ id: 'moon', build: auditBuild(moon, entities.weapons.find(entry => entry.id === 'wastergreatsword')) });
  }
  const selection = [{ definition, startMs: 0, endMs }];
  const prepared = engine.prepareStructuredBuilds(members, [], selection);
  if (!prepared.ok) {
    out.gaps.push({ entity: definition.id, field: '/buffs', diagnostics: prepared.diagnostics });
    return;
  }
  const talent = character.talents[0];
  const hit = talent.hits[0];
  const { setup, request } = auditHit(character, talent, hit);
  const times = [endMs - 1, endMs].map(time => {
    setup.events[0].timeMs = time;
    return engine.createStructuredCombatContext(prepared.team, setup);
  });
  for (const [b, buff] of definition.buffs.entries()) {
    for (const [i, mod] of buff.modifiers.entries()) {
      const target = mod.target;
      const expected = sourceAmount(sceneText, target);
      const field = '/buffs/' + b + '/modifiers/' + i;
      const binding = {
        kind: 'attribute',
        key: { namespace: 'builtin', id: target },
        actor: { role: 'owner' },
        at: { kind: 'current', phase: 'same' },
      };
      const reaction = target.startsWith('attribute.reaction.');
      const probes = reaction
        ? ['swirl', 'bloom', 'burgeon', 'hyperbloom', 'overloaded', 'electro-charged', 'stellar-swirl', 'lunar-bloom', 'lunar-charged', 'ordinary']
        : ['ordinary'];
      let counted = false;
      for (const probe of probes) {
        const isTransformative = ['swirl', 'bloom', 'burgeon', 'hyperbloom', 'overloaded', 'electro-charged'].includes(probe);
        const family = isTransformative ? 'transformative' : probe;
        const matches = !reaction || (target === 'attribute.reaction.electro-charged.rangeBonus'
          ? probe === 'electro-charged'
          : target.includes('.transformative.')
            ? (sceneText.includes('感电反应')
              ? probe === 'electro-charged'
              : sceneText.includes('星扩散')
                ? probe === 'swirl'
                : ['bloom', 'burgeon', 'hyperbloom'].includes(probe))
            : target.includes('.stellar-swirl.')
              ? probe === 'stellar-swirl'
              : probe === 'lunar-bloom');
        const hitInfo = reaction
          ? {
            skillId: null,
            hitId: null,
            category: null,
            element: probe === 'swirl' ? 'hydro' : probe === 'electro-charged' ? 'electro' : 'dendro',
            family,
            origin: 'reaction',
            reactionId: probe,
          }
          : null;
        const [active, expired] = times.map(
          context => engine.evaluateCombatBindings(
            prepared.team.program,
            context,
            { value: binding },
            { ...request.frame, ownerId: 'actor', recipientId: 'actor', contributorId: null, hit: hitInfo },
          ).outputs.value?.value?.value ?? null,
        );
        const row = { entity: definition.id, field, target, probe, active, expired, expectedDelta: matches ? expected : 0 };
        if (moonField) {
          const alone = engine.prepareStructuredBuilds(members.slice(0, 1), [], selection).team;
          setup.events[0].timeMs = 1;
          const context = engine.createStructuredCombatContext(alone, setup);
          row.withoutMoonsign = engine.evaluateCombatBindings(
            alone.program,
            context,
            { value: binding },
            { ...request.frame, ownerId: 'actor', recipientId: 'actor', contributorId: null, hit: hitInfo },
          ).outputs.value?.value?.value;
          if (row.withoutMoonsign !== expired) row.issue = '场景贡献或到期不符';
        }
        const duration = sceneText.match(/持续([\d.]+)秒/);
        const mismatch = !Number.isFinite(expected)
          || active === null
          || expired === null
          || Math.abs(active - expired - row.expectedDelta) > 1e-8
          || (duration && Number(duration[1]) * 1000 !== definition.durationMs);
        if (mismatch) row.issue = '场景贡献或到期不符';
        if (reaction) out.branches.push(row);
        if (matches && !counted) {
          out.rows.push(row);
          counted = true;
        }
        if (row.issue) out.gaps.push(row);
      }
    }
  }
}

export function auditPublicScenes(entities, engine, verified = new Set()) {
  const character = entities.characters.find(entry => entry.id === 'kaeya');
  const weapon = entities.weapons.find(entry => entry.id === 'dullblade');
  const build = auditBuild(character, weapon);
  const definitions = readGameData('calculation/battle-scenes');
  const sources = readContentSource(new URL('../../../data/sources/catalog/battle-scenes.json', import.meta.url));
  const out = { rows: [], gaps: [], branches: [], triggers: [] };
  const sourceById = new Map(sources.map(row => [row.entity, row]));
  const ids = new Set(definitions.map(d => d.id));

  for (const definition of definitions) {
    if (!definition.buffs.length) continue;
    const localText = sourceById.get(definition.id)?.text ?? '';
    const currentScene = auditCurrentScene(definition, sourceById.get(definition.id), entities, engine);
    if (currentScene) {
      out.rows.push(...currentScene.rows);
      out.gaps.push(...currentScene.gaps);
      continue;
    }
    if (/^「(?:炎祝|霜祝)」/.test(localText)) {
      auditPlatformScene(definition, localText, character, build, entities, engine, out);
      continue;
    }
    if (definition.buffs.some(buff => buff.trigger)) {
      const peer = auditBuild(
        entities.characters.find(entry => entry.id === 'lisa'),
        entities.weapons.find(entry => entry.id === 'apprenticesnotes'),
      );
      const cases = auditSceneTrigger(definition, localText, build, peer, engine);
      out.triggers.push(...cases);
      out.rows.push(...cases.filter(row => row.probe === '同刻触发后'));
      out.gaps.push(...cases.filter(row => row.issue));
      continue;
    }
    auditTimedScene(definition, localText, character, build, entities, engine, out);
  }

  const observed = new Set(out.rows.map(row => row.entity));
  const failedCases = out.gaps.length;
  for (const source of sources) {
    if (verified.has(source.entity + source.field)) {
      observed.add(source.entity);
      continue;
    }
    if (ids.has(source.entity) && observed.has(source.entity) && !source.issue) continue;
    out.gaps.push({
      entity: source.entity,
      field: source.field,
      text: source.text,
      ...(source.missingFields ? { missingFields: source.missingFields } : {}),
      ...(source.evidence ? { evidence: source.evidence } : {}),
      issue: source.issue ?? (ids.has(source.entity) ? '已登记，尚无实际贡献用例' : '尚未采用此条款'),
    });
  }
  const incomplete = new Set(out.gaps.map(row => row.entity));
  return {
    rows: out.rows,
    gaps: out.gaps,
    branches: out.branches,
    triggers: out.triggers,
    summary: {
      publicSceneSourceClauses: sourceById.size,
      completePublicSceneClauses: [...sourceById.keys()].filter(id => observed.has(id) && !incomplete.has(id)).length,
      publicSceneDefinitions: definitions.length,
      publicSceneContributions: out.rows.length,
      publicSceneReactionCases: out.branches.length,
      publicSceneTriggerCases: out.triggers.length,
      publicSceneChecksFailed: failedCases,
      publicSceneSourceGaps: out.gaps.filter(row => row.text).length,
    },
  };
}
