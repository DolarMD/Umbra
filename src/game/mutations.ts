// Definición de las 14 mutaciones activas de Zona 1 (todas con tope nivel 5).

export type MutationId =
  | 'abyssal_tongues'
  | 'spindle_legs'
  | 'barbed_tendrils'
  | 'frenzy_spasm'
  | 'chain_bolt'
  | 'neural_strike'
  | 'shadow_pulse'
  | 'saw_orbit'
  | 'rib_eruption'
  | 'abyss_maw'
  | 'ink_vortex'
  | 'sentinel_eye'
  | 'twin_echo'
  | 'seeker_larvae';

export type MutationCategory = 'active' | 'passive';

export const MAX_ACTIVE_SLOTS = 6;
export const MAX_PASSIVE_SLOTS = 6;

export interface MutationDef {
  id: MutationId;
  name: string;
  desc: string;
  maxLevel: number;
  category: MutationCategory;
}

export type MutationLevels = Record<MutationId, number>;

export const MUTATION_DEFS: readonly MutationDef[] = [
  {
    id: 'abyssal_tongues',
    name: 'Lenguas abisales',
    desc: 'Hasta 14 lenguas, más alcance, daño y menor enfriamiento.',
    maxLevel: 5,
    category: 'active',
  },
  {
    id: 'spindle_legs',
    name: 'Patas de aguja',
    desc: 'Más velocidad y patas largas que perforan al caminar.',
    maxLevel: 5,
    category: 'passive',
  },
  {
    id: 'barbed_tendrils',
    name: 'Zarcillos látigo',
    desc: 'Hasta 7 látigos con púas que barren tu espalda.',
    maxLevel: 5,
    category: 'passive',
  },
  {
    id: 'frenzy_spasm',
    name: 'Espasmo sombrío',
    desc: 'Al recibir golpe estallas en hasta 30 gotas radiales.',
    maxLevel: 5,
    category: 'passive',
  },
  {
    id: 'chain_bolt',
    name: 'Rayo negro',
    desc: 'Al impactar salta en cadena hasta a 10 enemigos.',
    maxLevel: 5,
    category: 'active',
  },
  {
    id: 'neural_strike',
    name: 'Descarga neural',
    desc: 'Caen hasta 7 arcos del vacío sobre grupos densos.',
    maxLevel: 5,
    category: 'active',
  },
  {
    id: 'shadow_pulse',
    name: 'Pulso de sombra',
    desc: 'Libera un anillo rítmico que empuja y barre hordas.',
    maxLevel: 5,
    category: 'active',
  },
  {
    id: 'saw_orbit',
    name: 'Órbita cortante',
    desc: 'Hasta 9 masas viscosas negras que arrastran hordas.',
    maxLevel: 5,
    category: 'active',
  },
  {
    id: 'rib_eruption',
    name: 'Erupción de costillas',
    desc: 'Hasta 6 filas de púas óseas atraviesan las olas.',
    maxLevel: 5,
    category: 'active',
  },
  {
    id: 'abyss_maw',
    name: 'Fauces abisales',
    desc: 'Fauces de sombra desgarrada se cierran al frente.',
    maxLevel: 5,
    category: 'active',
  },
  {
    id: 'ink_vortex',
    name: 'Agujero de tinta',
    desc: 'Abre vórtices que arrastran hordas y las aplastan.',
    maxLevel: 5,
    category: 'active',
  },
  {
    id: 'sentinel_eye',
    name: 'Ojo centinela',
    desc: 'Hasta 5 ojos flotantes fijan y perforan amenazas.',
    maxLevel: 5,
    category: 'active',
  },
  {
    id: 'twin_echo',
    name: 'Eco gemelo',
    desc: 'Hasta 3 sombras te siguen repitiendo tus disparos.',
    maxLevel: 5,
    category: 'active',
  },
  {
    id: 'seeker_larvae',
    name: 'Parásitos buscadores',
    desc: 'Tus bajas sueltan larvas negras que estallan en cadena.',
    maxLevel: 5,
    category: 'active',
  },
];

export const MUTATION_BY_ID: Record<MutationId, MutationDef> = {
  abyssal_tongues: MUTATION_DEFS[0],
  spindle_legs: MUTATION_DEFS[1],
  barbed_tendrils: MUTATION_DEFS[2],
  frenzy_spasm: MUTATION_DEFS[3],
  chain_bolt: MUTATION_DEFS[4],
  neural_strike: MUTATION_DEFS[5],
  shadow_pulse: MUTATION_DEFS[6],
  saw_orbit: MUTATION_DEFS[7],
  rib_eruption: MUTATION_DEFS[8],
  abyss_maw: MUTATION_DEFS[9],
  ink_vortex: MUTATION_DEFS[10],
  sentinel_eye: MUTATION_DEFS[11],
  twin_echo: MUTATION_DEFS[12],
  seeker_larvae: MUTATION_DEFS[13],
};

export function createEmptyMutationLevels(): MutationLevels {
  return {
    abyssal_tongues: 0,
    spindle_legs: 0,
    barbed_tendrils: 0,
    frenzy_spasm: 0,
    chain_bolt: 0,
    neural_strike: 0,
    shadow_pulse: 0,
    saw_orbit: 0,
    rib_eruption: 0,
    abyss_maw: 0,
    ink_vortex: 0,
    sentinel_eye: 0,
    twin_echo: 0,
    seeker_larvae: 0,
  };
}

export function pickMutationChoices(levels: MutationLevels, count = 3): MutationId[] {
  let activeUsed = 0;
  let passiveUsed = 0;
  for (let i = 0; i < MUTATION_DEFS.length; i++) {
    const def = MUTATION_DEFS[i];
    if (levels[def.id] > 0) {
      if (def.category === 'active') activeUsed++;
      else passiveUsed++;
    }
  }

  const eligible = MUTATION_DEFS.filter((def) => {
    const lv = levels[def.id];
    if (lv >= def.maxLevel) return false;
    if (lv > 0) return true;
    return def.category === 'active'
      ? activeUsed < MAX_ACTIVE_SLOTS
      : passiveUsed < MAX_PASSIVE_SLOTS;
  }).map((d) => d.id);

  // Respaldo si las casillas ocupadas ya están todas al máximo
  const pool =
    eligible.length > 0
      ? eligible
      : MUTATION_DEFS.filter((def) => levels[def.id] > 0).map((d) => d.id);
  const finalPool = pool.length > 0 ? pool : MUTATION_DEFS.map((d) => d.id);

  // Mezcla Fisher-Yates simple
  for (let i = finalPool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = finalPool[i];
    finalPool[i] = finalPool[j];
    finalPool[j] = tmp;
  }

  return finalPool.slice(0, Math.min(count, finalPool.length));
}
