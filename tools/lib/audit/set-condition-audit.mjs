import { auditBuild, auditHit } from './roster-evaluation.mjs';

const users = [
  ['kaeya', 'dullblade'], ['noelle', 'wastergreatsword'], ['xiangling', 'beginnersprotector'],
  ['amber', 'huntersbow'], ['lisa', 'apprenticesnotes'],
];
const flag = value => ({ value: { kind: 'boolean', value }, provenance: 'explicit', sourceRefs: [] });

export function auditSetConditions(entities, engine) {
  const rows = [];
  const equip = (id, weapon, set, count) => ({
    ...auditBuild(entities.characters.find(c => c.id === id), entities.weapons.find(w => w.id === weapon), [set]),
    theoreticalSetSlots: set.slots.slice(0, count).map(slot => ({ slot, setId: set.id })),
  });
  function prepare(builds) {
    const result = engine.prepareStructuredBuilds(builds.map((build, i) => ({ id: i === 0 ? 'actor' : 'support', build })));
    if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
    return result.team;
  }
  function value(team, setup, request) {
    return engine.evaluateStructuredHit(team, setup, request).totals.all.value?.value ?? null;
  }
  function record(entity, settings, actual, expected) {
    rows.push({ entity, ...settings, actual, expected, ...((expected === null ? actual !== null : !Number.isFinite(actual) || Math.abs(actual - expected) > 1e-7)
      ? { issue: '套装数值或生效条件不符' } : {}) });
  }
  for (const id of ['gladiatorsfinale', 'wandererstroupe']) {
    const set = entities.sets.find(s => s.id === id);
    for (const [actor, weapon] of users) {
      const before = equip(actor, weapon, set, 3), after = equip(actor, weapon, set, 4);
      const three = prepare([before]), four = prepare([after]);
      const talent = before.character.talents[0];
      for (const category of ['normal', 'charged', 'plunge']) {
        const hit = talent.hits.find(h => h.category === category);
        const { setup, request } = auditHit(before.character, talent, hit);
        const base = value(three, setup, request);
        const active = id === 'gladiatorsfinale' ? ['kaeya','noelle','xiangling'].includes(actor) && category === 'normal'
          : ['amber','lisa'].includes(actor) && category === 'charged';
        record(id, { actor, hit: hit.id, category, threePieces: base }, value(four, setup, request), base === null ? null : base * (active ? 1.35 : 1));
      }
    }
  }
  const ice = entities.sets.find(s => s.id === 'blizzardstrayer');
  const iceBuild = equip('kaeya', 'dullblade', ice, 4), iceTeam = prepare([iceBuild]);
  const normal = iceBuild.character.talents[0], strike = normal.hits[0];
  for (const [cryo, frozen, afterImpact] of [[false,false,false], [true,false,false], [false,true,false], [true,true,false], [false,false,true]]) {
    const { setup, request } = auditHit(iceBuild.character, normal, strike);
    setup.targets[0].facts = { 'aura.cryo': flag(cryo), 'aura.frozen': flag(frozen) };
    setup.targets.push({ ...setup.targets[0], id: 'elsewhere', facts: { 'aura.cryo': flag(!cryo), 'aura.frozen': flag(!frozen) } });
    if (afterImpact) setup.stateFrames = [{ id: 'freeze', subject: { kind: 'target', id: 'enemy' }, eventId: 'hit', phase: 'after',
      facts: { 'aura.frozen': flag(true) } }];
    const base = value(iceTeam, setup, request);
    const critRate = .05 + (cryo || frozen ? .2 : 0) + (frozen ? .2 : 0);
    record(ice.id, { cryo, frozen, afterImpact, noncritical: base }, value(iceTeam, setup, { ...request, critMode: 'expected' }),
      base === null ? null : base * (1 + critRate * .5));
  }
  const forest = entities.sets.find(s => s.id === 'deepwoodmemories');
  const dealer = equip('collei', 'huntersbow', forest, 4), peer = equip('aether-dendro', 'dullblade', forest, 4);
  const team = prepare([dealer, peer]), skill = dealer.character.talents[1], damage = skill.hits[0];
  const neutral = auditHit(dealer.character, skill, damage), base = value(team, neutral.setup, neutral.request);
  for (const [hasBuff, time, refresh, reduced] of [
    [true, 1, false, true], [true, 7999, false, true], [true, 8000, false, false],
    [false, 1, false, false], [true, 8100, true, true],
    [true, 9000, true, false], [true, 1001, true, true],
  ]) {
    const { setup, request } = auditHit(dealer.character, skill, damage);
    setup.events[0].timeMs = time;
    setup.buffs = [];
    if (hasBuff) {
      setup.buffs.push({ id: 'dw-1', actorId: 'actor', buff: { namespace: 'builtin', id: 'deepwoodmemories.resistance' }, startMs: 0, endMs: 8000 });
    }
    if (refresh) {
      setup.buffs.push({ id: 'dw-2', actorId: 'support', buff: { namespace: 'builtin', id: 'deepwoodmemories.resistance' }, startMs: 1000, endMs: 9000 });
    }
    record(forest.id, { hasBuff, time, refresh, baseline: base }, value(team, setup, request), base === null ? null : base * (reduced ? 1.1 / .9 : 1));
  }
  function stats(members,holder) {
    const prepared=engine.prepareStructuredBuilds(members);
    if(!prepared.ok)throw Error(JSON.stringify(prepared.diagnostics));
    const first=holder.character.talents[0];
    return (key,buffs=[],time=100,recipient='actor',category='normal')=>{
      const {setup,request}=auditHit(holder.character,first,first.hits[0]);
      Object.assign(setup.events[0],{kind:'capture',timeMs:time,order:100});
      setup.buffs=buffs;
      const ctx=engine.createStructuredCombatContext(prepared.team,setup);
      const binding={kind:'attribute',key:{namespace:'builtin',id:'attribute.'+key},actor:{role:'owner'},at:{kind:'current',phase:'same'}};
      const character=members.find(member=>member.id===recipient).build.character;
      const talent=character.talents.find(skill=>skill.hits.some(hit=>hit.category===category));
      const hit=talent.hits.find(hit=>hit.category===category);
      const frame={...request.frame,ownerId:recipient,recipientId:recipient,contributorId:null,
        hit:{skillId:talent.id,hitId:hit.id,category,element:hit.element,family:'ordinary',origin:'talent',reactionId:null}};
      return engine.evaluateCombatBindings(prepared.team.program,ctx,{value:binding},frame).outputs.value?.value?.value??null;
    };
  }
  const ward=entities.sets.find(s=>s.id==='defenderswill');
  const elements=['pyro','hydro','cryo','electro','anemo','geo','dendro','physical'];
  for (const pieces of [3,4]) for (const party of [[],['cryo','cryo'],['pyro','anemo','geo'],['dendro','electro','hydro'],[null,'pyro']]) {
    const actor=equip('kaeya','dullblade',ward,pieces);
    const members=[{id:'actor',build:actor},...party.map((element,i)=>({id:'peer'+i,...element?{element}:{}}))];
    const read=stats(members,actor);
    const resonance=party.length===3 && new Set(['cryo',...party]).size===4 ? .15 : 0;
    for(const element of elements) {
      const exists=element==='cryo'||party.includes(element);
      const expected=pieces<4||element==='physical' ? resonance : exists ? resonance+.3 : party.includes(null) ? null : resonance;
      record(ward.id,{pieces,party,element},read('resistance.'+element),expected);
    }
  }
  {
    const actor=equip('kaeya','dullblade',ward,4),peer=equip('noelle','wastergreatsword',ward,0);
    const read=stats([{id:'actor',build:actor},{id:'peer',build:peer}],actor);
    for(const element of elements) record(ward.id,{recipient:'peer',element},read('resistance.'+element,[],1,'peer'),0);
  }
  const tenacity=entities.sets.find(s=>s.id==='tenacityofthemillelith');
  const tomBuff=(id,actorId,startMs)=>({id,actorId,buff:{namespace:'builtin',id:'tenacityofthemillelith.skill'},startMs,endMs:startMs+3000});
  for(const pieces of [3,4]) {
    const actor=equip('kaeya','dullblade',tenacity,pieces),support=equip('noelle','wastergreatsword',tenacity,4);
    const read=stats([{id:'actor',build:actor},{id:'support',build:support}],actor);
    const first=tomBuff('tom-0','actor',0), refresh=tomBuff('tom-refresh','actor',500), ally=tomBuff('tom-ally','support',1000);
    for(const [buffs,time,eligible] of [
      [[first],1,pieces===4],[[first],2999,pieces===4],[[first],3000,false],
      [[],1,false],[[first,refresh],3499,pieces===4],[[first,refresh],3500,false],
      [[first,ally],1001,true],[[first,ally],3999,true],[[first,ally],4000,false],
    ]) for(const recipient of ['actor','support']) for(const [key,rate] of [['attackPercent',.2],['shieldStrength',.3]]) {
      const base=read(key,[],time,recipient);
      record(tenacity.id,{pieces,recipient,key,time,sources:buffs.map(b=>b.id)},read(key,buffs,time,recipient),base+(eligible?rate:0));
    }
  }
  const glow=entities.sets.find(s=>s.id==='vourukashasglow');
  for(const pieces of [3,4]) {
    const actor=equip('kaeya','dullblade',glow,pieces),peer=equip('noelle','wastergreatsword',glow,0);
    const read=stats([{id:'actor',build:actor},{id:'peer',build:peer}],actor);
    const layers=Array.from({length:6},(_,i)=>({id:'glow-'+i,actorId:'actor',buff:{namespace:'builtin',id:'vourukashasglow.after-damage'},startMs:1000*i,endMs:1000*i+5000}));
    for(const [buffs,time,stacks] of [
      [[],1,0],[[{...layers[0],actorId:'peer'}],1,0],
      [layers,1,1],[layers,4999,5],[layers,5001,5],[layers,6000,4],[layers,9999,1],[layers,10000,0],
    ]) {
      for(const recipient of ['actor','peer']) for(const category of ['normal','charged','skill','burst']) {
        const expected=recipient==='actor' && pieces===4 && ['skill','burst'].includes(category) ? .1*(1+.8*stacks) : 0;
        record(glow.id,{pieces,recipient,category,time,stacks,sources:buffs.map(b=>b.id)},read('damageBonus',buffs,time,recipient,category),expected);
      }
    }
  }
  return { rows, summary: { setConditionScenarios: rows.length, setConditionFailures: rows.filter(row => row.issue).length } };
}
