import { authoredHitEntries } from '../../catalog/domain-modules.mjs';
import { auditBuild, auditHit, fact, number, novice, setGateFacts, setAuditDefaults, projectQuery, projectFacts } from './roster-audit-settings.mjs';
import {
  agrees,
  ascensionLevels,
  convertedElements,
  elementRepresentatives,
  lifecycle,
  parameterRefs,
  referenceDamage,
  talentDetailKind,
  withRanks,
} from './roster-reference-damage.mjs';
import { gateCases } from './roster-gate-cases.mjs';
import { probeCaptureComparison, probeCountCases, probeElementCases, probeExclusions } from './roster-hit-probes.mjs';

export { rosterEquipmentEvaluation } from './roster-equipment-evaluation.mjs';
export { auditBuild, auditHit } from './roster-audit-settings.mjs';
export { auditReactionBlessings } from './roster-blessing-audit.mjs';
export { auditResonances } from './roster-resonance-audit.mjs';
export { auditPublicScenes } from './roster-public-scene-audit.mjs';
export { auditCharacterClauses } from './roster-clause-audit.mjs';

function collectTalentDetails(character, talent, index, out) {
  const meta = character.metadata.talents[index], entries = authoredHitEntries(character.metadata, talent.id);
  const parameters = parameterRefs([entries.map(row => row.hit.base), ...character.metadata.talents.map(t => t.buffs), ...character.metadata.passives.map(p => p.buffs), ...character.metadata.constellations.map(c => c.buffs)], talent.id);
  for (const [j, detail] of meta.details.entries()) {
    const keys = [...new Set([...detail.template.matchAll(/\{(param\d+)(?:[:}])/g)].map(match => match[1]))];
    const kind = talentDetailKind(detail.label);
    const field = '/talents/' + index + '/details/' + j;
    const detailRow = { entity: character.id, skill: talent.id, field,
      name: detail.label, kind, template: detail.template, parameters: keys };
    if (kind === '属性或机制') {
      detailRow.boundContributionParameters = keys.filter(key => parameters.has(key));
      detailRow.missingContributionParameters = keys.filter(key => !parameters.has(key));
      const source = 'src/game-data/data/characters/' + character.id + '.json#' + field;
      const interpretation = lifecycle.interpretations.find(row => row.entity === character.id && row.fields.includes(field));
      out.otherDetails.push({ ...detailRow, kind: '属性或机制贡献', source, ...(interpretation ? { reason: interpretation.reason } : {}) });
    } else if (kind === '子段总计' || kind === '时间' || kind === '资源') {
      out.otherDetails.push({ ...detailRow, kind: kind === '时间' ? '时间参数' : kind === '资源' ? '资源参数' : kind });
    }
    out.talentDetails.push(detailRow);
    if (kind !== '伤害') continue;
    if (keys.some(key => !parameters.has(key))) {
      const remaining = lifecycle.pendingHits.find(row => row.entity === character.id && row.field === field);
      out.gaps.push({ entity: character.id, field, name: detail.label, parameters: keys, issue: remaining?.reason ?? '详情倍率尚需判定独立命中或机制归属',
        ...(remaining ? { classification: remaining.classification, missingFields: remaining.missingFields } : {}) });
    }
  }
  return entries;
}

function summarizeRoster(entities, rows, gaps, otherDetails, talentDetails) {
  return {
    settings: '默认角色与对应一星武器均为一级零突破、零命、精一、天赋一级、无圣遗物。敌人与角色同级、各抗性10%，不暴击，不另加反应。默认计数取技能下界。受门槛约束的命中按授予条件设置突破、命座、队伍和明确事实。奈芙尔纯精通虚影段使用一级祭礼残章。保留增益生效时的独立数值对照，并逐项记录关闭实例后的基础值。',
    rows, gaps, otherDetails, talentDetails,
    summary: {
      talents: entities.characters.reduce((count, character) => count + character.talents.length, 0),
      talentDetails: talentDetails.length,
      healingDetails: talentDetails.filter(row => row.kind === '治疗量').length,
      shieldDetails: talentDetails.filter(row => row.kind === '护盾吸收量').length,
      evaluated: rows.length,
      numeric: rows.filter(row => row.value !== null).length,
      compared: rows.filter(row => row.expected !== undefined).length,
      neutralComparisons: rows.filter(row => row.baseComparison).length,
      mismatches: rows.filter(row => row.issue === '独立基础伤害不符').length,
      duplicate: rows.filter(row => row.issue === '同一命中重复结算').length,
      missingBindings: rows.filter(row => row.issue === '伤害族或求值公式未绑定').length,
      missingValues: rows.filter(row => row.issue === '缺少求值输入或公式').length,
      conditionFailures: rows.filter(row => ['不满足单项门槛仍有贡献或缺值', '条件分支缺失或重复', '元素转化分支不符', '未解锁命中仍有贡献或缺值',
        '重击的出手侧或缺项判定不符', '捕获点属性或缺项判定不符'].includes(row.issue)).length,
      elementCases: rows.reduce((sum, row) => sum + (row.elementCases?.length ?? 0), 0),
      countCases: rows.reduce((sum, row) => sum + (row.countCases?.length ?? 0), 0),
      countFailures: rows.filter(row => row.issue === '合法计数或精通配装缺少数值' || row.issue === '计数或精通缩放数值不符').length,
      positiveHits: rows.filter(row => row.value > 0 || [...row.branches ?? [], ...row.countCases ?? []].some(test => test.value > 0)).length,
      familyCases: rows.reduce((sum, row) => sum + (row.branches?.length ?? 0), 0),
      conditionExclusions: rows.reduce((sum, row) => sum + (row.exclusions?.length ?? 0), 0),
      detailCandidates: gaps.filter(row => !row.hit).length,
      contextualDetails: otherDetails.length,
      contextualContributionsPending: otherDetails.filter(row => row.kind === '属性或机制贡献' && row.missingContributionParameters.length).length,
    },
  };
}

export function rosterEvaluation(entities, engine, onQuery) {
  const rows = [], gaps = [], otherDetails = [], talentDetails = [];
  const weapons = new Map(entities.weapons.map(weapon => [weapon.id, weapon]));
  const characters = new Map(entities.characters.map(character => [character.id, character]));
  for (const character of entities.characters) {
    const build = auditBuild(character, weapons.get(novice[character.identity.weaponType]));
    const preparedTeams = new Map();
    function prepare(candidate, party) {
      const key = JSON.stringify([candidate.weapon.id, candidate.ascension, candidate.constellation, candidate.refinement, party]);
      if (!preparedTeams.has(key)) {
        const members = [{ id: 'actor', build: candidate }, ...party.map((element, i) => ({ id: 'party-element-' + i, element }))];
        const prepared = engine.prepareStructuredBuilds(members);
        if (!prepared.ok) throw new Error(character.id + ': ' + JSON.stringify(prepared.diagnostics));
        preparedTeams.set(key, prepared.team);
      }
      return preparedTeams.get(key);
    }
    for (const [i, talent] of character.talents.entries()) {
      const entries = collectTalentDetails(character, talent, i, { gaps, otherDetails, talentDetails });
      for (const [j, hit] of talent.hits.entries()) {
        const { hit: declaration, field, unlock } = entries[j];
        const masteryOnly = declaration.base?.inputs?.basis?.inputs?.attribute?.stat === 'elementalMastery' && character.id === 'nefer';
        const baseline = masteryOnly ? { ...build, weapon: weapons.get('sacrificialfragments') } : build;
        const owner = withRanks(baseline, unlock?.rank ? { [unlock.state]: unlock.rank } : {});
        const defaultParty = ['partyPriorityElement', 'strikingHand'].includes(hit.elementBy) ? ['pyro'] : [];
        const cases = gateCases(character, talent, declaration, owner, defaultParty);
        const enabled = cases.find(test => test.active);
        const party = enabled?.party ?? defaultParty;
        const gateBuild = withRanks(owner, enabled?.ranks ?? {});
        const activeTeam = prepare(gateBuild, party);
        const { setup, request } = auditHit(character, talent, hit);
        setAuditDefaults(character, request.frame);
        setup.targets[0].facts.targetHpRatio = number('scalar', 1);
        if (enabled) setGateFacts(character, request.frame, enabled.values);
        if (hit.elementBy === 'absorbedElement') request.frame.facts[hit.elementBy] = fact({ kind: 'enum', value: party.find(e => convertedElements.includes(e)) ?? 'pyro' });
        if (hit.elementBy === 'strikingHand') request.frame.facts.strikingHand = fact({ kind: 'enum', value: 'right' });
        if (declaration.family === 'stellar-conduct') request.frame.facts.stellarAttachments = number('count', 1);
        setup.targets[0].inputs.level = number('count', gateBuild.level);
        const evaluated = engine.evaluateStructuredHit(activeTeam, setup, request);
        const expected = referenceDamage(gateBuild, talent, declaration, setup, request, party);
        if (onQuery) {
          const anchor = setup.events.find(event => event.kind === 'capture');
          const teammates = party.map(element => {
            const member = characters.get(elementRepresentatives[element]);
            return auditBuild(member, weapons.get(novice[member.identity.weaponType]));
          });
          onQuery({ label: character.id + '/' + hit.id, build: gateBuild, damage: projectQuery(request, setup.targets[0].facts), expected: Number.isFinite(expected) ? expected : null,
            ...(teammates.length ? { teammate: teammates[0] } : {}),
            ...(teammates.length > 1 ? { additionalMembers: teammates.slice(1) } : {}),
            ...(anchor ? { capture: { skillId: anchor.skillId, phase: request.frame.captures[anchor.id].phase,
              ...(anchor.subjectFacts?.length ? { facts: projectFacts(anchor.subjectFacts, anchor.facts) } : {}) } } : {}) });
        }
        const applied = [...new Set(evaluated.trace.filter(node => node.kind === 'effect' && node.value?.kind === 'quantity' && node.value.value !== 0)
          .map(node => node.context?.effectInstanceId).filter(Boolean))];
        const value = evaluated.totals.all.state === 'known' ? evaluated.totals.all.value.value : null;
        const row = { entity: character.id, field, ...(unlock ? { unlock } : {}), hit: hit.id, value, status: evaluated.execution };
        if (Number.isFinite(expected) && value !== null) {
          row.expected = expected;
          if (!agrees(value, expected)) row.issue = '独立基础伤害不符';
          if (applied.length) {
            const context = engine.createStructuredCombatContext(activeTeam, setup);
            context.effectRevisions = applied.map(instanceId => ({ instanceId, disabled: true }));
            const neutral = engine.evaluateStructuredHit(activeTeam, setup, request, { context }).totals.all.value?.value ?? null;
            const expectedBase = referenceDamage(gateBuild, talent, declaration, setup, request, party, false);
            row.baseComparison = { excludedInstances: applied, value: neutral, expected: expectedBase };
            if (!agrees(neutral, expectedBase)) row.issue = '独立基础伤害不符';
          }
        }
        if (unlock?.rank) {
          const locked = withRanks(gateBuild, { [unlock.state]: unlock.rank - 1 });
          locked.level = ascensionLevels[locked.ascension];
          row.lockedValue = engine.evaluateStructuredHit(prepare(locked, party), setup, request).totals.all.value?.value ?? null;
          if (row.lockedValue !== 0) row.issue = '未解锁命中仍有贡献或缺值';
        }
        if (enabled && Object.keys(enabled.values).length) row.activeFacts = enabled.values;
        if (gateBuild.ascension || gateBuild.constellation) row.activeRanks = { ascension: gateBuild.ascension, constellation: gateBuild.constellation };
        if (party.length) row.party = party;
        if (masteryOnly) row.weapon = gateBuild.weapon.id;
        const probeContext = {
          probe: { character, talent, hit, declaration, setup, request },
          state: { gateBuild, owner, party, activeTeam, enabled, cases },
          runtime: { prepare, engine, weapons: entities.weapons },
        };
        probeElementCases(probeContext, row);
        probeCaptureComparison(probeContext, row);
        probeCountCases(probeContext, row);
        probeExclusions(probeContext, row);
        if (evaluated.outputs.length > 1) row.issue = '同一命中重复结算';
        else if (!Object.keys(hit.damage).length) row.issue = '伤害族或求值公式未绑定';
        else if (value === null) {
          row.issue = '缺少求值输入或公式'; row.inputs = evaluated.requiredInputs.map(input => ({ key: input.key, scope: input.scope }));
          row.diagnostics = [...new Set(evaluated.diagnostics.map(d => d.message))];
        }
        const positive = row.value > 0 || [...row.branches ?? [], ...row.countCases ?? []].some(test => test.value > 0);
        if (!positive) row.issue ??= '有效设定下未得到正伤害';
        if (!Number.isFinite(expected)) row.issue ??= '缺少独立数值对照';
        rows.push(row);
        if (row.issue) gaps.push(row);
      }
    }
  }
  return summarizeRoster(entities, rows, gaps, otherDetails, talentDetails);
}
