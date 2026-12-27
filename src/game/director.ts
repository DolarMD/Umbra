// Director modular de hordas basado en Créditos de Amenaza + Ramas + Recetas de Encuentro (cero GC):
// - No usa horarios rígidos ni IDs fijos de enemigos: lee todo desde enemyRegistry.ts.
// - Combina una curva psicológica de diente de sierra (ACECHO -> PRESIÓN -> MAREA -> COSECHA)
//   con economía de créditos reactiva al poder real del jugador (mutationRank, bajas/s y luz).
// - Cuando la pantalla se acerca al tope sano móvil, convierte créditos en enemigos caros
//   (Baluartes y Élites) en vez de saturar el pool con relleno barato.
// - Cada rama escala su vida por separado: el Enjambre siempre cae rápido y se disfruta barrer;
//   los Tanques y Élites son los que exigen respeto y maniobra.

import { BOSS_DEFEATED, ScarWormBoss } from './boss';
import { LIGHT_RING_MIN, VOID_EYE_INITIAL_COUNT } from './constants';
import { Creature } from './creature';
import {
  BRANCH_BRUISER,
  BRANCH_COUNT,
  BRANCH_ELITE,
  BRANCH_FLANK,
  BRANCH_SWARM,
  BRANCH_ZONING,
  buildBranchMask,
  buildThreatAllowedMask,
  computeEnemyTypeHpScale,
  ENCOUNTER_RECIPES,
  ENEMY_ARCHETYPE_COUNT,
  ENEMY_ARCHETYPES,
} from './enemyRegistry';

export const DIR_CALM = 0;     // Acecho inicial
export const DIR_BUILD_1 = 1;  // Presión media
export const DIR_TIDE_1 = 2;   // Marea media
export const DIR_BREATHER = 3; // Cosecha / alivio breve
export const DIR_BUILD_2 = 4;  // Presión alta
export const DIR_TIDE_2 = 5;   // Marea alta
export const DIR_OMEN = 6;
export const DIR_BOSS = 7;

export const SPAWN_SCATTER = 0;
export const SPAWN_CLUSTER = 1;
export const SPAWN_PINCER = 2;

export const EVT_NONE = 0;
export const EVT_RING = 1;     // Círculo cerrado alrededor del aro de luz
export const EVT_WALL = 2;     // Muralla recta avanzando desde un lado
export const EVT_STAMPEDE = 3; // Estampida rápida cruzando la luz

const STATE_STALK = 0;    // Entrada orgánica, viva pero justa
const STATE_PRESSURE = 1; // Presión creciente con temas de 2 ramas
const STATE_SURGE = 2;    // Clímax de marea + receta de encuentro
const STATE_HARVEST = 3;  // Cosecha corta para recuperar luz y cobrar XP

// Temas de presión rotativos (pares de ramas complementarias)
const THEME_PRIMARY = new Uint8Array([BRANCH_SWARM, BRANCH_SWARM, BRANCH_FLANK, BRANCH_SWARM, BRANCH_ZONING]);
const THEME_SECONDARY = new Uint8Array([BRANCH_FLANK, BRANCH_ZONING, BRANCH_ZONING, BRANCH_BRUISER, BRANCH_BRUISER]);
const THEME_COUNT = THEME_PRIMARY.length;

export class PacingDirector {
  elapsed = 0;
  phase = DIR_CALM;
  cycle = 0;
  tier = 0;
  threat = 0;

  // Parámetros activos leídos cada frame por EnemyPool / VoidEyePool (cero GC)
  allowedMask = 1;
  readonly spawnWeights = new Uint8Array(ENEMY_ARCHETYPE_COUNT);
  readonly hpScalesByType = new Float32Array(ENEMY_ARCHETYPE_COUNT);
  private readonly branchBias = new Float32Array(BRANCH_COUNT);
  minEnemies = 10;
  maxEnemies = 26;
  spawnInterval = 1.05;
  burstSize = 1;
  spawnPattern = SPAWN_SCATTER;
  tideSpeedMul = 0.96;
  hpScale = 1.0;
  ambientEyeTarget = VOID_EYE_INITIAL_COUNT;

  // Receta / evento de patrón pendiente para que Engine lo ejecute en EnemyPool (cero GC)
  pendingEventKind = EVT_NONE;
  pendingEventCount = 0;
  pendingEventMask = 1;

  // Economía y memoria reactiva (cero GC)
  private state = STATE_STALK;
  private stateTimer = 0;
  private creditPool = 0;
  private killMomentum = 0;
  private recentHurtTimer = 0;
  private bossCombatTimer = 0;
  private recipeCooldown = 16;
  private themeIdx = 0;
  private recipeCursor = 0;
  private rngState = 0x51c7b9d3;

  constructor() {
    this.reset();
  }

  private rand(): number {
    let s = this.rngState;
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    this.rngState = s >>> 0;
    return (this.rngState & 0x00ffffff) / 0x01000000;
  }

  reset(): void {
    this.elapsed = 0;
    this.phase = DIR_CALM;
    this.cycle = 0;
    this.tier = 0;
    this.threat = 0;

    this.allowedMask = buildThreatAllowedMask(0);
    this.spawnWeights.fill(0);
    this.spawnWeights[0] = 100;
    this.hpScalesByType.fill(1);
    this.branchBias.fill(1);

    this.minEnemies = 10;
    this.maxEnemies = 26;
    this.spawnInterval = 1.05;
    this.burstSize = 1;
    this.spawnPattern = SPAWN_SCATTER;
    this.tideSpeedMul = 0.96;
    this.hpScale = 1.0;
    this.ambientEyeTarget = VOID_EYE_INITIAL_COUNT;

    this.pendingEventKind = EVT_NONE;
    this.pendingEventCount = 0;
    this.pendingEventMask = this.allowedMask;

    this.state = STATE_STALK;
    this.stateTimer = 0;
    this.creditPool = 6;
    this.killMomentum = 0;
    this.recentHurtTimer = 0;
    this.bossCombatTimer = 0;
    this.recipeCooldown = 16;
    this.themeIdx = 0;
    this.recipeCursor = 0;
  }

  registerKill(weight = 1): void {
    this.killMomentum = Math.min(28, this.killMomentum + weight);
  }

  registerPlayerHit(): void {
    this.recentHurtTimer = 2.6;
    this.killMomentum = Math.max(0, this.killMomentum - 1.8);
  }

  consumePendingEvent(): void {
    this.pendingEventKind = EVT_NONE;
    this.pendingEventCount = 0;
  }

  private queueEncounterRecipe(creature: Creature, threat: number): void {
    const countRecipes = ENCOUNTER_RECIPES.length;
    let chosenIdx = -1;

    // Elegir la siguiente receta compatible con la amenaza actual (sin repetir siempre la misma)
    for (let attempt = 0; attempt < countRecipes; attempt++) {
      const idx = (this.recipeCursor + attempt) % countRecipes;
      if (threat >= ENCOUNTER_RECIPES[idx].minThreat) {
        chosenIdx = idx;
        this.recipeCursor = (idx + 1) % countRecipes;
        break;
      }
    }
    if (chosenIdx === -1) return;

    const recipe = ENCOUNTER_RECIPES[chosenIdx];
    const desiredCount = Math.min(
      46,
      Math.round(recipe.baseCount + recipe.threatBonus * Math.min(1.2, threat))
    );
    const mask = buildBranchMask(recipe.primaryBranch, recipe.secondaryBranch, threat);

    // Gastar parte de los créditos acumulados al lanzar la receta
    this.creditPool = Math.max(0, this.creditPool - desiredCount * 1.4);
    this.pendingEventKind = recipe.eventKind;
    this.pendingEventCount = desiredCount;
    this.pendingEventMask = mask;
    this.cycle++;

    creature.shake = Math.max(creature.shake, recipe.eventKind === EVT_RING ? 0.46 : 0.34);
    creature.pulses.spawn(creature.x, creature.y, 11, creature.ringRadius * 0.95);
  }

  private updateWeights(
    threat: number,
    saturation: number,
    inCrisis: boolean,
    bossActive: boolean
  ): void {
    const bias = this.branchBias;
    if (this.state === STATE_STALK) {
      bias[BRANCH_SWARM] = 1.9;
      bias[BRANCH_FLANK] = 0.8;
      bias[BRANCH_ZONING] = 0.35;
      bias[BRANCH_BRUISER] = 0.15;
      bias[BRANCH_ELITE] = 0.0;
    } else if (this.state === STATE_HARVEST) {
      // Cosecha breve: mantiene flujo comestible para recuperar luz y subir de nivel
      bias[BRANCH_SWARM] = 2.1;
      bias[BRANCH_FLANK] = 0.95;
      bias[BRANCH_ZONING] = 0.4;
      bias[BRANCH_BRUISER] = 0.2;
      bias[BRANCH_ELITE] = 0.05;
    } else {
      const pBranch = THEME_PRIMARY[this.themeIdx];
      const sBranch = THEME_SECONDARY[this.themeIdx];
      const isSurge = this.state === STATE_SURGE;
      bias[BRANCH_SWARM] = 0.95;
      bias[BRANCH_FLANK] = 0.72;
      bias[BRANCH_ZONING] = 0.65;
      bias[BRANCH_BRUISER] = isSurge ? 0.75 : 0.48;
      bias[BRANCH_ELITE] = isSurge ? 0.42 : 0.24;
      bias[pBranch] += isSurge ? 1.15 : 0.85;
      bias[sBranch] += isSurge ? 0.9 : 0.65;
    }

    // Válvula de justicia: solo frena élites si hay crisis real (poca luz + golpes recientes)
    if (inCrisis) {
      bias[BRANCH_SWARM] += 0.9;
      bias[BRANCH_BRUISER] *= 0.45;
      bias[BRANCH_ELITE] = 0.0;
    } else if (bossActive) {
      // Durante el Coloso baja un poco el ruido élite para leer mejor sus rayos
      bias[BRANCH_SWARM] += 0.35;
      bias[BRANCH_ELITE] *= 0.5;
    }

    // Conversión por saturación móvil: al llenar la piscina, prioriza enemigos caros en lugar de más cantidad
    if (saturation > 0.72) {
      const shift = Math.min(1, (saturation - 0.72) / 0.28);
      bias[BRANCH_SWARM] *= 1 - shift * 0.55;
      bias[BRANCH_BRUISER] *= 1 + shift * 1.15;
      bias[BRANCH_ELITE] *= 1 + shift * 1.4;
    }

    // Asignar pesos finales respetando amenaza mínima y créditos disponibles
    const budgetFactor = Math.max(0.25, Math.min(1.6, this.creditPool / 24));
    for (let i = 0; i < ENEMY_ARCHETYPE_COUNT; i++) {
      const def = ENEMY_ARCHETYPES[i];
      if (threat < def.minThreat) {
        this.spawnWeights[def.id] = 0;
        continue;
      }
      // Los enemigos caros solo entran fuerte cuando hay créditos suficientes
      const afford = def.cost <= 3 ? 1.0 : Math.min(1.25, (budgetFactor * 10) / def.cost);
      const raw = def.baseWeight * bias[def.branch] * afford;
      this.spawnWeights[def.id] = raw <= 0 ? 0 : Math.min(255, Math.max(1, Math.round(raw)));
    }
  }

  update(dt: number, creature: Creature, boss: ScarWormBoss, activeEnemies = 0): void {
    this.elapsed += dt;
    this.stateTimer += dt;
    this.killMomentum = Math.max(0, this.killMomentum - dt * 0.85);
    if (this.recentHurtTimer > 0) this.recentHurtTimer = Math.max(0, this.recentHurtTimer - dt);
    if (this.recipeCooldown > 0) this.recipeCooldown = Math.max(0, this.recipeCooldown - dt);

    const bossAlive = boss.state !== BOSS_DEFEATED;
    if (bossAlive && (boss.proximity > 0.35 || boss.hurtFlash > 0)) {
      this.bossCombatTimer = 3.5;
    } else if (this.bossCombatTimer > 0) {
      this.bossCombatTimer = Math.max(0, this.bossCombatTimer - dt);
    }

    const t = this.elapsed;
    const rank = creature.mutationRank;
    const bossActive = this.bossCombatTimer > 0;

    // 1. Nivel continuo de amenaza (0..1.25): entrada suave por tiempo + respuesta real a tu poder
    const timeThreat = Math.min(0.82, t / 165);
    const rankThreat = Math.min(0.55, rank * 0.032);
    const dpsThreat = Math.min(0.18, this.killMomentum * 0.008);
    const threat = Math.min(1.25, timeThreat * 0.72 + rankThreat + dpsThreat);
    this.threat = threat;
    this.tier = threat >= 0.50 ? 3 : threat >= 0.24 ? 2 : threat >= 0.08 ? 1 : 0;

    // 2. Señales de salud del jugador
    const maxR = Math.max(LIGHT_RING_MIN + 1, creature.getMaxRingRadius());
    const lightRatio = Math.max(0, Math.min(1, (creature.ringRadius - LIGHT_RING_MIN) / (maxR - LIGHT_RING_MIN)));
    const inCrisis = lightRatio < 0.26 && this.recentHurtTimer > 0.6;
    const comfortable = lightRatio >= 0.45 && this.recentHurtTimer <= 0.4;

    // 3. Economía de créditos (se adapta a tu nivel, ritmo y luz)
    const creditRate =
      (2.2 + threat * 15.5 + rank * 0.85 + this.killMomentum * 0.45) *
      (inCrisis ? 0.68 : comfortable ? 1.15 : 1.0) *
      (bossActive ? 0.82 : 1.0);
    this.creditPool = Math.min(180, this.creditPool + creditRate * dt);

    // 4. Máquina de 4 fases fluida (diente de sierra emocional)
    if (this.state === STATE_STALK) {
      if (this.stateTimer >= 16 || threat >= 0.14) {
        this.state = STATE_PRESSURE;
        this.stateTimer = 0;
        this.themeIdx = (this.themeIdx + 1) % THEME_COUNT;
      }
    } else if (this.state === STATE_PRESSURE) {
      const readyForSurge =
        this.stateTimer >= 11 &&
        !inCrisis &&
        ((comfortable && this.killMomentum >= 2.2) || this.stateTimer >= 22);
      if (readyForSurge) {
        this.state = STATE_SURGE;
        this.stateTimer = 0;
        if (this.recipeCooldown <= 0 && !bossActive && this.pendingEventKind === EVT_NONE) {
          this.queueEncounterRecipe(creature, threat);
          this.recipeCooldown = Math.max(15, 25 - threat * 8);
        }
      }
    } else if (this.state === STATE_SURGE) {
      const surgeDur = bossActive ? 15 : 21;
      if (inCrisis && this.recentHurtTimer > 1.5) {
        this.state = STATE_HARVEST;
        this.stateTimer = 0;
      } else if (this.stateTimer >= surgeDur) {
        this.state = STATE_HARVEST;
        this.stateTimer = 0;
      }
    } else if (this.state === STATE_HARVEST) {
      const harvestDur = inCrisis ? 8.5 : 5.8;
      if (this.stateTimer >= harvestDur && (lightRatio >= 0.30 || this.stateTimer >= 9.5)) {
        this.state = STATE_PRESSURE;
        this.stateTimer = 0;
        this.themeIdx = (this.themeIdx + 1 + ((this.rand() * 2) | 0)) % THEME_COUNT;
      }
    }

    // Receta extra en mitad de una Marea larga si hay créditos y no está el Jefe
    if (
      this.state === STATE_SURGE &&
      this.recipeCooldown <= 0 &&
      !inCrisis &&
      !bossActive &&
      this.creditPool >= 24 &&
      this.pendingEventKind === EVT_NONE
    ) {
      this.queueEncounterRecipe(creature, threat);
      this.recipeCooldown = Math.max(16, 26 - threat * 8);
    }

    // 5. Límites de población escalados: arranque amable, horda densa y feroz cuando vas muy evolucionado
    const powerPush = Math.max(0, Math.min(1, (rank - 14) / 36));
    const baseMin = 12 + threat * 92 + powerPush * 65;
    const baseMax = 26 + threat * 155 + powerPush * 95;

    if (this.state === STATE_STALK) {
      this.minEnemies = Math.round(baseMin * 0.85);
      this.maxEnemies = Math.min(58, Math.round(baseMax * 0.9));
      this.spawnInterval = Math.max(0.70, 1.12 - threat * 1.4);
      this.burstSize = threat >= 0.08 ? 2 : 1;
      this.spawnPattern = SPAWN_CLUSTER;
      this.tideSpeedMul = 0.98;
      this.phase = DIR_CALM;
    } else if (this.state === STATE_HARVEST) {
      this.minEnemies = Math.max(16, Math.round(baseMin * 0.78));
      this.maxEnemies = Math.min(190, Math.max(32, Math.round(baseMax * 0.78)));
      this.spawnInterval = Math.max(0.28, 0.90 - threat * 0.45 - powerPush * 0.14);
      this.burstSize = Math.min(8, Math.max(2, Math.round(1.6 + threat * 3.0 + powerPush * 2.5)));
      this.spawnPattern = SPAWN_SCATTER;
      this.tideSpeedMul = 0.98 + threat * 0.14 + powerPush * 0.10;
      this.phase = DIR_BREATHER;
    } else if (this.state === STATE_SURGE) {
      const surgeMul = bossActive ? 0.95 : 1.32;
      this.minEnemies = Math.min(200, Math.round(baseMin * surgeMul));
      this.maxEnemies = Math.min(285, Math.round((baseMax + 24) * surgeMul));
      this.spawnInterval = Math.max(0.14, 0.56 - threat * 0.34 - powerPush * 0.12);
      this.burstSize = Math.min(14, Math.max(3, Math.round(2.8 + threat * 6.0 + powerPush * 4.2)));
      this.spawnPattern = (this.recipeCursor & 1) === 0 ? SPAWN_PINCER : SPAWN_CLUSTER;
      this.tideSpeedMul = bossActive ? 1.10 : 1.15 + threat * 0.20 + powerPush * 0.12;
      this.phase = this.tier >= 3 ? DIR_TIDE_2 : DIR_TIDE_1;
    } else {
      this.minEnemies = Math.min(165, Math.round(baseMin));
      this.maxEnemies = Math.min(240, Math.round(baseMax));
      this.spawnInterval = Math.max(0.18, 0.82 - threat * 0.44 - powerPush * 0.15);
      this.burstSize = Math.min(11, Math.max(2, Math.round(2.0 + threat * 4.5 + powerPush * 3.2)));
      this.spawnPattern = threat >= 0.25 ? SPAWN_CLUSTER : SPAWN_SCATTER;
      this.tideSpeedMul = 1.04 + threat * 0.16 + powerPush * 0.10;
      this.phase = this.tier >= 2 ? DIR_BUILD_2 : DIR_BUILD_1;
    }

    // 6. Actualizar máscaras, pesos por rama/créditos y escalado de vida por arquetipo
    const saturation = this.maxEnemies > 0 ? Math.min(1, activeEnemies / this.maxEnemies) : 0;
    this.allowedMask = buildThreatAllowedMask(threat);
    this.updateWeights(threat, saturation, inCrisis, bossActive);

    let maxHpSeen = 1.0;
    for (let i = 0; i < ENEMY_ARCHETYPE_COUNT; i++) {
      const s = computeEnemyTypeHpScale(i, threat);
      this.hpScalesByType[i] = s;
      if (s > maxHpSeen) maxHpSeen = s;
    }
    this.hpScale = maxHpSeen;

    this.ambientEyeTarget = Math.min(
      14,
      VOID_EYE_INITIAL_COUNT + this.tier + (this.state === STATE_SURGE ? 3 : 0) + (bossActive ? 1 : 0)
    );
  }
}
