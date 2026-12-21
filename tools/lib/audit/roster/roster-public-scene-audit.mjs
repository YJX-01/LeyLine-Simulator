import { readContentSource } from '../../catalog/content-source.mjs';
import { auditSceneTrigger } from '../calculation/scene-trigger-audit.mjs';
import { auditCurrentScene } from '../calculation/scene-current-facts-audit.mjs';
import { auditBuild, auditHit, bool, fact } from './roster-audit-settings.mjs';
import { readGameData } from './roster-reference-damage.mjs';

const labels = { flatAttack: '攻击力', flatDefense: '防御力', critRate: '暴击率', critDamage: '暴击伤害', hpPercent: '生命值上限', energyRecharge: '元素充能效率',
  elementalMastery: '元素精通', healingBonus: '治疗(?:加成|效果)', shieldStrength: '护盾强效', physicalBonus: '物理伤害', pyroBonus: '火元素伤害', cryoBonus: '冰元素伤害', geoBonus: '岩元素伤害',
  hydroBonus: '水元素伤害', anemoBonus: '风元素伤害', electroBonus: '雷元素伤害', dendroBonus: '草元素伤害' };

function sourceAmount(text, target) {
  if (text.includes(' Bonus ')) return Number(text.split(' Bonus ')[1]);
  if (target === 'attribute.reaction.electro-charged.rangeBonus') return Number(text.match(/影响范围扩大([\d.]+)%/)?.[1]) / 100;
  if (target.startsWith('attribute.reaction.')) return Number([...text.matchAll(/([\d.]+)%/g)][target.includes('.transformative.') ? 0 : 1]?.[1]) / 100;
  const key = target.slice(10), name = labels[key];
  const match = text.match(new RegExp(name + '(?:提高|提升)([\\d.]+)(点|%)')) ?? text.match(new RegExp('获得([\\d.]+)(%)' + name));
  return match ? Number(match[1]) / (match[2] === '%' ? 100 : 1) : NaN;
}

export function auditPublicScenes(entities, engine, verified = new Set()) {
  const c = entities.characters.find(entry => entry.id === 'kaeya'), w = entities.weapons.find(entry => entry.id === 'dullblade'), build = auditBuild(c, w);
  const definitions = readGameData('calculation/battle-scenes'), sources = readContentSource(new URL('../../../data/sources/catalog/battle-scenes.json', import.meta.url));
  const rows = [], gaps = [], branches = [], triggers = [];
  const sourceById = new Map(sources.map(row => [row.entity, row]));
  const ids = new Set(definitions.map(d => d.id));
  for (const definition of definitions) {
    if (!definition.buffs.length) continue;
    const localText = sourceById.get(definition.id)?.text ?? '';
    const currentScene = auditCurrentScene(definition, sourceById.get(definition.id), entities, engine);
    if (currentScene) {
      rows.push(...currentScene.rows);
      gaps.push(...currentScene.gaps);
      continue;
    }
    if (/^「(?:炎祝|霜祝)」/.test(localText)) {
      const expectedElement = localText.includes('火元素') ? 'pyro' : 'cryo';
      const rate = Number(localText.match(/获得([\d.]+)%/)[1]) / 100;
      const peer = auditBuild(entities.characters.find(entry => entry.id === 'lisa'), entities.weapons.find(entry => entry.id === 'apprenticesnotes'));
      const team = engine.prepareStructuredBuilds([{ id: 'actor', build }, { id: 'peer', build: peer }], [], [{ definition, startMs: 100, endMs: 300 }]);
      if (!team.ok) { gaps.push({ entity: definition.id, field: '/buffs', diagnostics: team.diagnostics }); continue; }
      const { setup, request } = auditHit(c, c.talents[0], c.talents[0].hits[0]);
      for (const timeMs of [99, 100, 299, 300]) for (const platform of ['none', 'pyro', 'cryo', null]) for (const onField of [false, true]) {
        setup.events[0].timeMs = timeMs;
        const context = engine.createStructuredCombatContext(team.team, setup);
        const factOverrides = [
          { subject: { kind: 'actor', id: 'actor' }, facts: { onField: bool(onField), autumnPlatform: fact(platform === null ? null : { kind: 'enum', value: platform }) } },
          { subject: { kind: 'actor', id: 'peer' }, facts: { onField: bool(!onField), autumnPlatform: fact({ kind: 'enum', value: expectedElement }) } },
        ];
        for (const recipient of ['actor', 'peer']) for (const element of ['pyro', 'cryo']) {
          const target = 'attribute.' + element + 'Bonus';
          const binding = { kind: 'attribute', key: { namespace: 'builtin', id: target }, actor: { role: 'recipient' }, at: { kind: 'current', phase: 'same' } };
          const output = engine.evaluateCombatBindings(team.team.program, context, { value: binding }, { ...request.frame, ownerId: recipient, recipientId: recipient, contributorId: null, factOverrides, hit: null }).outputs.value;
          const eligible = timeMs >= 100 && timeMs < 300 && element === expectedElement && (recipient === 'actor' ? onField : !onField);
          // Under the unified default-evaluable contract, an unspecified platform fact falls back to 0 rather than unknown.
          const expected = !eligible ? 0 : recipient === 'peer' ? rate : platform === expectedElement ? rate : 0;
          const value = output.state === 'known' ? output.value.value : null;
          const row = { entity: definition.id, field: '/buffs/0', probe: '所处平台', timeMs, platform, onField, recipient, target, value, expected };
          if (value !== expected) { row.issue = '场景贡献或到期不符'; gaps.push(row); }
          triggers.push(row);
          if (timeMs === 100 && platform === expectedElement && onField && recipient === 'actor' && element === expectedElement) rows.push(row);
        }
      }
      continue;
    }
    if (definition.buffs.some(buff => buff.trigger)) {
      const peer = auditBuild(entities.characters.find(entry => entry.id === 'lisa'), entities.weapons.find(entry => entry.id === 'apprenticesnotes'));
      const cases = auditSceneTrigger(definition, sourceById.get(definition.id)?.text ?? '', build, peer, engine, auditHit);
      triggers.push(...cases);
      rows.push(...cases.filter(row => row.probe === '同刻触发后'));
      gaps.push(...cases.filter(row => row.issue));
      continue;
    }
    const endMs = definition.durationMs ?? 1000;
    const sceneText = sourceById.get(definition.id)?.text ?? '';
    const moonField = sceneText.includes('月兆等级至少为初辉');
    const moon = entities.characters.find(entry => entry.id === 'aino');
    const members = [{ id: 'actor', build }];
    if (moonField) members.push({ id: 'moon', build: auditBuild(moon, entities.weapons.find(entry => entry.id === 'wastergreatsword')) });
    const selection = [{ definition, startMs: 0, endMs }];
    const prepared = engine.prepareStructuredBuilds(members, [], selection);
    if (!prepared.ok) { gaps.push({ entity: definition.id, field: '/buffs', diagnostics: prepared.diagnostics }); continue; }
    const t = c.talents[0], h = t.hits[0], { setup, request } = auditHit(c, t, h);
    const text = sourceById.get(definition.id)?.text ?? '';
    const times = [endMs - 1, endMs].map(time => { setup.events[0].timeMs = time; return engine.createStructuredCombatContext(prepared.team, setup); });
    for (const [b, buff] of definition.buffs.entries()) for (const [i, mod] of buff.modifiers.entries()) {
      const target = mod.target, expected = sourceAmount(text, target), field = '/buffs/' + b + '/modifiers/' + i;
      const binding = { kind: 'attribute', key: { namespace: 'builtin', id: target }, actor: { role: 'owner' }, at: { kind: 'current', phase: 'same' } };
      const reaction = target.startsWith('attribute.reaction.');
      const probes = reaction ? ['swirl', 'bloom', 'burgeon', 'hyperbloom', 'overloaded', 'electro-charged', 'stellar-swirl', 'lunar-bloom', 'lunar-charged', 'ordinary'] : ['ordinary'];
      let counted = false;
      for (const probe of probes) {
        const family = ['swirl', 'bloom', 'burgeon', 'hyperbloom', 'overloaded', 'electro-charged'].includes(probe) ? 'transformative' : probe;
        const matches = !reaction || (target === 'attribute.reaction.electro-charged.rangeBonus' ? probe === 'electro-charged'
          : target.includes('.transformative.') ? (text.includes('感电反应') ? probe === 'electro-charged' : text.includes('星扩散') ? probe === 'swirl' : ['bloom', 'burgeon', 'hyperbloom'].includes(probe))
          : target.includes('.stellar-swirl.') ? probe === 'stellar-swirl' : probe === 'lunar-bloom');
        const hit = reaction ? { skillId: null, hitId: null, category: null, element: probe === 'swirl' ? 'hydro' : probe === 'electro-charged' ? 'electro' : 'dendro', family, origin: 'reaction', reactionId: probe } : null;
        const [active, expired] = times.map(context => engine.evaluateCombatBindings(prepared.team.program, context, { value: binding },
          { ...request.frame, ownerId: 'actor', recipientId: 'actor', contributorId: null, hit }).outputs.value?.value?.value ?? null);
        const row = { entity: definition.id, field, target, probe, active, expired, expectedDelta: matches ? expected : 0 };
        if (moonField) {
          const alone = engine.prepareStructuredBuilds(members.slice(0, 1), [], selection).team;
          setup.events[0].timeMs = 1;
          const context = engine.createStructuredCombatContext(alone, setup);
          row.withoutMoonsign = engine.evaluateCombatBindings(alone.program, context, { value: binding }, { ...request.frame, ownerId: 'actor', recipientId: 'actor', contributorId: null, hit }).outputs.value?.value?.value;
          if (row.withoutMoonsign !== expired) row.issue = '场景贡献或到期不符';
        }
        const duration = text.match(/持续([\d.]+)秒/);
        if (!Number.isFinite(expected) || active === null || expired === null || Math.abs(active - expired - row.expectedDelta) > 1e-8
          || duration && Number(duration[1]) * 1000 !== definition.durationMs) row.issue = '场景贡献或到期不符';
        if (reaction) branches.push(row);
        if (matches && !counted) { rows.push(row); counted = true; }
        if (row.issue) gaps.push(row);
      }
    }
  }
  const observed = new Set(rows.map(row => row.entity));
  const failedCases = gaps.length;
  for (const source of sources) {
    if (verified.has(source.entity + source.field)) { observed.add(source.entity); continue; }
    if (ids.has(source.entity) && observed.has(source.entity) && !source.issue) continue;
    gaps.push({ entity: source.entity, field: source.field, text: source.text,
      ...(source.missingFields ? { missingFields: source.missingFields } : {}),
      ...(source.evidence ? { evidence: source.evidence } : {}),
      issue: source.issue ?? (ids.has(source.entity) ? '已登记，尚无实际贡献用例' : '尚未采用此条款') });
  }
  const incomplete = new Set(gaps.map(row => row.entity));
  return { rows, gaps, branches, triggers, summary: { publicSceneSourceClauses: sourceById.size,
    completePublicSceneClauses: [...sourceById.keys()].filter(id => observed.has(id) && !incomplete.has(id)).length,
    publicSceneDefinitions: definitions.length, publicSceneContributions: rows.length, publicSceneReactionCases: branches.length, publicSceneTriggerCases: triggers.length,
    publicSceneChecksFailed: failedCases, publicSceneSourceGaps: gaps.filter(row => row.text).length } };
}
