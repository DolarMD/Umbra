// Registro modular de ramas enemigas, fichas de costo/amenaza y recetas de encuentro.
// Permite añadir nuevos enemigos o ramas completas (p. ej. tiradores, drenadores de luz)
// editando solo estas tablas estáticas, sin reescribir la lógica del Director (cero GC).

export const BRANCH_SWARM = 0;   // Enjambre barato: cae rápido, da ritmo y dopamina
export const BRANCH_FLANK = 1;   // Caza / Flanco: rápidos, rodean o lanzan estampidas
export const BRANCH_ZONING = 2;  // Cerco / Control: cierran salidas y forman murallas
export const BRANCH_BRUISER = 3; // Baluarte / Tanque: absorben daño y empujan el frente
export const BRANCH_ELITE = 4;   // Élite / Hito: peligro prioritario y gran recompensa
export const BRANCH_COUNT = 5;

export interface EnemyArchetypeDef {
  readonly id: number;
  readonly branch: number;
  readonly cost: number;       // Costo en créditos de amenaza
  readonly minThreat: number;  // Amenaza mínima (0..1) para desbloquearse
  readonly hpMaxScale: number; // Tope de escala de vida propio de su rama (amenaza >= 1)
  readonly baseWeight: number; // Peso relativo dentro de su rama
}

export interface EncounterRecipeDef {
  readonly primaryBranch: number;
  readonly secondaryBranch: number;
  readonly eventKind: number;   // 1 = anillo, 2 = muralla, 3 = estampida
  readonly minThreat: number;
  readonly baseCount: number;
  readonly threatBonus: number; // Enemigos extra a threat = 1.0
}

// IDs alineados con ENEMY_SCRIB_* en entities.ts.
// Para sumar una rama o enemigo nuevo en el futuro: agrega su ficha aquí y sube el tamaño del pool.
export const ENEMY_ARCHETYPES: readonly EnemyArchetypeDef[] = [
  { id: 0, branch: BRANCH_SWARM,   cost: 1.0,  minThreat: 0.00, hpMaxScale: 1.85, baseWeight: 100 }, // Maraña
  { id: 1, branch: BRANCH_FLANK,   cost: 2.2,  minThreat: 0.10, hpMaxScale: 2.85, baseWeight: 56 },  // Erizo
  { id: 2, branch: BRANCH_BRUISER, cost: 6.5,  minThreat: 0.34, hpMaxScale: 4.40, baseWeight: 100 }, // Espiral
  { id: 3, branch: BRANCH_FLANK,   cost: 2.0,  minThreat: 0.06, hpMaxScale: 2.65, baseWeight: 64 },  // Gusano
  { id: 4, branch: BRANCH_ZONING,  cost: 4.0,  minThreat: 0.26, hpMaxScale: 3.15, baseWeight: 55 },  // Tachón
  { id: 5, branch: BRANCH_ZONING,  cost: 3.0,  minThreat: 0.20, hpMaxScale: 2.95, baseWeight: 62 },  // Grieta / Red
  { id: 6, branch: BRANCH_ELITE,   cost: 16.0, minThreat: 0.50, hpMaxScale: 4.85, baseWeight: 100 }, // Núcleo Rojo
];

export const ENEMY_ARCHETYPE_COUNT = ENEMY_ARCHETYPES.length;

// Recetas declarativas por RAMA (nunca por ID fijo de enemigo):
// Cualquier enemigo futuro hereda automáticamente su rol en estos encuentros.
export const ENCOUNTER_RECIPES: readonly EncounterRecipeDef[] = [
  { primaryBranch: BRANCH_SWARM,  secondaryBranch: BRANCH_FLANK,   eventKind: 1, minThreat: 0.10, baseCount: 14, threatBonus: 20 }, // Pinza / Anillo inicial
  { primaryBranch: BRANCH_FLANK,  secondaryBranch: BRANCH_SWARM,   eventKind: 3, minThreat: 0.20, baseCount: 12, threatBonus: 18 }, // Estampida rápida
  { primaryBranch: BRANCH_SWARM,  secondaryBranch: BRANCH_ZONING,  eventKind: 1, minThreat: 0.28, baseCount: 18, threatBonus: 22 }, // Marea cerrada
  { primaryBranch: BRANCH_ZONING, secondaryBranch: BRANCH_BRUISER, eventKind: 2, minThreat: 0.38, baseCount: 14, threatBonus: 20 }, // La Jaula / Muralla
  { primaryBranch: BRANCH_ELITE,  secondaryBranch: BRANCH_SWARM,   eventKind: 1, minThreat: 0.54, baseCount: 12, threatBonus: 16 }, // Escolta de Élite
];

// Tablas planas precomputadas para acceso O(1) sin GC en el tick
export const ENEMY_BRANCH_BY_ID = new Uint8Array(ENEMY_ARCHETYPE_COUNT);
export const ENEMY_COST_BY_ID = new Float32Array(ENEMY_ARCHETYPE_COUNT);
export const ENEMY_MIN_THREAT_BY_ID = new Float32Array(ENEMY_ARCHETYPE_COUNT);
export const ENEMY_HP_MAX_SCALE_BY_ID = new Float32Array(ENEMY_ARCHETYPE_COUNT);
export const ENEMY_BASE_WEIGHT_BY_ID = new Uint8Array(ENEMY_ARCHETYPE_COUNT);

for (let i = 0; i < ENEMY_ARCHETYPE_COUNT; i++) {
  const def = ENEMY_ARCHETYPES[i];
  ENEMY_BRANCH_BY_ID[def.id] = def.branch;
  ENEMY_COST_BY_ID[def.id] = def.cost;
  ENEMY_MIN_THREAT_BY_ID[def.id] = def.minThreat;
  ENEMY_HP_MAX_SCALE_BY_ID[def.id] = def.hpMaxScale;
  ENEMY_BASE_WEIGHT_BY_ID[def.id] = def.baseWeight;
}

// Máscara de bits de enemigos desbloqueados según el nivel actual de amenaza
export function buildThreatAllowedMask(threat: number): number {
  let mask = 0;
  for (let i = 0; i < ENEMY_ARCHETYPE_COUNT; i++) {
    const def = ENEMY_ARCHETYPES[i];
    if (threat >= def.minThreat) {
      mask |= 1 << def.id;
    }
  }
  return mask !== 0 ? mask : 1;
}

// Máscara de bits de una o dos ramas desbloqueadas (para recetas de encuentro)
export function buildBranchMask(branchA: number, branchB: number, threat: number): number {
  let mask = 0;
  for (let i = 0; i < ENEMY_ARCHETYPE_COUNT; i++) {
    const def = ENEMY_ARCHETYPES[i];
    if (threat < def.minThreat) continue;
    if (def.branch === branchA || def.branch === branchB) {
      mask |= 1 << def.id;
    }
  }
  return mask !== 0 ? mask : buildThreatAllowedMask(threat);
}

// Escala de vida por arquetipo: el enjambre siempre cae rápido; tanques y élites crecen fuerte
export function computeEnemyTypeHpScale(type: number, threat: number): number {
  const clamped = threat < 0 ? 0 : threat > 1.35 ? 1.35 : threat;
  const maxScale = ENEMY_HP_MAX_SCALE_BY_ID[type] || 2.0;
  const minT = ENEMY_MIN_THREAT_BY_ID[type] || 0;
  const norm = clamped <= minT ? 0 : Math.min(1.25, (clamped - minT) / Math.max(0.25, 1.0 - minT));
  return 1.0 + (maxScale - 1.0) * norm;
}
