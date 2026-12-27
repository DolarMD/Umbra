// Piscinas de entidades en arreglos planos (cero asignaciones por frame):
// - Presas luminosas que expanden la luz al comerlas
// - Enemigo básico con vida, estado "débil/comestible" y stun al ser atrapado
// - Proyectiles (gotas satélite desprendidas)
// - Ondas 1-bit de impacto/trago
// - Manchas procedurales únicas en piscina circular fija (sin degradados)

import { gameAudio } from './audio';
import {
  DEATH_POOL_SIZE,
  ENEMY_EDIBLE_RATIO,
  ENEMY_MAX_HP,
  SPATIAL_CELL_SIZE,
  SPATIAL_GRID_DIM,
} from './constants';
import { ENEMY_ARCHETYPE_COUNT } from './enemyRegistry';

export interface TempLightRingView {
  readonly activeLightRingCount: number;
  readonly lightRingActive: Uint8Array;
  readonly lightRingX: Float32Array;
  readonly lightRingY: Float32Array;
  readonly lightRingRadius: Float32Array;
}

export const STAIN_SPLATTER = 0; // Salpicadura direccional (impacto de gota)
export const STAIN_DRAG = 1; // Rastro punteado al arrastrar con la lengua
export const STAIN_PUDDLE = 2; // Charco irregular grande (devorar enemigo)
export const STAIN_SMUDGE = 3; // Mancha pequeña (tragar presa)
export const STAIN_BLAST = 4; // Explosión radial de tinta del núcleo inestable

// Arquetipos de enemigos tipo garabato vivo sin rostro (semilla propia y ebullición a ~7 fps):
export const ENEMY_SCRIB_TANGLE = 0; // Maraña nerviosa de trazos enredados
export const ENEMY_SCRIB_SPIKE = 1; // Erizo / estrella histérica de púas frontales
export const ENEMY_SCRIB_SPIRAL = 2; // Espiral rota que gira al avanzar
export const ENEMY_SCRIB_WORM = 3; // Garabato largo segmentado que serpentea
export const ENEMY_SCRIB_SLASH = 4; // Tachón denso de rayas cruzadas en cuña
export const ENEMY_SCRIB_WEB = 5; // Grieta / red de tinta ramificada
export const ENEMY_SCRIB_CORE = 6; // Élite circular irregular con núcleo rojo inestable

function getEnemyBaseHp(type: number): number {
  switch (type) {
    case ENEMY_SCRIB_TANGLE:
      return 1; // Relleno: cae de 1 disparo
    case ENEMY_SCRIB_WORM:
      return 2; // Relleno rápido
    case ENEMY_SCRIB_SPIKE:
      return 2; // Enjambre / estampida
    case ENEMY_SCRIB_WEB:
      return 3; // Bloqueo de espacio
    case ENEMY_SCRIB_SLASH:
      return 4; // Ofensivo medio / muralla
    case ENEMY_SCRIB_SPIRAL:
      return 6; // Tanque medio
    case ENEMY_SCRIB_CORE:
      return 20; // Élite / tanque con explosión
    default:
      return ENEMY_MAX_HP;
  }
}

export function getEnemyXpReward(type: number): number {
  switch (type) {
    case ENEMY_SCRIB_TANGLE:
      return 1;
    case ENEMY_SCRIB_WORM:
    case ENEMY_SCRIB_SPIKE:
      return 2;
    case ENEMY_SCRIB_WEB:
      return 3;
    case ENEMY_SCRIB_SLASH:
      return 4;
    case ENEMY_SCRIB_SPIRAL:
      return 6;
    case ENEMY_SCRIB_CORE:
      return 18;
    default:
      return 1;
  }
}

function getEnemyBaseRadius(type: number): number {
  switch (type) {
    case ENEMY_SCRIB_CORE:
      return 14.8;
    case ENEMY_SCRIB_SPIRAL:
      return 10.8;
    case ENEMY_SCRIB_WORM:
      return 9.0;
    case ENEMY_SCRIB_TANGLE:
    case ENEMY_SCRIB_WEB:
      return 10.2;
    default:
      return 9.8;
  }
}

export class StainPool {
  readonly capacity: number;
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly dirX: Float32Array;
  readonly dirY: Float32Array;
  readonly radius: Float32Array;
  readonly kind: Uint8Array;
  readonly seed: Uint32Array;
  readonly active: Uint8Array;
  private cursor = 0;
  private rngState = 0x7f4a7c15;

  constructor(capacity: number) {
    this.capacity = capacity;
    this.x = new Float32Array(capacity);
    this.y = new Float32Array(capacity);
    this.dirX = new Float32Array(capacity);
    this.dirY = new Float32Array(capacity);
    this.radius = new Float32Array(capacity);
    this.kind = new Uint8Array(capacity);
    this.seed = new Uint32Array(capacity);
    this.active = new Uint8Array(capacity);
  }

  private nextSeed(): number {
    let s = this.rngState;
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    this.rngState = s >>> 0;
    return this.rngState;
  }

  spawn(
    x: number,
    y: number,
    dirX: number,
    dirY: number,
    radius: number,
    kind: number
  ): void {
    const i = this.cursor;
    this.cursor = (i + 1) % this.capacity;
    this.x[i] = x;
    this.y[i] = y;
    this.dirX[i] = dirX;
    this.dirY[i] = dirY;
    this.radius[i] = radius;
    this.kind[i] = kind;
    this.seed[i] = this.nextSeed();
    this.active[i] = 1;
  }

  reset(): void {
    this.active.fill(0);
    this.cursor = 0;
  }
}

export class ProjectilePool {
  readonly capacity: number;
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly vx: Float32Array;
  readonly vy: Float32Array;
  readonly life: Float32Array;
  readonly age: Float32Array;
  readonly tetherDur: Float32Array;
  readonly radius: Float32Array;
  readonly phase: Float32Array;
  readonly pierce: Uint8Array;
  readonly bounces: Uint8Array;
  readonly damageAmt: Uint8Array;
  readonly lastHitIdx: Int16Array;
  readonly bossHit: Uint8Array;
  readonly isWhite: Uint8Array;
  readonly active: Uint8Array;
  private cursor = 0;

  constructor(capacity: number) {
    this.capacity = capacity;
    this.x = new Float32Array(capacity);
    this.y = new Float32Array(capacity);
    this.vx = new Float32Array(capacity);
    this.vy = new Float32Array(capacity);
    this.life = new Float32Array(capacity);
    this.age = new Float32Array(capacity);
    this.tetherDur = new Float32Array(capacity);
    this.radius = new Float32Array(capacity);
    this.phase = new Float32Array(capacity);
    this.pierce = new Uint8Array(capacity);
    this.bounces = new Uint8Array(capacity);
    this.damageAmt = new Uint8Array(capacity);
    this.lastHitIdx = new Int16Array(capacity);
    this.lastHitIdx.fill(-1);
    this.bossHit = new Uint8Array(capacity);
    this.isWhite = new Uint8Array(capacity);
    this.active = new Uint8Array(capacity);
  }

  spawn(
    x: number,
    y: number,
    vx: number,
    vy: number,
    life: number,
    radius: number,
    pierce = 0,
    damage = 1,
    bounces = 0,
    tetherDur = 0,
    isWhite = 0
  ): void {
    const i = this.cursor;
    this.cursor = (i + 1) % this.capacity;
    this.x[i] = x;
    this.y[i] = y;
    this.vx[i] = vx;
    this.vy[i] = vy;
    this.life[i] = life;
    this.age[i] = 0;
    this.tetherDur[i] = tetherDur;
    this.radius[i] = radius;
    this.phase[i] = i * 1.9 + (x + y) * 0.13;
    this.pierce[i] = pierce;
    this.bounces[i] = bounces;
    this.damageAmt[i] = damage;
    this.lastHitIdx[i] = -1;
    this.bossHit[i] = 0;
    this.isWhite[i] = isWhite;
    this.active[i] = 1;
  }

  update(
    dt: number,
    enemies: EnemyPool,
    stains: StainPool,
    onEnemyHit: (enemyIdx: number, dirX: number, dirY: number, killed: boolean) => void,
    cx = 0,
    cy = 0,
    ringRadius = 112
  ): void {
    const wallR = Math.max(24, ringRadius - 2.5);
    const wallRSq = wallR * wallR;
    for (let i = 0; i < this.capacity; i++) {
      if (this.active[i] === 0) continue;

      this.life[i] -= dt;
      if (this.life[i] <= 0) {
        this.active[i] = 0;
        continue;
      }

      this.age[i] += dt;
      this.phase[i] += dt * 16;
      const px = this.x[i] + this.vx[i] * dt;
      const py = this.y[i] + this.vy[i] * dt;
      this.x[i] = px;
      this.y[i] = py;

      // Rebote contra el borde duro del aro de luz si aún quedan rebotes
      if (this.bounces[i] > 0) {
        const dxW = px - cx;
        const dyW = py - cy;
        const dWSq = dxW * dxW + dyW * dyW;
        if (dWSq > wallRSq) {
          const dW = Math.sqrt(dWSq) || 1;
          const nx = dxW / dW;
          const ny = dyW / dW;
          const dot = this.vx[i] * nx + this.vy[i] * ny;
          if (dot > 0) {
            this.vx[i] -= 2 * dot * nx;
            this.vy[i] -= 2 * dot * ny;
            this.x[i] = cx + nx * (wallR - 1);
            this.y[i] = cy + ny * (wallR - 1);
            this.bounces[i]--;
            this.tetherDur[i] = 0;
            this.lastHitIdx[i] = -1;
          }
        }
      }

      // Colisión O(1) usando la cuadrícula espacial de enemigos
      const hitIdx = enemies.findHitEnemy(px, py, this.radius[i] + 1.5, this.lastHitIdx[i]);
      if (hitIdx !== -1) {
        const vx = this.vx[i];
        const vy = this.vy[i];
        const spd = Math.sqrt(vx * vx + vy * vy) || 1;
        const dirX = vx / spd;
        const dirY = vy / spd;
        const killed = enemies.damage(hitIdx, this.damageAmt[i], dirX, dirY);
        stains.spawn(
          enemies.x[hitIdx] + dirX * 2,
          enemies.y[hitIdx] + dirY * 2,
          dirX,
          dirY,
          killed ? 7.5 : 4.8 + (this.radius[i] - 2.15) * 1.2,
          killed ? STAIN_PUDDLE : STAIN_SPLATTER
        );
        onEnemyHit(hitIdx, dirX, dirY, killed);

        if (this.bounces[i] > 0) {
          this.bounces[i]--;
          this.tetherDur[i] = 0;
          this.lastHitIdx[i] = hitIdx;
          const nextIdx = enemies.findRicochetTarget(px, py, 96, hitIdx);
          if (nextIdx !== -1) {
            const tx = enemies.x[nextIdx] - px;
            const ty = enemies.y[nextIdx] - py;
            const td = Math.sqrt(tx * tx + ty * ty) || 1;
            this.vx[i] = (tx / td) * spd;
            this.vy[i] = (ty / td) * spd;
          } else {
            const ex = px - enemies.x[hitIdx];
            const ey = py - enemies.y[hitIdx];
            const ed = Math.sqrt(ex * ex + ey * ey) || 1;
            const nx = ex / ed;
            const ny = ey / ed;
            const dot = vx * nx + vy * ny;
            this.vx[i] = vx - 2 * dot * nx;
            this.vy[i] = vy - 2 * dot * ny;
          }
        } else if (this.pierce[i] > 0) {
          this.pierce[i]--;
          this.lastHitIdx[i] = hitIdx;
        } else {
          this.active[i] = 0;
        }
      }
    }
  }

  reset(): void {
    this.active.fill(0);
    this.age.fill(0);
    this.tetherDur.fill(0);
    this.bounces.fill(0);
    this.isWhite.fill(0);
    this.lastHitIdx.fill(-1);
    this.cursor = 0;
  }
}

export class PreyPool {
  readonly capacity: number;
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly vx: Float32Array;
  readonly vy: Float32Array;
  readonly phase: Float32Array;
  readonly radius: Float32Array;
  readonly squish: Float32Array;
  readonly state: Uint8Array; // 0 = libre, 1 = atrapada por la lengua
  readonly active: Uint8Array;
  activeCount = 0;

  private rngState = 0x51a7c3d1;
  private spawnTimer = 0.6;

  constructor(capacity: number) {
    this.capacity = capacity;
    this.x = new Float32Array(capacity);
    this.y = new Float32Array(capacity);
    this.vx = new Float32Array(capacity);
    this.vy = new Float32Array(capacity);
    this.phase = new Float32Array(capacity);
    this.radius = new Float32Array(capacity);
    this.squish = new Float32Array(capacity);
    this.state = new Uint8Array(capacity);
    this.active = new Uint8Array(capacity);
  }

  private rand(): number {
    let s = this.rngState;
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    this.rngState = s >>> 0;
    return (this.rngState & 0x00ffffff) / 0x01000000;
  }

  seedInitial(originX: number, originY: number): void {
    this.reset();
    this.spawnAt(originX + 44, originY - 22, 3.0);
    this.spawnAt(originX - 48, originY + 26, 2.7);
    for (let i = 0; i < 5; i++) {
      this.spawnAround(originX, originY, 68, 128);
    }
  }

  spawnAt(x: number, y: number, radius: number): number {
    for (let i = 0; i < this.capacity; i++) {
      if (this.active[i] !== 0) continue;
      this.x[i] = x;
      this.y[i] = y;
      this.vx[i] = 0;
      this.vy[i] = 0;
      this.phase[i] = this.rand() * Math.PI * 2;
      this.radius[i] = radius;
      this.squish[i] = 0;
      this.state[i] = 0;
      this.active[i] = 1;
      this.activeCount++;
      return i;
    }
    return -1;
  }

  spawnAround(cx: number, cy: number, minR: number, maxR: number): number {
    const angle = this.rand() * Math.PI * 2;
    const dist = minR + this.rand() * (maxR - minR);
    return this.spawnAt(
      cx + Math.cos(angle) * dist,
      cy + Math.sin(angle) * dist,
      2.6 + this.rand() * 0.9
    );
  }

  remove(index: number): void {
    if (index < 0 || index >= this.capacity || this.active[index] === 0) return;
    this.active[index] = 0;
    this.state[index] = 0;
    this.activeCount--;
  }

  update(dt: number, cx: number, cy: number, ringRadius: number): void {
    this.spawnTimer -= dt;
    if (this.spawnTimer <= 0) {
      this.spawnTimer = 1.1 + this.rand() * 0.8;
      if (this.activeCount < 9) {
        const minR = Math.max(52, ringRadius * 0.6);
        const maxR = Math.max(minR + 40, ringRadius + 46);
        this.spawnAround(cx, cy, minR, maxR);
      }
    }

    const drag = Math.exp(-3.4 * dt);
    for (let i = 0; i < this.capacity; i++) {
      if (this.active[i] === 0) continue;
      this.phase[i] += dt * 4.2;

      if (this.state[i] === 1) {
        this.squish[i] += (1 - this.squish[i]) * Math.min(1, dt * 14);
        continue;
      }

      this.squish[i] *= Math.exp(-8 * dt);

      const dx = this.x[i] - cx;
      const dy = this.y[i] - cy;
      const distSq = dx * dx + dy * dy;

      if (distSq > 205 * 205) {
        this.remove(i);
        continue;
      }

      this.vx[i] += Math.cos(this.phase[i] * 0.7) * 14 * dt;
      this.vy[i] += Math.sin(this.phase[i] * 0.9) * 14 * dt;

      if (distSq < 58 * 58 && distSq > 1) {
        const dist = Math.sqrt(distSq);
        const fleeStr = (1 - dist / 58) * 62;
        this.vx[i] += (dx / dist) * fleeStr * dt;
        this.vy[i] += (dy / dist) * fleeStr * dt;
      }

      this.vx[i] *= drag;
      this.vy[i] *= drag;
      this.x[i] += this.vx[i] * dt;
      this.y[i] += this.vy[i] * dt;
    }
  }

  reset(): void {
    this.active.fill(0);
    this.state.fill(0);
    this.activeCount = 0;
    this.spawnTimer = 0.8;
  }
}

export class EnemyPool {
  readonly capacity: number;
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly vx: Float32Array;
  readonly vy: Float32Array;
  readonly angle: Float32Array;
  readonly radius: Float32Array;
  readonly hp: Float32Array;
  readonly maxHp: Float32Array;
  readonly hurtFlash: Float32Array;
  readonly hitCooldown: Float32Array;
  readonly legHitCooldown: Float32Array;
  readonly tendrilHitCooldown: Float32Array;
  readonly stainSlow: Float32Array;
  readonly stainDmgTimer: Float32Array;
  readonly rimBurnTimer: Float32Array;
  readonly phase: Float32Array;
  readonly seg1X: Float32Array;
  readonly seg1Y: Float32Array;
  readonly seg2X: Float32Array;
  readonly seg2Y: Float32Array;
  readonly hesitateTimer: Float32Array;
  readonly rushTimer: Float32Array;
  readonly rushDirX: Float32Array;
  readonly rushDirY: Float32Array;
  readonly flankSign: Int8Array;
  readonly seed: Uint32Array;
  readonly kind: Uint8Array;
  readonly state: Uint8Array; // 0 = libre, 1 = atrapado/paralizado por la lengua
  readonly active: Uint8Array;
  activeCount = 0;
  recycledCount = 0;

  // Cuadrícula espacial fija (cero GC) para separación y colisiones O(1)
  private readonly cellHead: Int16Array;
  private readonly cellNext: Int16Array;
  private gridOriginX = 0;
  private gridOriginY = 0;
  private readonly allowedScratch = new Uint8Array(ENEMY_ARCHETYPE_COUNT);
  readonly spawnWeights = new Uint8Array(ENEMY_ARCHETYPE_COUNT);
  readonly hpScaleByType = new Float32Array(ENEMY_ARCHETYPE_COUNT);

  // Cola fija de explosiones pendientes de núcleos inestables (cero GC)
  readonly pendingBlastX = new Float32Array(8);
  readonly pendingBlastY = new Float32Array(8);
  pendingBlastCount = 0;

  // Piscina fija de animaciones de muerte (flipbook en atlas GPU + inercia direccional, cero GC)
  readonly deathActive = new Uint8Array(DEATH_POOL_SIZE);
  readonly deathX = new Float32Array(DEATH_POOL_SIZE);
  readonly deathY = new Float32Array(DEATH_POOL_SIZE);
  readonly deathVx = new Float32Array(DEATH_POOL_SIZE);
  readonly deathVy = new Float32Array(DEATH_POOL_SIZE);
  readonly deathAng = new Float32Array(DEATH_POOL_SIZE);
  readonly deathSpin = new Float32Array(DEATH_POOL_SIZE);
  readonly deathAge = new Float32Array(DEATH_POOL_SIZE);
  readonly deathDur = new Float32Array(DEATH_POOL_SIZE);
  readonly deathKind = new Uint8Array(DEATH_POOL_SIZE);
  readonly deathScale = new Float32Array(DEATH_POOL_SIZE);
  private deathCursor = 0;

  hpScale = 1;
  private rngState = 0x2c4b9f17;
  private spawnTimer = 1.4;

  constructor(capacity: number) {
    this.capacity = capacity;
    this.x = new Float32Array(capacity);
    this.y = new Float32Array(capacity);
    this.vx = new Float32Array(capacity);
    this.vy = new Float32Array(capacity);
    this.angle = new Float32Array(capacity);
    this.radius = new Float32Array(capacity);
    this.hp = new Float32Array(capacity);
    this.maxHp = new Float32Array(capacity);
    this.hurtFlash = new Float32Array(capacity);
    this.hitCooldown = new Float32Array(capacity);
    this.legHitCooldown = new Float32Array(capacity);
    this.tendrilHitCooldown = new Float32Array(capacity);
    this.hpScaleByType.fill(1);
    this.stainSlow = new Float32Array(capacity);
    this.stainDmgTimer = new Float32Array(capacity);
    this.rimBurnTimer = new Float32Array(capacity);
    this.phase = new Float32Array(capacity);
    this.seg1X = new Float32Array(capacity);
    this.seg1Y = new Float32Array(capacity);
    this.seg2X = new Float32Array(capacity);
    this.seg2Y = new Float32Array(capacity);
    this.hesitateTimer = new Float32Array(capacity);
    this.rushTimer = new Float32Array(capacity);
    this.rushDirX = new Float32Array(capacity);
    this.rushDirY = new Float32Array(capacity);
    this.flankSign = new Int8Array(capacity);
    this.seed = new Uint32Array(capacity);
    this.kind = new Uint8Array(capacity);
    this.state = new Uint8Array(capacity);
    this.active = new Uint8Array(capacity);
    this.cellHead = new Int16Array(SPATIAL_GRID_DIM * SPATIAL_GRID_DIM);
    this.cellNext = new Int16Array(capacity);
  }

  private rand(): number {
    let s = this.rngState;
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    this.rngState = s >>> 0;
    return (this.rngState & 0x00ffffff) / 0x01000000;
  }

  isEdible(index: number, edibleRatio = ENEMY_EDIBLE_RATIO): boolean {
    if (this.active[index] === 0 || this.state[index] !== 0) return false;
    return this.hp[index] <= this.maxHp[index] * edibleRatio;
  }

  queueCoreBlast(x: number, y: number): void {
    if (this.pendingBlastCount >= 8) return;
    const idx = this.pendingBlastCount++;
    this.pendingBlastX[idx] = x;
    this.pendingBlastY[idx] = y;
  }

  spawnDeath(
    x: number,
    y: number,
    dirX: number,
    dirY: number,
    enemyKind: number,
    vx: number,
    vy: number,
    silent = false
  ): void {
    const idx = this.deathCursor;
    this.deathCursor = (this.deathCursor + 1) % DEATH_POOL_SIZE;

    const isCore = enemyKind === ENEMY_SCRIB_CORE;
    const isShard =
      enemyKind === ENEMY_SCRIB_SPIKE ||
      enemyKind === ENEMY_SCRIB_SLASH ||
      enemyKind === ENEMY_SCRIB_WORM;

    const dirLen = Math.sqrt(dirX * dirX + dirY * dirY);
    const nx = dirLen > 0.01 ? dirX / dirLen : Math.cos(this.rand() * Math.PI * 2);
    const ny = dirLen > 0.01 ? dirY / dirLen : Math.sin(this.rand() * Math.PI * 2);
    const slideSpeed = isCore ? 16 : isShard ? 68 : 46;

    const deathKind = isCore ? 2 : isShard ? 1 : 0;
    this.deathActive[idx] = 1;
    this.deathX[idx] = x;
    this.deathY[idx] = y;
    this.deathVx[idx] = nx * slideSpeed + vx * 0.35;
    this.deathVy[idx] = ny * slideSpeed + vy * 0.35;
    this.deathAng[idx] = Math.atan2(ny, nx);
    this.deathSpin[idx] = isCore ? 0 : (this.rand() - 0.5) * (isShard ? 2.0 : 3.2);
    this.deathAge[idx] = 0;
    this.deathDur[idx] = isCore ? 0.36 : 0.26;
    this.deathKind[idx] = deathKind;
    this.deathScale[idx] = isCore ? 1.28 : isShard ? 1.04 : 0.98 + this.rand() * 0.14;
    if (!silent) {
      gameAudio.playDeath(deathKind, enemyKind);
    }
  }

  damage(index: number, amount: number, dirX: number, dirY: number, silentHit = false): boolean {
    if (this.active[index] === 0) return false;
    this.hp[index] -= amount;
    this.hurtFlash[index] = 0.14;
    const kind = this.kind[index];
    const knock = kind === ENEMY_SCRIB_CORE ? 28 : 52;
    this.vx[index] += dirX * knock;
    this.vy[index] += dirY * knock;

    if (this.hp[index] <= 0) {
      if (kind === ENEMY_SCRIB_CORE) {
        this.queueCoreBlast(this.x[index], this.y[index]);
      }
      this.spawnDeath(this.x[index], this.y[index], dirX, dirY, kind, this.vx[index], this.vy[index]);
      this.remove(index);
      return true;
    }
    if (!silentHit) {
      gameAudio.playHit(kind);
    }
    return false;
  }

  remove(index: number): void {
    if (index < 0 || index >= this.capacity || this.active[index] === 0) return;
    this.active[index] = 0;
    this.state[index] = 0;
    this.activeCount--;
  }

  // Elimina silenciosamente a todos los enemigos vivos (para el estallido blanco del gusano gigante)
  wipeAllSilent(stains: StainPool): void {
    for (let i = 0; i < this.capacity; i++) {
      if (this.active[i] === 0) continue;
      const ex = this.x[i];
      const ey = this.y[i];
      const kind = this.kind[i];
      const ang = this.rand() * Math.PI * 2;
      this.spawnDeath(ex, ey, Math.cos(ang), Math.sin(ang), kind, this.vx[i], this.vy[i], true);
      stains.spawn(ex, ey, Math.cos(ang), Math.sin(ang), kind === ENEMY_SCRIB_CORE ? 14 : 6.8, STAIN_PUDDLE);
      this.active[i] = 0;
      this.state[i] = 0;
    }
    this.activeCount = 0;
    this.pendingBlastCount = 0;
  }

  spawnType(type: number, x: number, y: number, headingAngle: number): number {
    for (let i = 0; i < this.capacity; i++) {
      if (this.active[i] !== 0) continue;
      this.x[i] = x;
      this.y[i] = y;
      this.vx[i] = 0;
      this.vy[i] = 0;
      this.angle[i] = headingAngle;
      this.kind[i] = type;
      this.phase[i] = this.rand() * Math.PI * 2;
      this.flankSign[i] = this.rand() > 0.5 ? 1 : -1;
      this.hesitateTimer[i] = 0;
      this.rushTimer[i] = 0;
      this.rushDirX[i] = 0;
      this.rushDirY[i] = 0;
      this.hurtFlash[i] = 0;
      this.hitCooldown[i] = 0;
      this.legHitCooldown[i] = 0;
      this.tendrilHitCooldown[i] = 0;
      this.stainSlow[i] = 0;
      this.stainDmgTimer[i] = 0;
      this.rimBurnTimer[i] = 0;
      this.state[i] = 0;
      this.rand();
      this.seed[i] = this.rngState;

      const r = getEnemyBaseRadius(type);
      const hp = getEnemyBaseHp(type);

      const typeScale = this.hpScaleByType[type] > 0 ? this.hpScaleByType[type] : this.hpScale;
      const scaledHp = Math.max(1, Math.round(hp * typeScale));
      this.radius[i] = r;
      this.hp[i] = scaledHp;
      this.maxHp[i] = scaledHp;

      // Inicializar segmentos de cola atrás de la cabeza
      const bx = Math.cos(headingAngle + Math.PI);
      const by = Math.sin(headingAngle + Math.PI);
      const segLen = 9.2;
      this.seg1X[i] = x + bx * segLen;
      this.seg1Y[i] = y + by * segLen;
      this.seg2X[i] = x + bx * segLen * 2;
      this.seg2Y[i] = y + by * segLen * 2;

      this.active[i] = 1;
      this.activeCount++;
      return i;
    }
    return -1;
  }

  seedOpening(cx: number, cy: number): void {
    this.reset();
    // Apertura limpia: 4 marañas asomando en el borde del aro de luz
    for (let k = 0; k < 4; k++) {
      const ang = (k / 4) * Math.PI * 2 + 0.45 + this.rand() * 0.25;
      const dist = 88 + this.rand() * 14;
      this.spawnType(
        ENEMY_SCRIB_TANGLE,
        cx + Math.cos(ang) * dist,
        cy + Math.sin(ang) * dist,
        ang + Math.PI
      );
    }
    this.rebuildSpatialGrid(cx, cy);
  }

  rebuildSpatialGrid(cx: number, cy: number): void {
    const cellHead = this.cellHead;
    const cellNext = this.cellNext;
    cellHead.fill(-1);
    const halfGridWorld = (SPATIAL_GRID_DIM * SPATIAL_CELL_SIZE) * 0.5;
    const originX = cx - halfGridWorld;
    const originY = cy - halfGridWorld;
    this.gridOriginX = originX;
    this.gridOriginY = originY;
    const invCell = 1 / SPATIAL_CELL_SIZE;

    for (let i = 0; i < this.capacity; i++) {
      if (this.active[i] === 0) continue;
      const gx = ((this.x[i] - originX) * invCell) | 0;
      const gy = ((this.y[i] - originY) * invCell) | 0;
      if (gx >= 0 && gx < SPATIAL_GRID_DIM && gy >= 0 && gy < SPATIAL_GRID_DIM) {
        const bucket = gy * SPATIAL_GRID_DIM + gx;
        cellNext[i] = cellHead[bucket];
        cellHead[bucket] = i;
      } else {
        cellNext[i] = -1;
      }
    }
  }

  findHitEnemy(px: number, py: number, padR: number, excludeIdx: number): number {
    const invCell = 1 / SPATIAL_CELL_SIZE;
    const gx = ((px - this.gridOriginX) * invCell) | 0;
    const gy = ((py - this.gridOriginY) * invCell) | 0;
    if (gx < 0 || gx >= SPATIAL_GRID_DIM || gy < 0 || gy >= SPATIAL_GRID_DIM) return -1;

    const minGX = gx > 0 ? gx - 1 : 0;
    const maxGX = gx < SPATIAL_GRID_DIM - 1 ? gx + 1 : SPATIAL_GRID_DIM - 1;
    const minGY = gy > 0 ? gy - 1 : 0;
    const maxGY = gy < SPATIAL_GRID_DIM - 1 ? gy + 1 : SPATIAL_GRID_DIM - 1;
    const cellHead = this.cellHead;
    const cellNext = this.cellNext;

    for (let cyCell = minGY; cyCell <= maxGY; cyCell++) {
      const rowBase = cyCell * SPATIAL_GRID_DIM;
      for (let cxCell = minGX; cxCell <= maxGX; cxCell++) {
        let j = cellHead[rowBase + cxCell];
        while (j !== -1) {
          if (j !== excludeIdx && this.active[j] === 1 && this.state[j] !== 1) {
            const dx = px - this.x[j];
            const dy = py - this.y[j];
            const hitR = this.radius[j] + padR;
            if (dx * dx + dy * dy <= hitR * hitR) {
              return j;
            }
          }
          j = cellNext[j];
        }
      }
    }
    return -1;
  }

  findRicochetTarget(px: number, py: number, maxRange: number, excludeIdx: number): number {
    const invCell = 1 / SPATIAL_CELL_SIZE;
    const gx = ((px - this.gridOriginX) * invCell) | 0;
    const gy = ((py - this.gridOriginY) * invCell) | 0;
    const cellSpan = Math.min(4, Math.ceil(maxRange * invCell));
    const minGX = Math.max(0, gx - cellSpan);
    const maxGX = Math.min(SPATIAL_GRID_DIM - 1, gx + cellSpan);
    const minGY = Math.max(0, gy - cellSpan);
    const maxGY = Math.min(SPATIAL_GRID_DIM - 1, gy + cellSpan);
    const cellHead = this.cellHead;
    const cellNext = this.cellNext;

    let bestIdx = -1;
    let bestDistSq = maxRange * maxRange;
    for (let cyCell = minGY; cyCell <= maxGY; cyCell++) {
      const rowBase = cyCell * SPATIAL_GRID_DIM;
      for (let cxCell = minGX; cxCell <= maxGX; cxCell++) {
        let j = cellHead[rowBase + cxCell];
        while (j !== -1) {
          if (j !== excludeIdx && this.active[j] === 1 && this.state[j] !== 1) {
            const dx = this.x[j] - px;
            const dy = this.y[j] - py;
            const dSq = dx * dx + dy * dy;
            if (dSq > 64 && dSq < bestDistSq) {
              bestDistSq = dSq;
              bestIdx = j;
            }
          }
          j = cellNext[j];
        }
      }
    }
    return bestIdx;
  }

  copySpawnWeights(weights: Uint8Array): void {
    const len = Math.min(ENEMY_ARCHETYPE_COUNT, weights.length);
    for (let t = 0; t < len; t++) {
      this.spawnWeights[t] = weights[t];
    }
  }

  copyHpScales(scales: Float32Array): void {
    const len = Math.min(ENEMY_ARCHETYPE_COUNT, scales.length);
    for (let t = 0; t < len; t++) {
      this.hpScaleByType[t] = scales[t];
    }
  }

  private pickType(allowedMask: number): number {
    let totalWeight = 0;
    let count = 0;
    for (let t = 0; t < ENEMY_ARCHETYPE_COUNT; t++) {
      if ((allowedMask & (1 << t)) !== 0) {
        this.allowedScratch[count++] = t;
        totalWeight += this.spawnWeights[t];
      }
    }
    if (count === 0) return ENEMY_SCRIB_TANGLE;
    if (totalWeight <= 0) {
      return this.allowedScratch[(this.rand() * count) | 0];
    }
    let roll = this.rand() * totalWeight;
    for (let i = 0; i < count; i++) {
      const t = this.allowedScratch[i];
      roll -= this.spawnWeights[t];
      if (roll <= 0) return t;
    }
    return this.allowedScratch[count - 1];
  }

  private pushOutsideTempRings(
    cx: number,
    cy: number,
    angle: number,
    dist: number,
    tempRings?: TempLightRingView
  ): number {
    if (!tempRings || tempRings.activeLightRingCount === 0) return dist;
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    const arrAct = tempRings.lightRingActive;
    const arrX = tempRings.lightRingX;
    const arrY = tempRings.lightRingY;
    const arrR = tempRings.lightRingRadius;
    const len = arrAct.length;
    let d = dist;
    for (let attempt = 0; attempt < 3; attempt++) {
      const sx = cx + cosA * d;
      const sy = cy + sinA * d;
      let hit = false;
      for (let i = 0; i < len; i++) {
        if (arrAct[i] === 0) continue;
        const padR = arrR[i] + 30;
        const dx = sx - arrX[i];
        const dy = sy - arrY[i];
        if (dx * dx + dy * dy <= padR * padR) {
          hit = true;
          break;
        }
      }
      if (!hit) break;
      d += 56;
    }
    return d;
  }

  spawnEnemyAround(
    cx: number,
    cy: number,
    minR: number,
    maxR: number,
    allowedMask = 63,
    forcedAngle?: number,
    tempRings?: TempLightRingView
  ): number {
    const angle = forcedAngle !== undefined ? forcedAngle : this.rand() * Math.PI * 2;
    let dist = minR + this.rand() * (maxR - minR);
    dist = this.pushOutsideTempRings(cx, cy, angle, dist, tempRings);
    const type = this.pickType(allowedMask);
    return this.spawnType(
      type,
      cx + Math.cos(angle) * dist,
      cy + Math.sin(angle) * dist,
      angle + Math.PI
    );
  }

  // Ejecuta formaciones especiales del guion (1=anillo cerrado, 2=muralla, 3=estampida)
  spawnPatternEvent(
    kind: number,
    count: number,
    typeMask: number,
    cx: number,
    cy: number,
    ringRadius: number,
    tempRings?: TempLightRingView
  ): void {
    const baseDist = Math.max(ringRadius + 58, 138);

    if (kind === 1) {
      // Anillo que se cierra parejo alrededor del aro de luz
      const offset = this.rand() * Math.PI * 2;
      for (let k = 0; k < count; k++) {
        const a = offset + (k / count) * Math.PI * 2;
        const d = this.pushOutsideTempRings(cx, cy, a, baseDist, tempRings);
        const type = this.pickType(typeMask);
        this.spawnType(
          type,
          cx + Math.cos(a) * d,
          cy + Math.sin(a) * d,
          a + Math.PI
        );
      }
      return;
    }

    if (kind === 2) {
      // Muralla lineal entrando perpendicularmente desde un flanco
      const ang = this.rand() * Math.PI * 2;
      const nx = Math.cos(ang);
      const ny = Math.sin(ang);
      const perpX = -ny;
      const perpY = nx;
      const spacing = 16;
      const halfSpan = (count - 1) * 0.5 * spacing;
      for (let k = 0; k < count; k++) {
        const off = k * spacing - halfSpan;
        const sx = cx + nx * (baseDist + 16) + perpX * off;
        const sy = cy + ny * (baseDist + 16) + perpY * off;
        const type = this.pickType(typeMask);
        this.spawnType(type, sx, sy, ang + Math.PI);
      }
      return;
    }

    if (kind === 3) {
      // Estampida diagonal: fila compacta que cruza la pantalla en línea recta
      const ang = this.rand() * Math.PI * 2;
      const inX = -Math.cos(ang);
      const inY = -Math.sin(ang);
      const perpX = -inY;
      const perpY = inX;
      for (let k = 0; k < count; k++) {
        const row = (k / 2) | 0;
        const col = (k & 1) === 0 ? -1 : 1;
        const sx = cx + Math.cos(ang) * (baseDist + 12 + row * 12) + perpX * (col * 12 + (this.rand() - 0.5) * 6);
        const sy = cy + Math.sin(ang) * (baseDist + 12 + row * 12) + perpY * (col * 12 + (this.rand() - 0.5) * 6);
        const type = this.pickType(typeMask);
        const idx = this.spawnType(type, sx, sy, Math.atan2(inY, inX));
        if (idx !== -1) {
          this.rushTimer[idx] = 4.4;
          this.rushDirX[idx] = inX;
          this.rushDirY[idx] = inY;
        }
      }
    }
  }

  private recycleEnemyAhead(
    i: number,
    cx: number,
    cy: number,
    ringRadius: number,
    creatureHeading: number,
    allowedMask: number,
    tempRings?: TempLightRingView
  ): void {
    const ang = creatureHeading + (this.rand() - 0.5) * 2.4;
    let dist = Math.max(ringRadius + 58, 138) + this.rand() * 38;
    dist = this.pushOutsideTempRings(cx, cy, ang, dist, tempRings);
    const nx = cx + Math.cos(ang) * dist;
    const ny = cy + Math.sin(ang) * dist;
    this.x[i] = nx;
    this.y[i] = ny;
    this.vx[i] = 0;
    this.vy[i] = 0;
    this.rushTimer[i] = 0;
    this.hesitateTimer[i] = 0;
    this.hitCooldown[i] = 0;
    const headAng = ang + Math.PI;
    this.angle[i] = headAng;

    // Si la receta del minuto cambió, actualiza su tipo suavemente al reciclarse
    if ((allowedMask & (1 << this.kind[i])) === 0) {
      const nextType = this.pickType(allowedMask);
      this.kind[i] = nextType;
      const baseHp = getEnemyBaseHp(nextType);
      const typeScale = this.hpScaleByType[nextType] > 0 ? this.hpScaleByType[nextType] : this.hpScale;
      const hp = Math.max(1, Math.round(baseHp * typeScale));
      this.hp[i] = hp;
      this.maxHp[i] = hp;
      this.radius[i] = getEnemyBaseRadius(nextType);
    }

    const bx = Math.cos(headAng + Math.PI);
    const by = Math.sin(headAng + Math.PI);
    const segLen = 9.2;
    this.seg1X[i] = nx + bx * segLen;
    this.seg1Y[i] = ny + by * segLen;
    this.seg2X[i] = nx + bx * segLen * 2;
    this.seg2Y[i] = ny + by * segLen * 2;
    this.recycledCount++;
  }

  update(
    dt: number,
    cx: number,
    cy: number,
    ringRadius: number,
    allowedMask: number,
    minEnemies: number,
    maxEnemies: number,
    spawnInterval: number,
    burstSize: number,
    spawnPattern: number,
    tideSpeedMul: number,
    onHit: (dirX: number, dirY: number) => void,
    creatureHeading: number,
    edibleRatio = ENEMY_EDIBLE_RATIO,
    tempRings?: TempLightRingView
  ): void {
    // 0. Actualizar piscina de animaciones de muerte con inercia direccional
    const deathDrag = Math.exp(-7.5 * dt);
    for (let d = 0; d < DEATH_POOL_SIZE; d++) {
      if (this.deathActive[d] === 0) continue;
      this.deathAge[d] += dt;
      if (this.deathAge[d] >= this.deathDur[d]) {
        this.deathActive[d] = 0;
        continue;
      }
      this.deathX[d] += this.deathVx[d] * dt;
      this.deathY[d] += this.deathVy[d] * dt;
      this.deathVx[d] *= deathDrag;
      this.deathVy[d] *= deathDrag;
      this.deathAng[d] += this.deathSpin[d] * dt;
    }

    const belowFloor = this.activeCount < minEnemies;
    const effInterval = belowFloor ? Math.min(spawnInterval, 0.36) : spawnInterval;
    if (this.spawnTimer > effInterval) {
      this.spawnTimer = effInterval;
    }
    this.spawnTimer -= dt * (belowFloor ? 2.2 : 1.0);
    if (this.spawnTimer <= 0 && this.activeCount < maxEnemies) {
      this.spawnTimer = effInterval * (0.85 + this.rand() * 0.3);
      const spawnDist = Math.max(ringRadius + 58, 138);
      const maxDist = spawnDist + (spawnPattern === 0 ? 38 : 28);
      const baseAngle = this.rand() * Math.PI * 2;

      for (let b = 0; b < burstSize; b++) {
        if (this.activeCount >= maxEnemies) break;
        if (spawnPattern === 1) {
          // Marea en arco compacto empujando desde un frente oscuro
          const ang = baseAngle + (this.rand() - 0.5) * 1.1;
          this.spawnEnemyAround(cx, cy, spawnDist, maxDist, allowedMask, ang, tempRings);
        } else if (spawnPattern === 2) {
          // Pinza desde dos frentes opuestos
          const side = (b & 1) === 0 ? 0 : Math.PI;
          const ang = baseAngle + side + (this.rand() - 0.5) * 0.9;
          this.spawnEnemyAround(cx, cy, spawnDist, maxDist, allowedMask, ang, tempRings);
        } else {
          this.spawnEnemyAround(cx, cy, spawnDist, maxDist, allowedMask, undefined, tempRings);
        }
      }
    }

    // 1. Reconstruir cuadrícula espacial centrada en el jugador (O(N), cero GC)
    this.rebuildSpatialGrid(cx, cy);
    const cellHead = this.cellHead;
    const cellNext = this.cellNext;
    const originX = this.gridOriginX;
    const originY = this.gridOriginY;
    const invCell = 1 / SPATIAL_CELL_SIZE;

    const drag = Math.exp(-3.4 * dt);

    // 2. Actualizar movimiento orgánico + separación entre vecinos + segmentos de cola
    for (let i = 0; i < this.capacity; i++) {
      if (this.active[i] === 0) continue;

      const type = this.kind[i];
      this.phase[i] +=
        dt * (type === ENEMY_SCRIB_SPIKE ? 7.8 : type === ENEMY_SCRIB_SPIRAL ? 4.6 : 6.2);
      if (this.hurtFlash[i] > 0) this.hurtFlash[i] -= dt;
      if (this.hitCooldown[i] > 0) this.hitCooldown[i] -= dt;
      if (this.legHitCooldown[i] > 0) this.legHitCooldown[i] -= dt;
      if (this.tendrilHitCooldown[i] > 0) this.tendrilHitCooldown[i] -= dt;

      // Atrapado por la lengua: completamente paralizado e inofensivo
      if (this.state[i] === 1) {
        this.updateTailSegments(i, type);
        continue;
      }

      const edible = this.hp[i] <= this.maxHp[i] * edibleRatio;
      const dx = cx - this.x[i];
      const dy = cy - this.y[i];
      const distSq = dx * dx + dy * dy;

      const recycleDist = Math.max(260, ringRadius + 155);
      if (distSq > recycleDist * recycleDist) {
        if (this.activeCount > maxEnemies) {
          this.remove(i);
        } else {
          // Reciclaje estilo Vampire Survivors: los rezagados reaparecen adelante en la sombra
          this.recycleEnemyAhead(i, cx, cy, ringRadius, creatureHeading, allowedMask, tempRings);
        }
        continue;
      }

      const dist = Math.sqrt(Math.max(distSq, 0.001));
      const nx = dx / dist;
      const ny = dy / dist;
      const perpX = -ny * this.flankSign[i];
      const perpY = nx * this.flankSign[i];

      // Pequeñas pausas/dudas aleatorias para no parecer un imán robótico
      if (this.hesitateTimer[i] > 0) {
        this.hesitateTimer[i] -= dt;
      } else if (dist > 34 && this.rand() < dt * 0.22) {
        this.hesitateTimer[i] = 0.22 + this.rand() * 0.35;
      }

      const insideLight = dist < ringRadius;

      let accelX = 0;
      let accelY = 0;

      if (this.hitCooldown[i] <= 0) {
        if (this.rushTimer[i] > 0) {
          // Estampida recta: cruza la pantalla en línea firme sin girar alrededor
          this.rushTimer[i] -= dt;
          accelX += this.rushDirX[i] * 145;
          accelY += this.rushDirY[i] * 145;
        } else {
          const baseAccel = edible
            ? 28
            : type === ENEMY_SCRIB_CORE
              ? 34
              : type === ENEMY_SCRIB_SPIKE
                ? 62
                : type === ENEMY_SCRIB_WORM
                  ? 56
                  : type === ENEMY_SCRIB_TANGLE
                    ? 52
                    : type === ENEMY_SCRIB_SLASH
                      ? 48
                      : type === ENEMY_SCRIB_WEB
                        ? 44
                        : 42;

          // Fuera de la luz merodean más despacio; en mareas aprietan fuerte hacia el aro
          const aggro = insideLight
            ? Math.min(1.22, 0.8 + 0.2 * tideSpeedMul)
            : Math.min(1.05, 0.62 * tideSpeedMul);
          const pauseMul = this.hesitateTimer[i] > 0 ? 0.18 : 1.0;

          // Sesgo lateral + onda orgánica según arquetipo
          let flankAmt = 0.26;
          let sway = 0;
          let burst = 1.0;
          if (type === ENEMY_SCRIB_WORM) {
            sway = Math.sin(this.phase[i] * 0.95) * 0.56;
            flankAmt = 0.18;
          } else if (type === ENEMY_SCRIB_SPIKE) {
            // Pequeñas sacudidas agresivas
            burst = Math.sin(this.phase[i] * 1.1) > 0.15 ? 1.25 : 0.52;
            flankAmt = 0.18;
          } else if (type === ENEMY_SCRIB_SPIRAL) {
            sway = Math.sin(this.phase[i] * 0.45) * 0.48;
            flankAmt = 0.38;
          } else if (type === ENEMY_SCRIB_SLASH) {
            sway = Math.sin(this.phase[i] * 0.65) * 0.32;
            flankAmt = 0.2;
          } else if (type === ENEMY_SCRIB_WEB) {
            sway = Math.sin(this.phase[i] * 0.38) * 0.44;
            flankAmt = 0.34;
          } else if (type === ENEMY_SCRIB_TANGLE) {
            sway = Math.sin(this.phase[i] * 0.72) * 0.5;
            flankAmt = 0.28;
          }

          accelX += (nx + perpX * (flankAmt + sway)) * baseAccel * aggro * burst * pauseMul;
          accelY += (ny + perpY * (flankAmt + sway)) * baseAccel * aggro * burst * pauseMul;
        }
      }

      // 3. Separación justa: evita que se apilen en un solo punto pero deja que sus trazos se entrelacen
      const gx = ((this.x[i] - originX) * invCell) | 0;
      const gy = ((this.y[i] - originY) * invCell) | 0;
      let sepX = 0;
      let sepY = 0;
      if (gx >= 0 && gx < SPATIAL_GRID_DIM && gy >= 0 && gy < SPATIAL_GRID_DIM) {
        const minGX = gx > 0 ? gx - 1 : 0;
        const maxGX = gx < SPATIAL_GRID_DIM - 1 ? gx + 1 : SPATIAL_GRID_DIM - 1;
        const minGY = gy > 0 ? gy - 1 : 0;
        const maxGY = gy < SPATIAL_GRID_DIM - 1 ? gy + 1 : SPATIAL_GRID_DIM - 1;
        const rSelf = this.radius[i];

        for (let cyCell = minGY; cyCell <= maxGY; cyCell++) {
          const rowBase = cyCell * SPATIAL_GRID_DIM;
          for (let cxCell = minGX; cxCell <= maxGX; cxCell++) {
            let j = cellHead[rowBase + cxCell];
            while (j !== -1) {
              if (j !== i && this.active[j] === 1) {
                const odx = this.x[i] - this.x[j];
                const ody = this.y[i] - this.y[j];
                const minSep = rSelf + this.radius[j] - 1.0;
                const d2 = odx * odx + ody * ody;
                if (d2 < minSep * minSep && d2 > 0.001) {
                  const d = Math.sqrt(d2);
                  const push = (minSep - d) / minSep;
                  sepX += (odx / d) * push * 130;
                  sepY += (ody / d) * push * 130;
                }
              }
              j = cellNext[j];
            }
          }
        }
      }

      this.vx[i] += (accelX + sepX) * dt;
      this.vy[i] += (accelY + sepY) * dt;

      const spdSq = this.vx[i] * this.vx[i] + this.vy[i] * this.vy[i];
      const baseMax =
        type === ENEMY_SCRIB_SPIKE
          ? 30
          : type === ENEMY_SCRIB_WORM
            ? 27
            : type === ENEMY_SCRIB_SLASH
              ? 26
              : type === ENEMY_SCRIB_TANGLE
                ? 24
                : type === ENEMY_SCRIB_SPIRAL
                  ? 20
                  : type === ENEMY_SCRIB_WEB
                    ? 19
                    : type === ENEMY_SCRIB_CORE
                      ? 17
                      : 22;
      const maxSpd =
        this.hitCooldown[i] > 0
          ? 110
          : this.rushTimer[i] > 0
            ? 68
            : (edible ? baseMax * 0.55 : baseMax) + Math.min(10, Math.max(0, (tideSpeedMul - 0.95) * 16));

      if (spdSq > maxSpd * maxSpd) {
        const s = maxSpd / Math.sqrt(spdSq);
        this.vx[i] *= s;
        this.vy[i] *= s;
      }

      this.vx[i] *= drag;
      this.vy[i] *= drag;
      this.x[i] += this.vx[i] * dt;
      this.y[i] += this.vy[i] * dt;

      // Orientación: todos los enemigos miran hacia la dirección en la que caminan
      if (spdSq > 1.2) {
        const targetAng = Math.atan2(this.vy[i], this.vx[i]);
        let diff = targetAng - this.angle[i];
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        this.angle[i] += diff * Math.min(1, dt * 9.5);
      }

      if (type === ENEMY_SCRIB_WORM) {
        this.updateTailSegments(i, type);
      }

      const hitRadius = this.radius[i] + 5.0;
      if (this.hitCooldown[i] <= 0 && dist < hitRadius) {
        this.hitCooldown[i] = 1.05;
        this.vx[i] = -nx * 92;
        this.vy[i] = -ny * 92;
        onHit(nx, ny);
      }
    }
  }

  private updateTailSegments(i: number, _type: number): void {
    const segLen = 9.2;
    const wiggle = Math.sin(this.phase[i] * 1.35) * 1.85;
    const perpX = -Math.sin(this.angle[i]);
    const perpY = Math.cos(this.angle[i]);

    // Segmento 1 sigue a la cabeza
    let dx1 = this.seg1X[i] - this.x[i] + perpX * wiggle * 0.14;
    let dy1 = this.seg1Y[i] - this.y[i] + perpY * wiggle * 0.14;
    let d1 = Math.sqrt(dx1 * dx1 + dy1 * dy1) || 1;
    this.seg1X[i] = this.x[i] + (dx1 / d1) * segLen;
    this.seg1Y[i] = this.y[i] + (dy1 / d1) * segLen;

    // Segmento 2 sigue al segmento 1
    let dx2 = this.seg2X[i] - this.seg1X[i] - perpX * wiggle * 0.2;
    let dy2 = this.seg2Y[i] - this.seg1Y[i] - perpY * wiggle * 0.2;
    let d2 = Math.sqrt(dx2 * dx2 + dy2 * dy2) || 1;
    this.seg2X[i] = this.seg1X[i] + (dx2 / d2) * segLen;
    this.seg2Y[i] = this.seg1Y[i] + (dy2 / d2) * segLen;
  }

  reset(): void {
    this.active.fill(0);
    this.state.fill(0);
    this.rushTimer.fill(0);
    this.deathActive.fill(0);
    this.deathCursor = 0;
    this.activeCount = 0;
    this.recycledCount = 0;
    this.pendingBlastCount = 0;
    this.hpScale = 1;
    this.hpScaleByType.fill(1);
    this.spawnTimer = 2.0;
  }
}

export class PulsePool {
  readonly capacity: number;
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly radius: Float32Array;
  readonly maxRadius: Float32Array;
  readonly active: Uint8Array;
  private cursor = 0;

  constructor(capacity: number) {
    this.capacity = capacity;
    this.x = new Float32Array(capacity);
    this.y = new Float32Array(capacity);
    this.radius = new Float32Array(capacity);
    this.maxRadius = new Float32Array(capacity);
    this.active = new Uint8Array(capacity);
  }

  spawn(x: number, y: number, startR: number, maxR: number): void {
    const i = this.cursor;
    this.cursor = (i + 1) % this.capacity;
    this.x[i] = x;
    this.y[i] = y;
    this.radius[i] = startR;
    this.maxRadius[i] = maxR;
    this.active[i] = 1;
  }

  update(dt: number): void {
    for (let i = 0; i < this.capacity; i++) {
      if (this.active[i] === 0) continue;
      this.radius[i] += (this.maxRadius[i] - this.radius[i]) * Math.min(1, dt * 7.5) + dt * 28;
      if (this.radius[i] >= this.maxRadius[i]) {
        this.active[i] = 0;
      }
    }
  }

  reset(): void {
    this.active.fill(0);
    this.cursor = 0;
  }
}

// Ojos puramente estéticos que vigilan desde la oscuridad (listos para escalar con la tensión)
export class VoidEyePool {
  readonly capacity: number;
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly life: Float32Array;
  readonly maxLife: Float32Array;
  readonly rx: Float32Array;
  readonly ry: Float32Array;
  readonly blinkPhase: Float32Array;
  readonly openAmt: Float32Array;
  readonly closing: Uint8Array;
  readonly style: Uint8Array; // 0=óvalo irregular, 1=rendija, 2=rombo, 3=iris anular, 4=par doble, 5=vertical
  readonly tilt: Int8Array;   // -1, 0, 1 inclinación pixelada sutil
  readonly seed: Uint8Array;  // semilla 0..255 para asimetría dura por ojo
  readonly active: Uint8Array;
  activeCount = 0;
  targetCount: number;
  swarmProgress = 0; // 0 = calma normal, 0..1 = masa acumulándose antes del jefe

  private rngState = 0x9e3779b9;
  private spawnTimer = 1.6;

  constructor(capacity: number, initialTarget: number) {
    this.capacity = capacity;
    this.targetCount = initialTarget;
    this.x = new Float32Array(capacity);
    this.y = new Float32Array(capacity);
    this.life = new Float32Array(capacity);
    this.maxLife = new Float32Array(capacity);
    this.rx = new Float32Array(capacity);
    this.ry = new Float32Array(capacity);
    this.blinkPhase = new Float32Array(capacity);
    this.openAmt = new Float32Array(capacity);
    this.closing = new Uint8Array(capacity);
    this.style = new Uint8Array(capacity);
    this.tilt = new Int8Array(capacity);
    this.seed = new Uint8Array(capacity);
    this.active = new Uint8Array(capacity);
  }

  private rand(): number {
    let s = this.rngState;
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    this.rngState = s >>> 0;
    return (this.rngState & 0x00ffffff) / 0x01000000;
  }

  seedInitial(
    camX: number,
    camY: number,
    ringRadius: number,
    viewHalfW = 128,
    viewHalfH = 128
  ): void {
    this.reset();
    // Arranca con solo 2 ojos discretos en las esquinas oscuras de toda la pantalla
    const count = Math.min(2, this.targetCount);
    for (let k = 0; k < count; k++) {
      this.spawnOne(camX, camY, ringRadius, viewHalfW, viewHalfH);
    }
  }

  clearInstant(): void {
    this.active.fill(0);
    this.closing.fill(0);
    this.openAmt.fill(0);
    this.activeCount = 0;
    this.swarmProgress = 0;
  }

  private spawnOne(
    camX: number,
    camY: number,
    ringRadius: number,
    viewHalfW: number,
    viewHalfH: number
  ): void {
    const padX = Math.max(20, viewHalfW - 8);
    const padY = Math.max(20, viewHalfH - 8);
    const swarm = this.swarmProgress;
    const minDist = ringRadius + (swarm > 0.2 ? 3.5 : 10);
    const minDistSq = minDist * minDist;

    for (let i = 0; i < this.capacity; i++) {
      if (this.active[i] !== 0) continue;

      // Buscar un punto dentro de TODA la pantalla que esté fuera del aro de luz
      let ex = 0;
      let ey = 0;
      let placed = false;
      for (let attempt = 0; attempt < 10; attempt++) {
        const rx = (this.rand() * 2 - 1) * padX;
        const ry = (this.rand() * 2 - 1) * padY;
        if (rx * rx + ry * ry < minDistSq) continue;
        ex = camX + rx;
        ey = camY + ry;
        placed = true;
        break;
      }
      if (!placed) return;

      // En calma se separan bastante; durante los 20s se acercan poco a poco hasta volverse una masa
      const minGap = swarm > 0.01 ? Math.max(7.0, 24 - swarm * 17) : 24;
      const minGapSq = minGap * minGap;
      let tooClose = false;
      for (let j = 0; j < this.capacity; j++) {
        if (this.active[j] === 0) continue;
        const dx = ex - this.x[j];
        const dy = ey - this.y[j];
        if (dx * dx + dy * dy < minGapSq) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) return;

      this.x[i] = ex;
      this.y[i] = ey;
      this.maxLife[i] = swarm > 0.01 ? 26.0 : 4.2 + this.rand() * 5.2;
      this.life[i] = 0;

      // Estilos variados y tamaños irregulares (de diminutos a grandes ojos inquietantes)
      const stRoll = this.rand();
      const style =
        stRoll < 0.24 ? 0 :
        stRoll < 0.44 ? 1 :
        stRoll < 0.60 ? 2 :
        stRoll < 0.74 ? 3 :
        stRoll < 0.88 ? 4 : 5;
      this.style[i] = style;
      const tiltRoll = this.rand();
      this.tilt[i] = tiltRoll < 0.34 ? -1 : tiltRoll < 0.68 ? 1 : 0;
      this.seed[i] = (this.rand() * 255) | 0;

      const sizeRoll = this.rand();
      const baseMul =
        sizeRoll < 0.30
          ? 0.62 + this.rand() * 0.28 // diminuto
          : sizeRoll < 0.68
            ? 0.96 + this.rand() * 0.48 // mediano
            : sizeRoll < 0.89
              ? 1.50 + this.rand() * 0.68 // grande
              : 2.25 + this.rand() * 0.85; // enorme raro
      const sizeMul = baseMul * (1 + swarm * 0.24);
      const asym = 0.86 + this.rand() * 0.32;

      if (style === 1) {
        // Rendija ancha y estrecha
        this.rx[i] = 4.4 * sizeMul * asym;
        this.ry[i] = Math.max(1.4, 1.8 * sizeMul);
      } else if (style === 2) {
        // Rombo / diamante duro
        this.rx[i] = 3.0 * sizeMul;
        this.ry[i] = 3.2 * sizeMul * asym;
      } else if (style === 3) {
        // Ojo anular hueco (ligeramente más grande para leer el iris)
        this.rx[i] = Math.max(4.0, 3.8 * sizeMul * asym);
        this.ry[i] = Math.max(3.0, 3.3 * sizeMul);
      } else if (style === 4) {
        // Par doble pequeño asimétrico
        this.rx[i] = Math.max(2.0, 2.3 * sizeMul);
        this.ry[i] = Math.max(1.6, 1.9 * sizeMul * asym);
      } else if (style === 5) {
        // Ojo vertical estrecho
        this.rx[i] = Math.max(1.8, 2.2 * sizeMul);
        this.ry[i] = 4.0 * sizeMul * asym;
      } else {
        // Óvalo clásico irregular
        this.rx[i] = 3.4 * sizeMul * asym;
        this.ry[i] = 2.6 * sizeMul;
      }

      this.blinkPhase[i] = swarm > 0.45 ? 9.0 : 1.4 + this.rand() * 2.2;
      this.openAmt[i] = 0;
      this.closing[i] = 0;
      this.active[i] = 1;
      this.activeCount++;
      return;
    }
  }

  update(
    dt: number,
    cx: number,
    cy: number,
    camX: number,
    camY: number,
    ringRadius: number,
    viewHalfW = 128,
    viewHalfH = 128
  ): void {
    if (this.swarmProgress > 0.01 && this.spawnTimer > 1.1) {
      this.spawnTimer = 1.1;
    }
    this.spawnTimer -= dt;
    if (this.spawnTimer <= 0) {
      if (this.swarmProgress > 0.01) {
        const p = this.swarmProgress;
        // Progresión gradual: 1 ojo espaciado al principio -> oleadas densas al final
        const bursts = p < 0.45 ? 1 : p < 0.72 ? 2 : 3 + ((((p - 0.72) / 0.28) * 3) | 0);
        for (let b = 0; b < bursts; b++) {
          if (this.activeCount >= this.targetCount) break;
          this.spawnOne(camX, camY, ringRadius, viewHalfW, viewHalfH);
        }
        const interval = p < 0.5 ? 1.05 - p * 1.1 : 0.5 - (p - 0.5) * 0.82;
        this.spawnTimer = Math.max(0.08, interval);
      } else {
        this.spawnTimer = 1.6 + this.rand() * 1.9;
        if (this.activeCount < this.targetCount) {
          this.spawnOne(camX, camY, ringRadius, viewHalfW, viewHalfH);
        }
      }
    }

    const safeMargin = this.swarmProgress > 0.2 ? 2.5 : 5.5;
    const safeLimitSq = (ringRadius + safeMargin) * (ringRadius + safeMargin);
    const maxCullDist = Math.max(viewHalfW, viewHalfH) + 45;
    const maxCullSq = maxCullDist * maxCullDist;
    for (let i = 0; i < this.capacity; i++) {
      if (this.active[i] === 0) continue;

      this.life[i] += dt;
      const dxC = this.x[i] - cx;
      const dyC = this.y[i] - cy;
      const distSq = dxC * dxC + dyC * dyC;

      // Si el aro de luz alcanza el ojo (o se aleja demasiado de la pantalla), se cierra de golpe
      if (distSq < safeLimitSq || distSq > maxCullSq) {
        this.closing[i] = 1;
      }

      if (this.closing[i] === 1 || (this.swarmProgress <= 0.01 && this.life[i] >= this.maxLife[i])) {
        this.openAmt[i] -= dt * (this.closing[i] === 1 ? 6.5 : 1.45);
        if (this.openAmt[i] <= 0) {
          this.active[i] = 0;
          this.activeCount--;
        }
        continue;
      }

      // Apertura lenta al nacer; más rápida y tensa en el tramo final
      const openDur =
        this.swarmProgress > 0.01 ? Math.max(0.32, 0.9 - this.swarmProgress * 0.55) : 0.7;
      let desiredOpen = this.life[i] < openDur ? this.life[i] / openDur : 1;

      if (this.swarmProgress < 0.45) {
        this.blinkPhase[i] -= dt;
        if (this.blinkPhase[i] < 0 && this.blinkPhase[i] > -0.22) {
          const bp = -this.blinkPhase[i] / 0.22;
          const blinkMul = bp < 0.5 ? 1 - bp * 2 : (bp - 0.5) * 2;
          desiredOpen *= blinkMul;
        } else if (this.blinkPhase[i] <= -0.22) {
          this.blinkPhase[i] = 2.4 + this.rand() * 3.0;
        }
      }

      this.openAmt[i] += (desiredOpen - this.openAmt[i]) * Math.min(1, dt * 8);
    }
  }

  reset(): void {
    this.active.fill(0);
    this.closing.fill(0);
    this.openAmt.fill(0);
    this.activeCount = 0;
    this.swarmProgress = 0;
    this.spawnTimer = 1.6;
  }
}
