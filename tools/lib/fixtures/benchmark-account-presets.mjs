/** Mainstream C6 benchmark presets, tiered effective-roll budgets, and 38 meta teams. */

export const ARCHETYPES = {
  atkCritOnly: {
    stats: ['critRate', 'critDamage', 'attackPercent'],
    rolls: { critAuto: 20, attackPercent: 4 },
  },
  hpOnly: {
    stats: ['hpPercent', 'hp'],
    // Triple HP% mains leave only the flower and plume for HP% substats.
    rolls: { hpPercent: 12, hp: 12 },
  },
  emDefSupport: {
    stats: ['elementalMastery', 'defensePercent', 'energyRecharge'],
    rolls: { elementalMastery: 12, defensePercent: 4, energyRecharge: 8 },
  },
  erFavEmSupport: {
    stats: ['energyRecharge', 'critRate', 'elementalMastery'],
    rolls: { energyRecharge: 8, critRate: 6, elementalMastery: 10 },
  },
  atkCrit: {
    stats: ['critRate', 'critDamage', 'attackPercent', 'energyRecharge'],
    rolls: { critAuto: 22, attackPercent: 4, energyRecharge: 2 },
  },
  atkCritEm: {
    stats: ['critRate', 'critDamage', 'attackPercent', 'elementalMastery'],
    rolls: { critAuto: 20, attackPercent: 4, elementalMastery: 4 },
  },
  atkCritEmEr: {
    stats: ['critRate', 'critDamage', 'attackPercent', 'elementalMastery', 'energyRecharge'],
    rolls: { critAuto: 20, attackPercent: 4, elementalMastery: 4, energyRecharge: 4 },
  },
  atkCritEr: {
    stats: ['critRate', 'critDamage', 'attackPercent', 'energyRecharge'],
    rolls: { critAuto: 20, attackPercent: 4, energyRecharge: 4 },
  },
  hpCrit: {
    stats: ['critRate', 'critDamage', 'hpPercent', 'energyRecharge'],
    rolls: { critAuto: 22, hpPercent: 4, energyRecharge: 2 },
  },
  hpCritEm: {
    stats: ['critRate', 'critDamage', 'hpPercent', 'elementalMastery'],
    rolls: { critAuto: 20, hpPercent: 4, elementalMastery: 4 },
  },
  hpCritEr: {
    stats: ['critRate', 'critDamage', 'hpPercent', 'energyRecharge'],
    rolls: { critAuto: 20, hpPercent: 4, energyRecharge: 4 },
  },
  defCrit: {
    stats: ['critRate', 'critDamage', 'defensePercent', 'energyRecharge'],
    rolls: { critAuto: 22, defensePercent: 4, energyRecharge: 2 },
  },
  defCritEm: {
    stats: ['critRate', 'critDamage', 'defensePercent', 'elementalMastery'],
    rolls: { critAuto: 20, defensePercent: 4, elementalMastery: 4 },
  },
  emCrit: {
    stats: ['critRate', 'critDamage', 'elementalMastery', 'energyRecharge'],
    rolls: { critAuto: 20, elementalMastery: 6, energyRecharge: 2 },
  },
  emCritEr: {
    stats: ['critRate', 'critDamage', 'elementalMastery', 'energyRecharge'],
    rolls: { critAuto: 18, elementalMastery: 6, energyRecharge: 4 },
  },
  emSupport: {
    stats: ['elementalMastery', 'energyRecharge'],
    rolls: { elementalMastery: 12, energyRecharge: 12 },
  },
  emHpSupport: {
    stats: ['elementalMastery', 'hpPercent', 'energyRecharge'],
    rolls: { elementalMastery: 10, hpPercent: 8, energyRecharge: 6 },
  },
  hpSupport: {
    stats: ['hpPercent', 'energyRecharge'],
    rolls: { hpPercent: 12, energyRecharge: 12 },
  },
  atkSupport: {
    stats: ['attackPercent', 'energyRecharge'],
    rolls: { attackPercent: 12, energyRecharge: 12 },
  },
  defSupport: {
    stats: ['defensePercent', 'energyRecharge'],
    rolls: { defensePercent: 12, energyRecharge: 12 },
  },
  erFavHpSupport: {
    stats: ['energyRecharge', 'critRate', 'hpPercent'],
    rolls: { energyRecharge: 10, critRate: 8, hpPercent: 6 },
  },
  erFavAtkSupport: {
    stats: ['energyRecharge', 'critRate', 'attackPercent'],
    rolls: { energyRecharge: 10, critRate: 8, attackPercent: 6 },
  },
  erFavDefSupport: {
    stats: ['energyRecharge', 'critRate', 'defensePercent'],
    rolls: { energyRecharge: 10, critRate: 8, defensePercent: 6 },
  },
};

export const SET_CR_BONUSES = {
  marechausseehunter: 0.36,
  obsidiancodex: 0.40,
  blizzardstrayer: 0.40,
  nightoftheskysunveiling: 0.30,
  adaycarvedfromrisingwinds: 0.20,
  scarletproof: 0.16,
  disenchantmentindeepshadow: 0.16,
  epochaladvent: 0.40,
};

export const CHARACTER_BUILD_PRESETS = {
  // Mondstadt & Liyue 1.x
  amber: {
    weapon: 'thefirstgreatmagic', set: 'crimsonwitchofflames',
    sands: 'attackPercent', goblet: 'pyroBonus', circlet: 'critAuto', archetype: 'atkCritEm',
  },
  barbara: {
    weapon: 'prototypeamber', set: 'oceanhuedclam',
    sands: 'hpPercent', goblet: 'hpPercent', circlet: 'healingBonus', archetype: 'hpSupport',
  },
  beidou: {
    weapon: 'wolfsgravestone', set: 'emblemofseveredfate',
    sands: 'attackPercent', goblet: 'electroBonus', circlet: 'critAuto', archetype: 'atkCritEr',
  },
  bennett: {
    weapon: 'aquilafavonia', set: 'noblesseoblige',
    sands: 'energyRecharge', goblet: 'hpPercent', circlet: 'healingBonus', archetype: 'hpSupport',
  },
  chongyun: {
    weapon: 'wolfsgravestone', set: 'emblemofseveredfate',
    sands: 'attackPercent', goblet: 'cryoBonus', circlet: 'critAuto', archetype: 'atkCritEr',
  },
  diluc: {
    weapon: 'beaconofthereedsea', set: 'crimsonwitchofflames',
    sands: 'elementalMastery', goblet: 'pyroBonus', circlet: 'critAuto', archetype: 'atkCritEm',
  },
  diona: {
    weapon: 'elegyfortheend', set: 'noblesseoblige',
    sands: 'energyRecharge', goblet: 'hpPercent', circlet: 'hpPercent', archetype: 'hpSupport',
  },
  eula: {
    weapon: 'songofbrokenpines', set: 'paleflame',
    sands: 'attackPercent', goblet: 'physicalBonus', circlet: 'critAuto', archetype: 'atkCritEr',
  },
  fischl: {
    weapon: 'polarstar', set: 'goldentroupe',
    sands: 'attackPercent', goblet: 'electroBonus', circlet: 'critAuto', archetype: 'atkCritEm',
  },
  ganyu: {
    weapon: 'amosbow', set: 'wandererstroupe',
    sands: 'elementalMastery', goblet: 'cryoBonus', circlet: 'critAuto', archetype: 'atkCritEm',
  },
  hutao: {
    weapon: 'staffofhoma', set: 'crimsonwitchofflames',
    sands: 'hpPercent', goblet: 'pyroBonus', circlet: 'critAuto', archetype: 'hpCritEm',
  },
  jean: {
    weapon: 'favoniussword', set: 'viridescentvenerer',
    sands: 'energyRecharge', goblet: 'attackPercent', circlet: 'healingBonus', archetype: 'erFavAtkSupport',
  },
  kaeya: {
    weapon: 'mistsplitterreforged', set: 'emblemofseveredfate',
    sands: 'attackPercent', goblet: 'cryoBonus', circlet: 'critAuto', archetype: 'atkCritEr',
  },
  keqing: {
    weapon: 'mistsplitterreforged', set: 'thunderingfury',
    sands: 'attackPercent', goblet: 'electroBonus', circlet: 'critAuto', archetype: 'atkCritEm',
  },
  klee: {
    weapon: 'lostprayertothesacredwinds', set: 'crimsonwitchofflames',
    sands: 'attackPercent', goblet: 'pyroBonus', circlet: 'critAuto', archetype: 'atkCrit',
  },
  lisa: {
    weapon: 'kagurasverity', set: 'emblemofseveredfate',
    sands: 'energyRecharge', goblet: 'electroBonus', circlet: 'critAuto', archetype: 'atkCritEr',
  },
  mona: {
    weapon: 'thrillingtalesofdragonslayers', set: 'noblesseoblige',
    sands: 'energyRecharge', goblet: 'hydroBonus', circlet: 'critAuto', archetype: 'atkCritEr',
  },
  ningguang: {
    weapon: 'lostprayertothesacredwinds', set: 'nighttimewhispersintheechoingwoods',
    sands: 'attackPercent', goblet: 'geoBonus', circlet: 'critAuto', archetype: 'atkCritEr',
  },
  noelle: {
    weapon: 'redhornstonethresher', set: 'marechausseehunter',
    sands: 'defensePercent', goblet: 'geoBonus', circlet: 'critAuto', archetype: 'defCrit',
  },
  qiqi: {
    weapon: 'whitelakefrostfeather', set: 'tenacityofthemillelith',
    sands: 'attackPercent', goblet: 'attackPercent', circlet: 'attackPercent', archetype: 'atkSupport',
  },
  razor: {
    weapon: 'beaconofthereedsea', set: 'paleflame',
    sands: 'attackPercent', goblet: 'physicalBonus', circlet: 'critAuto', archetype: 'atkCrit',
  },
  rosaria: {
    weapon: 'favoniuslance', set: 'noblesseoblige',
    sands: 'energyRecharge', goblet: 'cryoBonus', circlet: 'critRate', archetype: 'atkCritEr',
  },
  sucrose: {
    weapon: 'sacrificialfragments', set: 'viridescentvenerer',
    sands: 'elementalMastery', goblet: 'elementalMastery', circlet: 'elementalMastery', archetype: 'emSupport',
  },
  tartaglia: {
    weapon: 'polarstar', set: 'nymphsdream',
    sands: 'attackPercent', goblet: 'hydroBonus', circlet: 'critAuto', archetype: 'atkCritEmEr',
  },
  venti: {
    weapon: 'thedaybreakchronicles', set: 'viridescentvenerer',
    sands: 'attackPercent', goblet: 'anemoBonus', circlet: 'critAuto', archetype: 'atkCritEmEr',
  },
  xiangling: {
    weapon: 'engulfinglightning', set: 'emblemofseveredfate',
    sands: 'energyRecharge', goblet: 'pyroBonus', circlet: 'critAuto', archetype: 'atkCritEmEr',
  },
  xiao: {
    weapon: 'primordialjadewingedspear', set: 'longnightsoath',
    sands: 'attackPercent', goblet: 'anemoBonus', circlet: 'critAuto', archetype: 'atkCritEr',
  },
  xingqiu: {
    weapon: 'sacrificialsword', set: 'emblemofseveredfate',
    sands: 'attackPercent', goblet: 'hydroBonus', circlet: 'critAuto', archetype: 'atkCritEr',
  },
  xinyan: {
    weapon: 'redhornstonethresher', set: 'paleflame',
    sands: 'attackPercent', goblet: 'physicalBonus', circlet: 'critAuto', archetype: 'defCrit',
  },
  yanfei: {
    weapon: 'lostprayertothesacredwinds', set: 'crimsonwitchofflames',
    sands: 'attackPercent', goblet: 'pyroBonus', circlet: 'critAuto', archetype: 'atkCritEm',
  },
  zhongli: {
    weapon: 'blacktassel', set: 'tenacityofthemillelith',
    sands: 'hpPercent', goblet: 'hpPercent', circlet: 'hpPercent', archetype: 'hpSupport',
  },
  albedo: {
    weapon: 'urakumisugiri', set: 'goldentroupe',
    sands: 'defensePercent', goblet: 'geoBonus', circlet: 'critAuto', archetype: 'defCrit',
  },
  aloy: {
    weapon: 'polarstar', set: 'blizzardstrayer',
    sands: 'attackPercent', goblet: 'cryoBonus', circlet: 'critAuto', archetype: 'atkCrit',
  },
  kaedeharakazuha: {
    weapon: 'freedomsworn', set: 'viridescentvenerer',
    sands: 'elementalMastery', goblet: 'elementalMastery', circlet: 'elementalMastery', archetype: 'emSupport',
  },

  // Inazuma 2.x
  kamisatoayaka: {
    weapon: 'mistsplitterreforged', set: 'blizzardstrayer',
    sands: 'attackPercent', goblet: 'cryoBonus', circlet: 'critAuto', archetype: 'atkCrit',
  },
  yoimiya: {
    weapon: 'thunderingpulse', set: 'shimenawasreminiscence',
    sands: 'attackPercent', goblet: 'pyroBonus', circlet: 'critAuto', archetype: 'atkCritEm',
  },
  sayu: {
    weapon: 'favoniusgreatsword', set: 'viridescentvenerer',
    sands: 'energyRecharge', goblet: 'elementalMastery', circlet: 'elementalMastery', archetype: 'erFavEmSupport',
  },
  raidenshogun: {
    weapon: 'engulfinglightning', set: 'emblemofseveredfate',
    sands: 'energyRecharge', goblet: 'electroBonus', circlet: 'critAuto', archetype: 'atkCritEr',
  },
  kujousara: {
    weapon: 'skywardharp', set: 'emblemofseveredfate',
    sands: 'energyRecharge', goblet: 'electroBonus', circlet: 'critAuto', archetype: 'atkCritEr',
  },
  sangonomiyakokomi: {
    weapon: 'thrillingtalesofdragonslayers', set: 'tenacityofthemillelith',
    sands: 'hpPercent', goblet: 'hpPercent', circlet: 'healingBonus', archetype: 'hpSupport',
  },
  thoma: {
    weapon: 'favoniuslance', set: 'noblesseoblige',
    sands: 'energyRecharge', goblet: 'hpPercent', circlet: 'hpPercent', archetype: 'erFavHpSupport',
  },
  aratakiitto: {
    weapon: 'redhornstonethresher', set: 'huskofopulentdreams',
    sands: 'defensePercent', goblet: 'geoBonus', circlet: 'critAuto', archetype: 'defCrit',
  },
  gorou: {
    weapon: 'favoniuswarbow', set: 'noblesseoblige',
    sands: 'energyRecharge', goblet: 'defensePercent', circlet: 'critRate', archetype: 'erFavDefSupport',
  },
  shenhe: {
    weapon: 'calamityqueller', set: 'noblesseoblige',
    sands: 'attackPercent', goblet: 'attackPercent', circlet: 'attackPercent', archetype: 'atkSupport',
  },
  yunjin: {
    weapon: 'favoniuslance', set: 'huskofopulentdreams',
    sands: 'defensePercent', goblet: 'defensePercent', circlet: 'defensePercent', archetype: 'erFavDefSupport',
  },
  yaemiko: {
    weapon: 'kagurasverity', set: 'disenchantmentindeepshadow',
    sands: 'attackPercent', goblet: 'electroBonus', circlet: 'critAuto', archetype: 'atkCritEm',
  },
  kamisatoayato: {
    weapon: 'harangeppakufutsu', set: 'gladiatorsfinale',
    sands: 'attackPercent', goblet: 'hydroBonus', circlet: 'critAuto', archetype: 'atkCritEr',
  },
  yelan: {
    weapon: 'aquasimulacra', set: 'emblemofseveredfate',
    sands: 'hpPercent', goblet: 'hydroBonus', circlet: 'critAuto', archetype: 'hpCritEr',
  },
  kukishinobu: {
    weapon: 'freedomsworn', set: 'flowerofparadiselost',
    sands: 'elementalMastery', goblet: 'elementalMastery', circlet: 'elementalMastery', archetype: 'emHpSupport',
  },
  shikanoinheizou: {
    weapon: 'kagurasverity', set: 'viridescentvenerer',
    sands: 'attackPercent', goblet: 'anemoBonus', circlet: 'critAuto', archetype: 'atkCritEr',
  },

  // Sumeru 3.x
  tighnari: {
    weapon: 'hunterspath', set: 'wandererstroupe',
    sands: 'elementalMastery', goblet: 'dendroBonus', circlet: 'critAuto', archetype: 'emCrit',
  },
  collei: {
    weapon: 'elegyfortheend', set: 'deepwoodmemories',
    sands: 'energyRecharge', goblet: 'dendroBonus', circlet: 'critAuto', archetype: 'atkCritEr',
  },
  dori: {
    weapon: 'favoniusgreatsword', set: 'noblesseoblige',
    sands: 'energyRecharge', goblet: 'hpPercent', circlet: 'healingBonus', archetype: 'erFavHpSupport',
  },
  candace: {
    weapon: 'favoniuslance', set: 'noblesseoblige',
    sands: 'energyRecharge', goblet: 'hpPercent', circlet: 'hpPercent', archetype: 'erFavHpSupport',
  },
  cyno: {
    weapon: 'staffofthescarletsands', set: 'disenchantmentindeepshadow',
    sands: 'elementalMastery', goblet: 'attackPercent', circlet: 'critAuto', archetype: 'emCritEr',
  },
  nilou: {
    weapon: 'keyofkhajnisut', set: ['tenacityofthemillelith', 'vourukashasglow'],
    sands: 'hpPercent', goblet: 'hpPercent', circlet: 'hpPercent', archetype: 'hpSupport',
  },
  nahida: {
    weapon: 'athousandfloatingdreams', set: 'deepwoodmemories',
    sands: 'elementalMastery', goblet: 'dendroBonus', circlet: 'critAuto', archetype: 'emCrit',
  },
  layla: {
    weapon: 'keyofkhajnisut', set: 'tenacityofthemillelith',
    sands: 'hpPercent', goblet: 'hpPercent', circlet: 'hpPercent', archetype: 'hpSupport',
  },
  wanderer: {
    weapon: 'tulaytullahsremembrance', set: 'desertpavilionchronicle',
    sands: 'attackPercent', goblet: 'anemoBonus', circlet: 'critAuto', archetype: 'atkCritEr',
  },
  faruzan: {
    weapon: 'favoniuswarbow', set: 'tenacityofthemillelith',
    sands: 'energyRecharge', goblet: 'anemoBonus', circlet: 'critRate', archetype: 'atkCritEr',
  },
  yaoyao: {
    weapon: 'blacktassel', set: 'deepwoodmemories',
    sands: 'energyRecharge', goblet: 'hpPercent', circlet: 'healingBonus', archetype: 'hpSupport',
  },
  alhaitham: {
    weapon: 'lightoffoliarincision', set: 'gildeddreams',
    sands: 'elementalMastery', goblet: 'dendroBonus', circlet: 'critAuto', archetype: 'emCrit',
  },
  dehya: {
    weapon: 'beaconofthereedsea', set: 'vourukashasglow',
    sands: 'hpPercent', goblet: 'pyroBonus', circlet: 'critAuto', archetype: 'hpCritEr',
  },
  mika: {
    weapon: 'favoniuslance', set: 'noblesseoblige',
    sands: 'energyRecharge', goblet: 'hpPercent', circlet: 'healingBonus', archetype: 'erFavHpSupport',
  },
  baizhu: {
    weapon: 'jadefallssplendor', set: 'deepwoodmemories',
    sands: 'hpPercent', goblet: 'hpPercent', circlet: 'hpPercent', archetype: 'hpSupport',
  },
  kaveh: {
    weapon: 'mailedflower', set: 'flowerofparadiselost',
    sands: 'energyRecharge', goblet: 'elementalMastery', circlet: 'elementalMastery', archetype: 'emSupport',
  },
  kirara: {
    weapon: 'keyofkhajnisut', set: 'deepwoodmemories',
    sands: 'hpPercent', goblet: 'hpPercent', circlet: 'hpPercent', archetype: 'hpSupport',
  },

  // Fontaine 4.x
  lyney: {
    weapon: 'thefirstgreatmagic', set: 'marechausseehunter',
    sands: 'attackPercent', goblet: 'pyroBonus', circlet: 'critAuto', archetype: 'atkCrit',
  },
  lynette: {
    weapon: 'favoniussword', set: 'viridescentvenerer',
    sands: 'energyRecharge', goblet: 'anemoBonus', circlet: 'critRate', archetype: 'atkCritEr',
  },
  freminet: {
    weapon: 'songofbrokenpines', set: 'paleflame',
    sands: 'attackPercent', goblet: 'physicalBonus', circlet: 'critAuto', archetype: 'atkCritEr',
  },
  neuvillette: {
    weapon: 'tomeoftheeternalflow', set: 'marechausseehunter',
    sands: 'hpPercent', goblet: 'hydroBonus', circlet: 'critAuto', archetype: 'hpCritEr',
  },
  wriothesley: {
    weapon: 'cashflowsupervision', set: 'disenchantmentindeepshadow',
    sands: 'attackPercent', goblet: 'attackPercent', circlet: 'critAuto', archetype: 'atkCritEm',
  },
  furina: {
    weapon: 'splendoroftranquilwaters', set: 'goldentroupe',
    sands: 'hpPercent', goblet: 'hpPercent', circlet: 'critAuto', archetype: 'hpCritEr',
  },
  charlotte: {
    weapon: 'favoniuscodex', set: 'noblesseoblige',
    sands: 'energyRecharge', goblet: 'attackPercent', circlet: 'healingBonus', archetype: 'erFavAtkSupport',
  },
  navia: {
    weapon: 'verdict', set: 'nighttimewhispersintheechoingwoods',
    sands: 'attackPercent', goblet: 'geoBonus', circlet: 'critAuto', archetype: 'atkCritEr',
  },
  chevreuse: {
    weapon: 'dialoguesofthedesertsages', set: 'noblesseoblige',
    sands: 'hpPercent', goblet: 'hpPercent', circlet: 'hpPercent', archetype: 'hpSupport',
  },
  xianyun: {
    weapon: 'cranesechoingcall', set: 'viridescentvenerer',
    sands: 'attackPercent', goblet: 'attackPercent', circlet: 'attackPercent', archetype: 'atkSupport',
  },
  gaming: {
    weapon: 'serpentspine', set: 'crimsonwitchofflames',
    sands: 'elementalMastery', goblet: 'pyroBonus', circlet: 'critAuto', archetype: 'atkCritEmEr',
  },
  chiori: {
    weapon: 'urakumisugiri', set: 'goldentroupe',
    sands: 'defensePercent', goblet: 'geoBonus', circlet: 'critAuto', archetype: 'defCrit',
  },
  arlecchino: {
    weapon: 'crimsonmoonssemblance', set: 'fragmentofharmonicwhimsy',
    sands: 'attackPercent', goblet: 'pyroBonus', circlet: 'critAuto', archetype: 'atkCritEm',
  },
  sethos: {
    weapon: 'hunterspath', set: 'wandererstroupe',
    sands: 'elementalMastery', goblet: 'electroBonus', circlet: 'critAuto', archetype: 'emCritEr',
  },
  clorinde: {
    weapon: 'absolution', set: 'fragmentofharmonicwhimsy',
    sands: 'attackPercent', goblet: 'electroBonus', circlet: 'critAuto', archetype: 'atkCritEm',
  },
  sigewinne: {
    weapon: 'silvershowerheartstrings', set: 'songofdayspast',
    sands: 'hpPercent', goblet: 'hpPercent', circlet: 'hpPercent', archetype: 'hpSupport',
  },
  emilie: {
    weapon: 'lumidouceelegy', set: 'unfinishedreverie',
    sands: 'attackPercent', goblet: 'dendroBonus', circlet: 'critAuto', archetype: 'atkCritEr',
  },

  // Natlan 5.x
  kachina: {
    weapon: 'favoniuslance', set: 'scrolloftheheroofcindercity',
    sands: 'defensePercent', goblet: 'geoBonus', circlet: 'critRate', archetype: 'defCrit',
  },
  mualani: {
    weapon: 'surfsup', set: 'obsidiancodex',
    sands: 'hpPercent', goblet: 'hydroBonus', circlet: 'critAuto', archetype: 'hpCritEm',
  },
  kinich: {
    weapon: 'fangofthemountainking', set: 'obsidiancodex',
    sands: 'attackPercent', goblet: 'dendroBonus', circlet: 'critAuto', archetype: 'atkCrit',
  },
  xilonen: {
    weapon: 'peakpatrolsong', set: 'scrolloftheheroofcindercity',
    sands: 'defensePercent', goblet: 'defensePercent', circlet: 'healingBonus', archetype: 'defSupport',
  },
  chasca: {
    weapon: 'astralvulturescrimsonplumage', set: 'obsidiancodex',
    sands: 'attackPercent', goblet: 'attackPercent', circlet: 'critAuto', archetype: 'atkCritEm',
  },
  ororon: {
    weapon: 'elegyfortheend', set: 'scrolloftheheroofcindercity',
    sands: 'attackPercent', goblet: 'electroBonus', circlet: 'critAuto', archetype: 'atkCritEr',
  },
  mavuika: {
    weapon: 'athousandblazingsuns', set: 'obsidiancodex',
    sands: 'elementalMastery', goblet: 'pyroBonus', circlet: 'critAuto', archetype: 'atkCritEm',
  },
  citlali: {
    weapon: 'starcallerswatch', set: 'scrolloftheheroofcindercity',
    sands: 'elementalMastery', goblet: 'elementalMastery', circlet: 'elementalMastery', archetype: 'emCritEr',
  },
  lanyan: {
    weapon: 'starcallerswatch', set: 'viridescentvenerer',
    sands: 'attackPercent', goblet: 'attackPercent', circlet: 'attackPercent', archetype: 'atkSupport',
  },
  yumemizukimizuki: {
    weapon: 'sunnymorningsleepin', set: 'viridescentvenerer',
    sands: 'elementalMastery', goblet: 'elementalMastery', circlet: 'critAuto', archetype: 'emCritEr',
  },
  iansan: {
    weapon: 'symphonistofscents', set: 'scrolloftheheroofcindercity',
    sands: 'attackPercent', goblet: 'attackPercent', circlet: 'attackPercent', archetype: 'atkSupport',
  },
  varesa: {
    weapon: 'vividnotions', set: 'longnightsoath',
    sands: 'attackPercent', goblet: 'electroBonus', circlet: 'critAuto', archetype: 'atkCritEr',
  },
  ifa: {
    weapon: 'sunnymorningsleepin', set: 'viridescentvenerer',
    sands: 'elementalMastery', goblet: 'elementalMastery', circlet: 'elementalMastery', archetype: 'emSupport',
  },
  escoffier: {
    weapon: 'symphonistofscents', set: 'goldentroupe',
    sands: 'attackPercent', goblet: 'cryoBonus', circlet: 'critAuto', archetype: 'atkCritEr',
  },
  skirk: {
    weapon: 'azurelight', set: 'finaleofthedeepgalleries',
    sands: 'attackPercent', goblet: 'cryoBonus', circlet: 'critAuto', archetype: 'atkCritOnly',
  },
  dahlia: {
    weapon: 'keyofkhajnisut', set: 'noblesseoblige',
    sands: 'energyRecharge', goblet: 'hpPercent', circlet: 'hpPercent', archetype: 'hpSupport',
  },

  // Nod-Krai / Snezhnaya 6.x
  ineffa: {
    weapon: 'fracturedhalo', set: 'aubadeofmorningstarandmoon',
    sands: 'attackPercent', goblet: 'attackPercent', circlet: 'critAuto', archetype: 'atkCritEmEr',
  },
  lauma: {
    weapon: 'nightweaverslookingglass', set: 'silkenmoonsserenade',
    sands: 'elementalMastery', goblet: 'elementalMastery', circlet: 'elementalMastery', archetype: 'emSupport',
  },
  aino: {
    weapon: 'flameforgedinsight', set: 'silkenmoonsserenade',
    sands: 'energyRecharge', goblet: 'elementalMastery', circlet: 'critAuto', archetype: 'emCritEr',
  },
  flins: {
    weapon: 'bloodsoakedruins', set: 'nightoftheskysunveiling',
    sands: 'attackPercent', goblet: 'attackPercent', circlet: 'critAuto', archetype: 'atkCritEmEr',
  },
  nefer: {
    weapon: 'reliquaryoftruth', set: 'nightoftheskysunveiling',
    sands: 'elementalMastery', goblet: 'elementalMastery', circlet: 'critAuto', archetype: 'emCrit',
  },
  durin: {
    weapon: 'athameartis', set: 'adaycarvedfromrisingwinds',
    sands: 'attackPercent', goblet: 'pyroBonus', circlet: 'critAuto', archetype: 'atkCritEmEr',
  },
  jahoda: {
    weapon: 'elegyfortheend', set: 'viridescentvenerer',
    sands: 'energyRecharge', goblet: 'attackPercent', circlet: 'healingBonus', archetype: 'atkSupport',
  },
  columbina: {
    weapon: 'nocturnescurtaincall', set: 'aubadeofmorningstarandmoon',
    sands: 'hpPercent', goblet: 'hpPercent', circlet: 'critAuto', archetype: 'hpCritEr',
  },
  zibai: {
    weapon: 'lightbearingmoonshard', set: 'nightoftheskysunveiling',
    sands: 'defensePercent', goblet: 'defensePercent', circlet: 'critAuto', archetype: 'defCritEm',
  },
  illuga: {
    weapon: 'dragonsbane', set: 'silkenmoonsserenade',
    sands: 'elementalMastery', goblet: 'elementalMastery', circlet: 'elementalMastery', archetype: 'emDefSupport',
  },
  varka: {
    weapon: 'gestofthemightywolf', set: 'adaycarvedfromrisingwinds',
    sands: 'attackPercent', goblet: 'attackPercent', circlet: 'critAuto', archetype: 'atkCritEr',
  },
  linnea: {
    weapon: 'goldenfrostboundoath', set: 'aubadeofmorningstarandmoon',
    sands: 'defensePercent', goblet: 'defensePercent', circlet: 'critAuto', archetype: 'defCritEm',
  },
  nicole: {
    weapon: 'angelosheptades', set: 'celestialgift',
    sands: 'attackPercent', goblet: 'attackPercent', circlet: 'attackPercent', archetype: 'atkSupport',
  },
  prune: {
    weapon: 'favoniuscodex', set: 'viridescentvenerer',
    sands: 'energyRecharge', goblet: 'attackPercent', circlet: 'critRate', archetype: 'erFavAtkSupport',
  },
  lohen: {
    weapon: 'disasterandremorse', set: 'adaycarvedfromrisingwinds',
    sands: 'attackPercent', goblet: 'cryoBonus', circlet: 'critAuto', archetype: 'atkCritEr',
  },
  sandrone: {
    weapon: 'ateaspoonoftranscendence', set: 'disenchantmentindeepshadow',
    sands: 'attackPercent', goblet: 'attackPercent', circlet: 'critAuto', archetype: 'atkCritEmEr',
  },
  odette: {
    weapon: 'whitelakefrostfeather', set: 'heartofthefurnace',
    sands: 'attackPercent', goblet: 'attackPercent', circlet: 'critAuto', archetype: 'atkCritEmEr',
  },
  alyosha: {
    weapon: 'favoniuslance', set: 'noblesseoblige',
    sands: 'energyRecharge', goblet: 'attackPercent', circlet: 'critRate', archetype: 'erFavAtkSupport',
  },
  vodyanitsa: {
    weapon: 'hymnofthemaelstrom', set: 'tenacityofthemillelith',
    sands: 'hpPercent', goblet: 'hpPercent', circlet: 'hpPercent', archetype: 'hpOnly',
  },
  vesna: {
    weapon: 'beyondthechrysalis', set: 'scarletproof',
    sands: 'attackPercent', goblet: 'attackPercent', circlet: 'critAuto', archetype: 'atkCritEmEr',
  },
  mitya: {
    weapon: 'starsealededict', set: 'disenchantmentindeepshadow',
    sands: 'elementalMastery', goblet: 'elementalMastery', circlet: 'critAuto', archetype: 'emCritEr',
  },
  valeriy: {
    weapon: 'athameartis', set: 'noblesseoblige',
    sands: 'energyRecharge', goblet: 'attackPercent', circlet: 'attackPercent', archetype: 'atkSupport',
  },
  'aether-cryo': {
    weapon: 'whitelakefrostfeather', set: 'disenchantmentindeepshadow',
    sands: 'attackPercent', goblet: 'attackPercent', circlet: 'critAuto', archetype: 'atkCritEmEr',
  },
  'lumine-cryo': {
    weapon: 'whitelakefrostfeather', set: 'disenchantmentindeepshadow',
    sands: 'attackPercent', goblet: 'attackPercent', circlet: 'critAuto', archetype: 'atkCritEmEr',
  },

  // Snezhnaya 7.3
  danica: {
    weapon: 'torrentsofspring', set: 'tenacityofthemillelith',
    sands: 'attackPercent', goblet: 'attackPercent', circlet: 'critAuto', archetype: 'atkCritEmEr',
  },
  anastasya: {
    weapon: 'silverdawn', set: 'epochaladvent',
    sands: 'attackPercent', goblet: 'attackPercent', circlet: 'critAuto', archetype: 'atkCritEmEr',
  },
};

const ELEMENT_GOBLET = {
  anemo: 'anemoBonus',
  geo: 'geoBonus',
  electro: 'electroBonus',
  dendro: 'dendroBonus',
  hydro: 'hydroBonus',
  pyro: 'pyroBonus',
  cryo: 'cryoBonus',
  physical: 'physicalBonus',
};

const TRAVELER_ELEMENT_SETS = {
  anemo: 'viridescentvenerer',
  geo: 'noblesseoblige',
  electro: 'emblemofseveredfate',
  dendro: 'deepwoodmemories',
  hydro: 'goldentroupe',
  pyro: 'scrolloftheheroofcindercity',
  cryo: 'blizzardstrayer',
  physical: 'gladiatorsfinale',
};

export function resolveCharacterPreset(character) {
  const { id, identity } = character;
  if (Object.hasOwn(CHARACTER_BUILD_PRESETS, id)) {
    return CHARACTER_BUILD_PRESETS[id];
  }
  const element = identity.element;
  if (id === 'aether' || id === 'lumine' || id.startsWith('aether-') || id.startsWith('lumine-')) {
    return {
      weapon: 'exaiphanesblade',
      set: TRAVELER_ELEMENT_SETS[element] ?? 'gladiatorsfinale',
      sands: element === 'dendro' ? 'energyRecharge' : 'attackPercent',
      goblet: ELEMENT_GOBLET[element] ?? 'physicalBonus',
      circlet: 'critAuto',
      archetype: element === 'dendro' ? 'atkCritEmEr' : 'atkCritEr',
    };
  }
  if (id === 'manekin' || id === 'manekina' || id.startsWith('manekin-') || id.startsWith('manekina-')) {
    return {
      weapon: 'mistsplitterreforged',
      set: element === 'physical' ? 'gladiatorsfinale' : 'emblemofseveredfate',
      sands: 'attackPercent',
      goblet: element === 'physical' ? 'attackPercent' : ELEMENT_GOBLET[element] ?? 'physicalBonus',
      circlet: 'critAuto',
      archetype: element === 'physical' ? 'atkCritOnly' : 'atkCritEr',
    };
  }
  throw new Error(`Missing benchmark preset for character: ${id}`);
}

// Newest complete lineups first, by the release version of their latest member.
export const BENCHMARK_TEAMS = [
  { id: 'anastasya-stellar-superconduct', name: '女皇星超导', members: ['anastasya', 'danica', 'odette', 'mitya'] },
  { id: 'sandrone-anastasya-superconduct', name: '桑多涅女皇星超导', members: ['sandrone', 'anastasya', 'danica', 'odette'] },
  { id: 'vesna-anastasya-swirl', name: '薇斯纳女皇星扩散', members: ['vesna', 'anastasya', 'odette', 'vodyanitsa'] },
  { id: 'mitya-stellar-superconduct', name: '米提亚星超导', members: ['mitya', 'odette', 'yaemiko', 'valeriy'] },
  { id: 'sandrone-stellar-superconduct', name: '桑多涅星超导', members: ['sandrone', 'mitya', 'odette', 'alyosha'] },
  { id: 'wriothesley-stellar-superconduct', name: '莱欧斯利星超导', members: ['wriothesley', 'odette', 'mitya', 'nicole'] },
  { id: 'cyno-stellar-superconduct', name: '赛诺星超导', members: ['cyno', 'odette', 'mitya', 'yaemiko'] },
  { id: 'skirk-escoffier-freeze', name: '丝柯克冰水', members: ['skirk', 'escoffier', 'furina', 'vodyanitsa'] },
  { id: 'vesna-stellar-swirl', name: '薇斯纳星扩散', members: ['vesna', 'odette', 'vodyanitsa', 'nicole'] },
  { id: 'mizuki-stellar-swirl', name: '瑞希星扩散', members: ['yumemizukimizuki', 'odette', 'vodyanitsa', 'aether-cryo'] },
  { id: 'yaemiko-stellar-superconduct', name: '桑多涅八重星超导', members: ['sandrone', 'odette', 'yaemiko', 'alyosha'] },
  { id: 'beidou-stellar-superconduct', name: '冰主北斗星超导', members: ['aether-cryo', 'beidou', 'odette', 'alyosha'] },
  { id: 'mavuika-melt', name: '玛茜希尼', members: ['mavuika', 'citlali', 'xilonen', 'nicole'] },
  { id: 'varka-durin-anemo', name: '法尔伽魔导风火', members: ['varka', 'venti', 'durin', 'nicole'] },
  { id: 'zibai-lunar-crystallize', name: '兹白月结晶', members: ['zibai', 'linnea', 'columbina', 'illuga'] },
  { id: 'flins-lunar-charged', name: '菲林斯月感电', members: ['flins', 'columbina', 'ineffa', 'sucrose'] },
  { id: 'nefer-lunar-bloom', name: '奈芙尔月绽放', members: ['nefer', 'lauma', 'columbina', 'nilou'] },
  { id: 'varesa-overload', name: '瓦雷莎超载', members: ['varesa', 'iansan', 'chevreuse', 'mavuika'] },
  { id: 'mualani-vape', name: '玛拉妮蒸发', members: ['mualani', 'mavuika', 'xilonen', 'kaedeharakazuha'] },
  { id: 'kinich-burning', name: '基尼奇燃烧', members: ['kinich', 'emilie', 'bennett', 'mavuika'] },
  { id: 'chasca-rainbow', name: '恰斯卡混色', members: ['chasca', 'furina', 'citlali', 'bennett'] },
  { id: 'neuvillette-hyper', name: '那芙万希', members: ['neuvillette', 'furina', 'kaedeharakazuha', 'xilonen'] },
  { id: 'navia-furina-xilonen', name: '娜芙希班', members: ['navia', 'furina', 'xilonen', 'bennett'] },
  { id: 'clorinde-aggravate', name: '克皇万草', members: ['clorinde', 'fischl', 'kaedeharakazuha', 'nahida'] },
  { id: 'arlecchino-vape', name: '仆夜万班', members: ['arlecchino', 'yelan', 'kaedeharakazuha', 'bennett'] },
  { id: 'arlecchino-overload', name: '仆菲夏班', members: ['arlecchino', 'fischl', 'chevreuse', 'bennett'] },
  { id: 'itto-mono-geo', name: '一斗纯岩', members: ['aratakiitto', 'gorou', 'chiori', 'zhongli'] },
  { id: 'hutao-furina-xianyun', name: '胡芙闲夜', members: ['hutao', 'furina', 'xianyun', 'yelan'] },
  { id: 'xiao-ffxx', name: '魈珐闲芙', members: ['xiao', 'faruzan', 'xianyun', 'furina'] },
  { id: 'alhaitham-quickbloom', name: '海纳行久', members: ['alhaitham', 'nahida', 'xingqiu', 'kukishinobu'] },
  { id: 'wanderer-hyper', name: '散珐班钟', members: ['wanderer', 'faruzan', 'bennett', 'zhongli'] },
  { id: 'nahida-hyperbloom', name: '草行久夜', members: ['nahida', 'xingqiu', 'kukishinobu', 'yelan'] },
  { id: 'nilou-bloom', name: '妮绽放', members: ['nilou', 'nahida', 'sangonomiyakokomi', 'collei'] },
  { id: 'hutao-double-hydro', name: '胡行钟夜', members: ['hutao', 'xingqiu', 'yelan', 'zhongli'] },
  { id: 'ayaka-shenhe-freeze', name: '神鹤万心', members: ['kamisatoayaka', 'shenhe', 'kaedeharakazuha', 'sangonomiyakokomi'] },
  { id: 'raiden-national', name: '雷神国家队', members: ['raidenshogun', 'xingqiu', 'xiangling', 'bennett'] },
  { id: 'childe-international', name: '万达国际', members: ['tartaglia', 'xiangling', 'kaedeharakazuha', 'bennett'] },
  { id: 'ganyu-melt', name: '融甘', members: ['ganyu', 'xiangling', 'bennett', 'zhongli'] },
];
