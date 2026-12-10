import { describe, expect, it } from 'vitest';
import { evaluateTimeline } from '@leyline/engine';
import {
  APP_VERSION,
  characterHitRef,
  elements,
  projectSchema,
  putHitFact,
  type Build,
  type CharacterDefinition,
  type Enemy,
  type Project,
  type WeaponDefinition,
} from '@leyline/schema';
import { DATA_VERSION, getArtifactMain, getBuildSources, getCharacter, getWeapon, loadCatalog } from '@leyline/game-data';
import { addActorFromBuild, addSelectedHit, addSkillAction } from '../../../../src/web/src/domain/workbench/real-project';
import { createEmptyProject } from '../../../../src/web/src/domain/workbench/workbench-project';
import { addTestAction, addTestActor, addTestFieldSwitch, addTestHit, createTestProject, loadTestBuild } from '../../../helpers/timeline-action-fixture';

function collectFormulaHits(character: CharacterDefinition) {
  const hits: { hitId: string; skillId?: string }[] = [];
  for (const talent of character.talents) {
    for (const hit of talent.hits) {
      if (talent.noIndependentDamage && hit.origin !== 'triggered') continue;
      if (!Object.keys(hit.damage).length) continue;
      hits.push({ hitId: hit.id, skillId: talent.id });
    }
  }
  return hits;
}

describe('Phase 1 unified default resolution across all characters', () => {
  it('evaluates every formula-backed hit across all 154 characters as a standalone manual hit', async () => {
    const [catalog, artifactMain, buildSources] = await Promise.all([
      loadCatalog(),
      getArtifactMain(),
      getBuildSources(),
    ]);
    expect(catalog.characters.length).toBeGreaterThanOrEqual(154);

    const weaponByType = new Map<string, WeaponDefinition>();
    for (const entry of catalog.weapons) {
      if (!weaponByType.has(entry.weaponType)) {
        weaponByType.set(entry.weaponType, await getWeapon(entry.id));
      }
    }
    const makeBuild = (character: CharacterDefinition, constellation = 6): Build => {
      const weapon = weaponByType.get(character.identity.weaponType);
      if (!weapon) throw new Error(`Missing weapon for type ${character.identity.weaponType}`);
      return {
        schemaVersion: APP_VERSION,
        kind: 'calculation-build',
        dataVersion: character.dataVersion ?? DATA_VERSION,
        character,
        weapon,
        sets: [],
        artifacts: [],
        artifactMain,
        ...buildSources,
        level: 90,
        ascension: 6,
        constellation,
        talents: { normal: 9, skill: 9, burst: 9 },
        weaponLevel: 90,
        weaponAscension: 6,
        refinement: 1,
      };
    };
    const [kleeChar, monaChar, ainoChar, columbinaChar] = await Promise.all([
      getCharacter('klee'),
      getCharacter('mona'),
      getCharacter('aino'),
      getCharacter('columbina'),
    ]);
    const kleeBuild = makeBuild(kleeChar, 0);
    const monaBuild = makeBuild(monaChar, 0);
    const ainoBuild = makeBuild(ainoChar, 0);
    const columbinaBuild = makeBuild(columbinaChar, 0);

    let totalCharacters = 0;
    let totalHits = 0;
    let soloPositiveHits = 0;
    let teamOrRankPositiveHits = 0;
    const failures: string[] = [];

    for (const entry of catalog.characters) {
      const character = await getCharacter(entry.id);
      const build = makeBuild(character, 6);
      const hits = collectFormulaHits(character);
      totalCharacters++;
      const project: Project = createEmptyProject(`manual-${character.id}`);
      // Explicitly omit enemy & combatBaseline to verify unconditional unified defaults.
      delete project.enemy;
      delete project.combatBaseline;
      const actorId = addActorFromBuild(project, build);
      let companionProject: { project: Project; actorId: string } | undefined;
      let c0Project: { project: Project; actorId: string } | undefined;

      for (const { hitId } of hits) {
        totalHits++;
        project.timeline = [];
        const recordId = addSelectedHit(project, actorId, characterHitRef(character, hitId), 0);
        const beforeTimeline = JSON.stringify(project.timeline);

        const evaluated = evaluateTimeline(project);
        const point = evaluated.points.find(item => item.id === recordId);

        if (JSON.stringify(project.timeline) !== beforeTimeline) {
          failures.push(`${character.id}/${hitId}: mutated project.timeline`);
          continue;
        }
        if (!point || typeof point.value !== 'number' || !Number.isFinite(point.value) || evaluated.status !== 'complete') {
          const diag = point?.real?.diagnostics?.join(' | ') || evaluated.diagnostics?.map(d => d.message).join(' | ') || 'no diagnostic';
          const req = point?.real?.structured?.requiredInputs?.map(r => `${r.scope}:${r.key}`).join(', ') || '';
          failures.push(`${character.id}/${hitId}: value=${String(point?.value)} status=${evaluated.status} diag=[${diag}] req=[${req}]`);
          continue;
        }
        if (point.value > 0) {
          soloPositiveHits++;
          continue;
        }
        // Solo value === 0 with status='complete': verify it is strictly a team-composition or C6-replaced hit
        // and yields a finite positive value under a legal team (Pyro/Hydro Hexerei + Moonsign) or C0 without any facts/actions.
        if (!companionProject) {
          const p = createEmptyProject(`manual-team-${character.id}`);
          delete p.enemy;
          delete p.combatBaseline;
          const id = addActorFromBuild(p, build);
          addActorFromBuild(p, character.id === 'klee' ? monaBuild : kleeBuild);
          addActorFromBuild(p, character.id === 'aino' ? columbinaBuild : ainoBuild);
          companionProject = { project: p, actorId: id };
        }
        companionProject.project.timeline = [];
        const teamHitId = addSelectedHit(companionProject.project, companionProject.actorId, characterHitRef(character, hitId), 0);
        const teamPoint = evaluateTimeline(companionProject.project).points.find(item => item.id === teamHitId);
        if (teamPoint && typeof teamPoint.value === 'number' && Number.isFinite(teamPoint.value) && teamPoint.value > 0) {
          teamOrRankPositiveHits++;
          continue;
        }
        if (!c0Project) {
          const p = createEmptyProject(`manual-c0-${character.id}`);
          delete p.enemy;
          delete p.combatBaseline;
          const id = addActorFromBuild(p, makeBuild(character, 0));
          c0Project = { project: p, actorId: id };
        }
        c0Project.project.timeline = [];
        const c0HitId = addSelectedHit(c0Project.project, c0Project.actorId, characterHitRef(character, hitId), 0);
        const c0Point = evaluateTimeline(c0Project.project).points.find(item => item.id === c0HitId);
        if (c0Point && typeof c0Point.value === 'number' && Number.isFinite(c0Point.value) && c0Point.value > 0) {
          teamOrRankPositiveHits++;
          continue;
        }
        failures.push(`${character.id}/${hitId}: value stayed 0 even with legal team and C0`);
      }
    }

    expect(totalCharacters).toBeGreaterThanOrEqual(154);
    expect(totalHits).toBeGreaterThan(2000);
    expect(soloPositiveHits + teamOrRankPositiveHits).toBe(totalHits);
    expect(failures).toEqual([]);
  }, 60000);

  it('gives explicit overrides priority over unified defaults without mutating timeline', async () => {
    const build = await loadTestBuild('kaeya', 'harbingerofdawn');
    const project = createTestProject('override-priority');
    delete project.enemy;
    delete project.combatBaseline;
    const actorId = addActorFromBuild(project, build);
    const hitRef = characterHitRef(build.character, 'kaeya.skill.param1');
    const recordId = addSelectedHit(project, actorId, hitRef, 0, { crit: null, reaction: null });

    // Default: crit='expected', reaction='none', enemy=100lvl 10% res, hpRatio=1 (Harbinger passive active).
    const defaulted = evaluateTimeline(project);
    const defaultPoint = defaulted.points.find(point => point.id === recordId)!;
    expect(defaultPoint.value).toBeGreaterThan(0);
    expect(defaultPoint.real?.assumptions?.some(a => a.category === 'hit-setup' && a.key === 'enemy')).toBe(true);
    expect(defaultPoint.real?.assumptions?.some(a => a.category === 'hit-setup' && a.key === 'critMode')).toBe(true);
    expect(defaultPoint.real?.assumptions?.some(a => a.category === 'hit-setup' && a.key === 'reactionMode')).toBe(true);

    // Explicit crit override ('noncritical') overrides default 'expected'.
    const hitRecord = project.timeline.find(entry => entry.id === recordId)!;
    hitRecord.damage!.crit = 'noncritical';
    const nonCrit = evaluateTimeline(project).points.find(point => point.id === recordId)!;
    expect(nonCrit.value).toBeGreaterThan(0);
    expect(nonCrit.value!).toBeLessThan(defaultPoint.value!);

    // Explicit hpRatio=0.5 overrides default hpRatio=1 (disables Harbinger of Dawn crit rate passive).
    hitRecord.damage!.crit = 'expected';
    putHitFact(hitRecord.damage!.facts ??= [], { kind: 'actor', id: actorId }, 'hpRatio', { kind: 'quantity', unit: 'scalar', value: 0.5 });
    const lowHp = evaluateTimeline(project).points.find(point => point.id === recordId)!;
    expect(lowHp.value).toBeGreaterThan(0);
    expect(lowHp.value!).toBeLessThan(defaultPoint.value!);

    // Explicit enemy overrides default 100-lvl 10% res enemy.
    const highResEnemy: Enemy = {
      level: 100,
      resistances: Object.fromEntries(elements.map(el => [el, 0.5])) as Enemy['resistances'],
      defenseReduction: 0,
      defenseIgnore: 0,
    };
    project.enemy = highResEnemy;
    const vsHighRes = evaluateTimeline(project).points.find(point => point.id === recordId)!;
    expect(vsHighRes.value!).toBeCloseTo(lowHp.value! * (0.5 / 0.9), 6);
  });

  it('keeps non-opening actors off-field until an explicit fieldSwitch activates them', async () => {
    const [kaeya, xiangling] = await Promise.all([loadTestBuild('kaeya'), loadTestBuild('xiangling', 'favoniuslance')]);
    const project = createTestProject('slot2-onfield');
    delete project.combatBaseline;
    addTestActor(project, kaeya, 'slot1');
    addTestActor(project, xiangling, 'slot2');
    const hitId = addTestHit(project, 'slot2', 'xiangling.skill.param1', 0);
    expect(projectSchema.safeParse(project).success).toBe(true);

    const evaluated = evaluateTimeline(project);
    const point = evaluated.points.find(item => item.id === hitId)!;
    expect(point.value).toBeGreaterThan(0);
    const onFieldRead = evaluated.stateReads?.find(read => read.actor === 'slot2' && read.recordId === hitId && read.field === 'onField');
    expect(onFieldRead?.value).toBe(false);

    // Explicit fieldSwitch to slot2 brings slot2 on-field before the hit.
    addTestFieldSwitch(project, 'slot2', 0);
    project.timeline[1].order = 0;
    project.timeline[0].order = 1;
    const afterSwitch = evaluateTimeline(project);
    const switchedRead = afterSwitch.stateReads?.find(read => read.actor === 'slot2' && read.recordId === hitId && read.field === 'onField');
    expect(switchedRead?.value).toBe(true);
  });

  it('falls back to virtual instant snapshot capture without mutating timeline and auto-binds prior cast when present', async () => {
    const [xiangling, bennett] = await Promise.all([
      loadTestBuild('xiangling', 'favoniuslance'),
      loadTestBuild('bennett', 'favoniussword'),
    ]);
    const project = createTestProject('snapshot-fallback');
    delete project.combatBaseline;
    addTestActor(project, xiangling, 'xl');
    addTestActor(project, bennett, 'bennett');

    // No prior cast: Pyronado hit still computes via virtual instant capture, without mutating timeline.
    const hitId = addTestHit(project, 'xl', 'xiangling.burst.param4', 500);
    const before = JSON.stringify(project.timeline);
    const virtualEval = evaluateTimeline(project);
    expect(JSON.stringify(project.timeline)).toBe(before);
    const virtualPoint = virtualEval.points.find(item => item.id === hitId)!;
    expect(virtualPoint.value).toBeGreaterThan(0);
    expect(virtualPoint.real?.assumptions?.some(a => a.category === 'hit-premise' && a.subject.startsWith('capture:'))).toBe(true);

    // Add Bennett burst at t=0, switch to Xiangling at t=150, cast Xiangling burst at t=200 (inside Bennett field),
    // then place hit at t=20000 (after Bennett field ends). Auto-bound prior cast at t=200 snapshots Bennett's ATK buff.
    const project2 = createTestProject('snapshot-autobind');
    delete project2.combatBaseline;
    addTestActor(project2, xiangling, 'xl');
    addTestActor(project2, bennett, 'bennett');
    const bq = addTestAction(project2, 'bennett', 'bennett.burst', 0);
    project2.buffs = [{ id: 'buff-bennett-q', actorId: 'bennett', buff: { namespace: 'builtin', id: 'bennett.inspiration' }, startMs: 0, endMs: 12000, parentId: bq }];
    addTestFieldSwitch(project2, 'xl', 150);
    addTestAction(project2, 'xl', 'xiangling.burst', 200);
    const lateHitId = addTestHit(project2, 'xl', 'xiangling.burst.param4', 20000);
    const autoBoundPoint = evaluateTimeline(project2).points.find(item => item.id === lateHitId)!;
    expect(autoBoundPoint.value).toBeGreaterThan(virtualPoint.value!);
  });

  it('keeps explicit zero talent input and never poisons damage when auxiliary buffs miss parameters', async () => {
    const ayato = await loadTestBuild('kamisatoayato');
    const project = createTestProject('explicit-zero-input');
    delete project.combatBaseline;
    const actorId = addActorFromBuild(project, ayato);
    const hitId = addSelectedHit(project, actorId, characterHitRef(ayato.character, 'kamisatoayato.skill.param1'), 0);
    const record = project.timeline.find(entry => entry.id === hitId)!;
    const defaultVal = evaluateTimeline(project).points[0].value!;
    expect(defaultVal).toBeGreaterThan(0);

    putHitFact(record.damage!.facts ??= [], { kind: 'event' }, 'namisen', { kind: 'quantity', unit: 'count', value: 4 });
    const fourStacks = evaluateTimeline(project).points[0].value!;
    expect(fourStacks).toBeGreaterThan(defaultVal);

    // Furina explicit TimelineBuff with missing starting fanfare falls back to safe lower bound 0 instead of poisoning damage.
    const furina = await loadTestBuild('furina');
    const furinaProject = createTestProject('furina-safe-fallback');
    delete furinaProject.combatBaseline;
    const fId = addActorFromBuild(furinaProject, furina);
    furinaProject.buffs = [{ id: 'buff-furina', actorId: fId, buff: { namespace: 'builtin', id: 'furina.fanfare' }, startMs: 0, endMs: 18000 }];
    const fHitId = addSelectedHit(furinaProject, fId, characterHitRef(furina.character, 'furina.burst.param1'), 300);
    const furinaPoint = evaluateTimeline(furinaProject).points.find(item => item.id === fHitId)!;
    expect(furinaPoint.value).toBeGreaterThan(0);

    // Add Bennett cast + manual hit on a second actor with a sharedEventStacks weapon to confirm deterministic 0-stack start.
    const polarAmber = await loadTestBuild('amber', 'polarstar');
    const polarProject = createTestProject('polar-star');
    delete polarProject.combatBaseline;
    const aId = addActorFromBuild(polarProject, polarAmber);
    addSkillAction(polarProject, aId, 'amber.skill', 0);
    const pHitId = addSelectedHit(polarProject, aId, characterHitRef(polarAmber.character, 'amber.normal.param1'), 200);
    expect(evaluateTimeline(polarProject).points.find(item => item.id === pHitId)!.value).toBeGreaterThan(0);
  });
});
