// Motor principal del prototipo: coordina ciclo de animación, piscinas, estados y limpieza.

import {
  BOSS_MAX_HP,
  ENEMY_POOL_SIZE,
  FIRST_MUTATION_COST,
  getNextMutationCost,
  LIGHT_RING_BOSS_BODY_HIT,
  LIGHT_RING_BOSS_HEAD_HIT,
  LIGHT_RING_BOSS_LASER_HIT,
  LIGHT_RING_MIN,
  MAX_DT,
  MUTATION_RANGE_BONUS,
  PREY_POOL_SIZE,
  PROJECTILE_POOL_SIZE,
  STAIN_POOL_SIZE,
  VOID_EYE_INITIAL_COUNT,
  VOID_EYE_POOL_SIZE,
} from './constants';
import { gameAudio } from './audio';
import { gameMusic } from './music';
import { BOSS_DEFEATED, type BossHitKind, ScarWormBoss } from './boss';
import { Creature } from './creature';
import { PacingDirector } from './director';
import {
  EnemyPool,
  getEnemyXpReward,
  PreyPool,
  ProjectilePool,
  STAIN_BLAST,
  STAIN_PUDDLE,
  StainPool,
  VoidEyePool,
} from './entities';
import { GamePhase, HudSnapshot } from './gameState';
import {
  MUTATION_BY_ID,
  pickMutationChoices,
  type MutationId,
} from './mutations';
import { MutationFxPool } from './mutationFx';
import { GameProfiler, type ProfilerSnapshot } from './profiler';
import { GameRenderer } from './renderer';
import { TouchInput } from './touchInput';

export class GameEngine {
  private container: HTMLElement;
  private creature: Creature;
  private prey: PreyPool;
  private enemies: EnemyPool;
  private projectiles: ProjectilePool;
  private stains: StainPool;
  private voidEyes: VoidEyePool;
  private boss: ScarWormBoss;
  private mutationFx: MutationFxPool;
  private director: PacingDirector;
  private profiler: GameProfiler;
  private renderer: GameRenderer;
  private input: TouchInput;
  private onHudChange: (snapshot: HudSnapshot) => void;

  private phase: GamePhase = 'PLAYING';
  private eaten = 0;
  private totalEaten = 0;
  private nextThreshold = FIRST_MUTATION_COST;
  private currentChoices: MutationId[] = [];
  private activeSlots: MutationId[] = [];
  private passiveSlots: MutationId[] = [];
  private blotSeed = 101;
  private lastBossHudVisible = false;
  private lastBossHudHp = BOSS_MAX_HP;
  private lastBossHudHurt = false;
  private bossHudCooldown = 0;

  private rafId = 0;
  private lastTime = 0;
  private paused = false;
  private destroyed = false;

  constructor(
    container: HTMLElement,
    onFirstTouch: () => void,
    onHudChange: (snapshot: HudSnapshot) => void
  ) {
    this.container = container;
    this.onHudChange = onHudChange;
    this.creature = new Creature();
    this.prey = new PreyPool(PREY_POOL_SIZE);
    this.enemies = new EnemyPool(ENEMY_POOL_SIZE);
    this.projectiles = new ProjectilePool(PROJECTILE_POOL_SIZE);
    this.stains = new StainPool(STAIN_POOL_SIZE);
    this.voidEyes = new VoidEyePool(VOID_EYE_POOL_SIZE, VOID_EYE_INITIAL_COUNT);
    this.boss = new ScarWormBoss();
    this.mutationFx = new MutationFxPool();
    this.director = new PacingDirector();
    this.profiler = new GameProfiler();
    this.renderer = new GameRenderer();
    this.input = new TouchInput(container, onFirstTouch);

    this.handleEat = this.handleEat.bind(this);
    this.handleBossDefeat = this.handleBossDefeat.bind(this);
    this.handleMutationKill = this.handleMutationKill.bind(this);
    this.handleBossProjHit = this.handleBossProjHit.bind(this);
    this.handleEnemyHitPlayer = this.handleEnemyHitPlayer.bind(this);
    this.handleBossHitPlayer = this.handleBossHitPlayer.bind(this);
    this.handleProjectileHitEnemy = this.handleProjectileHitEnemy.bind(this);
    this.loop = this.loop.bind(this);
    this.handleResize = this.handleResize.bind(this);
    this.handleVisibilityChange = this.handleVisibilityChange.bind(this);
  }

  async start(): Promise<void> {
    await this.renderer.init(this.container);
    if (this.destroyed) {
      this.renderer.destroy();
      return;
    }

    this.prey.seedInitial(this.creature.x, this.creature.y);
    this.enemies.seedOpening(this.creature.x, this.creature.y);
    this.voidEyes.seedInitial(
      this.creature.camX,
      this.creature.camY,
      this.creature.ringRadius,
      this.renderer.halfW,
      this.renderer.halfH
    );
    this.emitHud();

    window.addEventListener('resize', this.handleResize);
    document.addEventListener('visibilitychange', this.handleVisibilityChange);
    gameMusic.setPaused(document.hidden);

    this.lastTime = performance.now();
    this.renderer.render(
      this.creature,
      this.prey,
      this.enemies,
      this.projectiles,
      this.stains,
      this.voidEyes,
      this.boss,
      this.input,
      this.mutationFx
    );
    this.rafId = requestAnimationFrame(this.loop);
  }

  applyMutation(id: MutationId): void {
    if (this.phase !== 'MUTATION') return;
    this.creature.applyMutation(id);
    const cat = MUTATION_BY_ID[id].category;
    if (cat === 'active') {
      if (!this.activeSlots.includes(id)) this.activeSlots.push(id);
    } else if (!this.passiveSlots.includes(id)) {
      this.passiveSlots.push(id);
    }
    this.input.reset();
    this.eaten = Math.max(0, this.eaten - this.nextThreshold);
    this.currentChoices = [];
    this.nextThreshold = getNextMutationCost(this.creature.mutationRank);
    this.phase = 'PLAYING';
    this.lastTime = performance.now();
    this.emitHud();
  }

  getProfilerSnapshot(): ProfilerSnapshot {
    return this.profiler.buildSnapshot();
  }

  resetProfilerPeaks(): void {
    this.profiler.resetPeaks();
  }

  restart(): void {
    this.creature.reset();
    this.prey.seedInitial(this.creature.x, this.creature.y);
    this.enemies.reset();
    this.projectiles.reset();
    this.stains.reset();
    this.voidEyes.seedInitial(
      this.creature.camX,
      this.creature.camY,
      this.creature.ringRadius,
      this.renderer.halfW,
      this.renderer.halfH
    );
    this.boss.reset();
    this.mutationFx.reset();
    this.lastBossHudVisible = false;
    this.lastBossHudHp = this.boss.maxHp;
    this.lastBossHudHurt = false;
    this.bossHudCooldown = 0;
    this.director.reset();
    this.enemies.seedOpening(this.creature.x, this.creature.y);
    this.input.reset();
    this.eaten = 0;
    this.totalEaten = 0;
    this.currentChoices = [];
    this.activeSlots = [];
    this.passiveSlots = [];
    this.nextThreshold = FIRST_MUTATION_COST;
    this.phase = 'PLAYING';
    this.lastTime = performance.now();
    gameMusic.resetForRestart();
    this.emitHud();
  }

  private handleEat(progressGain: number): void {
    this.director.registerKill(0.5);
    this.totalEaten++;
    this.eaten += progressGain;
    if (this.eaten >= this.nextThreshold) {
      this.input.reset();
      this.currentChoices = pickMutationChoices(this.creature.getMutationLevels(), 3);
      this.blotSeed = (this.blotSeed * 1664525 + 1013904223) >>> 0;
      this.phase = 'MUTATION';
    }
    this.emitHud();
  }

  private handleBossDefeat(): void {
    this.creature.targetRingRadius = Math.min(
      this.creature.getMaxRingRadius(),
      this.creature.targetRingRadius + 24
    );
    this.handleEat(40);
  }

  private handleMutationKill(xp: number, x: number, y: number): void {
    this.director.registerKill(1);
    this.creature.pulses.spawn(x, y, 4, 24);
    this.mutationFx.onEnemyKilled(this.creature.seekerLarvaeRank, x, y);
    this.handleEat(xp);
  }

  private handleBossProjHit(segIdx: number, px: number, py: number): void {
    if (this.creature.chainBoltRank > 0) {
      this.mutationFx.triggerChainFromEnemy(
        this.creature.chainBoltRank,
        -1,
        px,
        py,
        this.enemies,
        this.boss,
        this.creature,
        this.stains,
        this.handleMutationKill,
        this.handleBossDefeat
      );
      void segIdx;
    }
  }

  private handleEnemyHitPlayer(dirX: number, dirY: number): void {
    this.director.registerPlayerHit();
    this.creature.takeHit(
      dirX,
      dirY,
      this.enemies,
      this.projectiles,
      this.stains,
      this.handleEat
    );
  }

  private handleBossHitPlayer(dirX: number, dirY: number, kind: BossHitKind = 'body'): void {
    this.director.registerPlayerHit();
    const baseLoss = this.creature.getHitLightLoss();
    const isHead = kind === 'head';
    const isLaser = kind === 'laser';
    const minBossDmg = isHead
      ? LIGHT_RING_BOSS_HEAD_HIT
      : isLaser
        ? LIGHT_RING_BOSS_LASER_HIT
        : LIGHT_RING_BOSS_BODY_HIT;
    const mul = isHead ? 1.55 : isLaser ? 0.9 : 1.2;
    const cycleBonus = Math.max(0, this.boss.cycle - 1) * 3;
    const bossLoss = Math.max(minBossDmg, Math.round(baseLoss * mul)) + cycleBonus;
    this.creature.takeHit(
      dirX,
      dirY,
      this.enemies,
      this.projectiles,
      this.stains,
      this.handleEat,
      bossLoss,
      isHead ? 1.45 : isLaser ? 1.05 : 1.15
    );
  }

  private handleProjectileHitEnemy(
    enemyIdx: number,
    dirX: number,
    dirY: number,
    killed: boolean
  ): void {
    const ex = killed ? this.enemies.x[enemyIdx] : this.enemies.x[enemyIdx];
    const ey = killed ? this.enemies.y[enemyIdx] : this.enemies.y[enemyIdx];
    const baseAng = Math.atan2(dirY, dirX);
    const count = killed ? 10 : 4;
    for (let k = 0; k < count; k++) {
      const a = baseAng + (k / count - 0.5) * 1.9;
      const spd = killed ? 22 + (k & 3) * 10 : 14 + (k & 1) * 12;
      this.creature.particles.spawn(
        ex,
        ey,
        Math.cos(a) * spd,
        Math.sin(a) * spd,
        killed ? 0.34 : 0.2,
        killed && k < 3 ? 1.45 : 0.95
      );
    }

    if (killed) {
      this.director.registerKill(1);
      this.creature.pulses.spawn(ex, ey, 4, 24);
      this.mutationFx.onEnemyKilled(this.creature.seekerLarvaeRank, ex, ey);
      this.handleEat(getEnemyXpReward(this.enemies.kind[enemyIdx]));
    }

    if (this.creature.chainBoltRank > 0) {
      this.mutationFx.triggerChainFromEnemy(
        this.creature.chainBoltRank,
        enemyIdx,
        ex,
        ey,
        this.enemies,
        this.boss,
        this.creature,
        this.stains,
        this.handleMutationKill,
        this.handleBossDefeat
      );
    }
  }

  private processPendingCoreBlasts(): void {
    const enemies = this.enemies;
    const count = enemies.pendingBlastCount;
    if (count === 0) return;

    const c = this.creature;
    const blastR = 64;
    const blastRSq = blastR * blastR;

    for (let b = 0; b < count; b++) {
      const bx = enemies.pendingBlastX[b];
      const by = enemies.pendingBlastY[b];
      gameAudio.playCoreExplosion();

      // Rastro dramático de explosión en el suelo hueso
      this.stains.spawn(bx, by, 0, 0, 19.5, STAIN_BLAST);
      c.pulses.spawn(bx, by, 6, 58);
      c.shake = Math.max(c.shake, 0.72);

      // Salpicadura radial de partículas de tinta
      for (let k = 0; k < 18; k++) {
        const a = (k / 18) * Math.PI * 2 + ((b + k) & 1) * 0.16;
        const spd = 28 + (k % 4) * 16;
        c.particles.spawn(
          bx,
          by,
          Math.cos(a) * spd,
          Math.sin(a) * spd,
          0.32 + (k % 3) * 0.08,
          k < 6 ? 1.55 : 1.05
        );
      }

      // Empujón fuerte al jugador si está dentro del radio del pulso
      const pdx = c.x - bx;
      const pdy = c.y - by;
      const pd2 = pdx * pdx + pdy * pdy;
      if (pd2 < blastRSq) {
        const pd = Math.sqrt(Math.max(pd2, 0.01));
        const falloff = 1 - pd / blastR;
        const push = 165 + falloff * 145;
        c.vx += (pdx / pd) * push;
        c.vy += (pdy / pd) * push;
      }

      // Empuja también a los garabatos cercanos para abrir el espacio
      for (let e = 0; e < enemies.capacity; e++) {
        if (enemies.active[e] === 0 || enemies.state[e] === 1) continue;
        const edx = enemies.x[e] - bx;
        const edy = enemies.y[e] - by;
        const ed2 = edx * edx + edy * edy;
        if (ed2 < blastRSq && ed2 > 0.01) {
          const ed = Math.sqrt(ed2);
          const falloff = 1 - ed / blastR;
          const push = 120 + falloff * 130;
          enemies.vx[e] += (edx / ed) * push;
          enemies.vy[e] += (edy / ed) * push;
          enemies.hitCooldown[e] = Math.max(enemies.hitCooldown[e], 0.35);
        }
      }
    }

    enemies.pendingBlastCount = 0;
  }

  private emitHud(): void {
    const bossVisible =
      this.boss.state !== BOSS_DEFEATED &&
      (this.boss.proximity > 0.05 || this.boss.hp < this.boss.maxHp);
    const bossHp = Math.max(0, Math.round(this.boss.hp));
    const bossMaxHp = Math.max(1, Math.round(this.boss.maxHp));
    const bossHurt = this.boss.hurtFlash > 0.02;
    this.lastBossHudVisible = bossVisible;
    this.lastBossHudHp = bossHp;
    this.lastBossHudHurt = bossHurt;
    this.onHudChange({
      phase: this.phase,
      eaten: this.eaten,
      totalEaten: this.totalEaten,
      nextThreshold: this.nextThreshold,
      mutationRank: this.creature.mutationRank,
      grabRangeBonus: MUTATION_RANGE_BONUS,
      choices: this.currentChoices,
      mutationLevels: this.creature.getMutationLevels(),
      activeSlots: this.activeSlots.slice(),
      passiveSlots: this.passiveSlots.slice(),
      blotSeed: this.blotSeed,
      bossVisible,
      bossHp,
      bossMaxHp,
      bossHurt,
    });
  }

  private handleResize(): void {
    this.renderer.resize(this.container.clientWidth, this.container.clientHeight);
  }

  private handleVisibilityChange(): void {
    if (document.hidden) {
      this.paused = true;
      gameMusic.setPaused(true);
    } else {
      this.paused = false;
      this.lastTime = performance.now();
      gameMusic.setPaused(false);
    }
  }

  private loop(now: number): void {
    if (this.destroyed) return;
    this.rafId = requestAnimationFrame(this.loop);

    if (this.paused) return;

    let dt = (now - this.lastTime) * 0.001;
    const rawFrameMs = now - this.lastTime;
    this.lastTime = now;
    if (dt < 0) dt = 0;
    if (dt > MAX_DT) dt = MAX_DT;

    const tUpdate0 = performance.now();
    if (this.phase === 'PLAYING') {
      this.creature.update(
        dt,
        this.input,
        this.prey,
        this.enemies,
        this.projectiles,
        this.stains,
        this.handleEat,
        this.boss
      );
      this.projectiles.update(
        dt,
        this.enemies,
        this.stains,
        this.handleProjectileHitEnemy,
        this.creature.x,
        this.creature.y,
        this.creature.ringRadius
      );
      this.prey.update(
        dt,
        this.creature.x,
        this.creature.y,
        this.creature.ringRadius
      );
      this.director.update(dt, this.creature, this.boss, this.enemies.activeCount);
      this.enemies.hpScale = this.director.hpScale;
      this.enemies.copyHpScales(this.director.hpScalesByType);
      this.enemies.copySpawnWeights(this.director.spawnWeights);
      if (this.director.pendingEventKind !== 0) {
        this.enemies.spawnPatternEvent(
          this.director.pendingEventKind,
          this.director.pendingEventCount,
          this.director.pendingEventMask,
          this.creature.x,
          this.creature.y,
          this.creature.ringRadius,
          this.mutationFx
        );
        this.director.consumePendingEvent();
      }
      const bossQuiet = this.boss.deathSeqActive === 1 || this.boss.transcendPauseTimer > 0;
      this.enemies.update(
        dt,
        this.creature.x,
        this.creature.y,
        this.creature.ringRadius,
        this.director.allowedMask,
        bossQuiet ? 0 : this.director.minEnemies,
        bossQuiet ? 0 : this.director.maxEnemies,
        this.director.spawnInterval,
        bossQuiet ? 0 : this.director.burstSize,
        this.director.spawnPattern,
        this.director.tideSpeedMul,
        this.handleEnemyHitPlayer,
        this.creature.heading,
        this.creature.getEdibleRatio(),
        this.mutationFx
      );
      this.boss.update(
        dt,
        this.director.ambientEyeTarget,
        this.creature,
        this.enemies,
        this.prey,
        this.projectiles,
        this.stains,
        this.voidEyes,
        this.handleBossHitPlayer,
        this.handleBossDefeat,
        this.handleBossProjHit
      );
      this.mutationFx.update(
        dt,
        this.creature,
        this.enemies,
        this.boss,
        this.stains,
        this.handleMutationKill,
        this.handleBossDefeat,
        this.projectiles
      );
      if (this.bossHudCooldown > 0) this.bossHudCooldown -= dt;
      const bVis =
        this.boss.state !== BOSS_DEFEATED &&
        (this.boss.proximity > 0.05 || this.boss.hp < this.boss.maxHp);
      const bHp = Math.max(0, Math.round(this.boss.hp));
      const bHurt = this.boss.hurtFlash > 0.02;
      if (
        bVis !== this.lastBossHudVisible ||
        (bHp !== this.lastBossHudHp && (this.bossHudCooldown <= 0 || bHp === 0)) ||
        (bHurt !== this.lastBossHudHurt && (bHurt || this.bossHudCooldown <= 0))
      ) {
        this.bossHudCooldown = 0.08;
        this.emitHud();
      }
      this.voidEyes.update(
        dt,
        this.creature.x,
        this.creature.y,
        this.creature.camX,
        this.creature.camY,
        this.creature.ringRadius,
        this.renderer.halfW,
        this.renderer.halfH
      );
      this.processPendingCoreBlasts();

      if (this.creature.targetRingRadius <= LIGHT_RING_MIN + 0.5) {
        this.input.reset();
        this.phase = 'GAME_OVER';
        this.emitHud();
      }
    }
    const bossAlive = this.boss.state !== BOSS_DEFEATED;
    const bossMusicMode = !bossAlive
      ? 'none'
      : this.boss.proximity > 0.42 || this.boss.hp < this.boss.maxHp
        ? 'combat'
        : this.boss.proximity > 0.08
          ? 'omen'
          : 'none';
    gameMusic.update(
      dt,
      this.phase,
      bossMusicMode,
      this.creature.ringRadius,
      this.boss.deathSeqActive === 1 || this.boss.transcendPauseTimer > 0
    );
    const updateMs = performance.now() - tUpdate0;

    const tRender0 = performance.now();
    this.renderer.render(
      this.creature,
      this.prey,
      this.enemies,
      this.projectiles,
      this.stains,
      this.voidEyes,
      this.boss,
      this.input,
      this.mutationFx
    );
    const renderMs = performance.now() - tRender0;

    const prof = this.profiler;
    prof.lastLightMs = this.renderer.lastLightMs;
    prof.lastEntitiesMs = this.renderer.lastEntitiesMs;
    prof.lastCreatureMs = this.renderer.lastCreatureMs;
    prof.lastUploadMs = this.renderer.lastUploadMs;
    prof.lastGlMs = this.renderer.lastGlMs;
    prof.lastDrawCalls = this.renderer.lastDrawCalls;
    prof.lastTriangles = this.renderer.lastTriangles;
    prof.lastTriMut = this.renderer.lastTriMut;
    prof.lastTriFx = this.renderer.lastTriFx;
    prof.lastTriRim = this.renderer.lastTriRim;
    prof.lastTriMask = this.renderer.lastTriMask;
    prof.lastTriPrey = this.renderer.lastTriPrey;
    prof.lastTriEyes = this.renderer.lastTriEyes;
    prof.lastTriBoss = this.renderer.lastTriBoss;
    prof.gpuBufW = this.renderer.gpuBufW;
    prof.gpuBufH = this.renderer.gpuBufH;
    prof.bufW = this.renderer.bufW;
    prof.bufH = this.renderer.bufH;
    prof.scale = this.renderer.scale;
    prof.viewportW = this.renderer.viewportW;
    prof.viewportH = this.renderer.viewportH;
    prof.enemiesActive = this.enemies.activeCount;
    prof.enemiesDrawn = this.renderer.enemiesDrawn;
    prof.enemiesCulled = this.renderer.enemiesCulled;
    prof.stainsDrawn = this.renderer.stainsDrawn;
    prof.stainsCulled = this.renderer.stainsCulled;
    prof.tempRingsActive = this.renderer.tempRingsActive;
    prof.bossVisibleOnScreen = this.renderer.bossVisibleOnScreen;
    let projAct = 0;
    const pArr = this.projectiles.active;
    for (let i = 0; i < pArr.length; i++) projAct += pArr[i];
    prof.projActive = projAct;
    prof.projDrawn = this.renderer.projDrawn;
    prof.voidEyesActive = this.voidEyes.activeCount;
    let partAct = 0;
    const ptArr = this.creature.particles.active;
    for (let i = 0; i < ptArr.length; i++) partAct += ptArr[i];
    prof.particlesActive = partAct;
    prof.directorPhaseIdx = this.director.phase;
    prof.directorCycle = this.director.cycle;
    prof.directorElapsed = this.director.elapsed;
    prof.directorMinEnemies = this.director.minEnemies;
    prof.directorMaxEnemies = this.director.maxEnemies;
    prof.enemiesRecycled = this.enemies.recycledCount;
    prof.bossStateIdx = this.boss.state;
    prof.bossHp = this.boss.hp;
    prof.bossMaxHp = this.boss.maxHp;
    if (rawFrameMs > 0 && rawFrameMs < 500) {
      prof.recordFrame(rawFrameMs, updateMs, renderMs, this.phase === 'PLAYING');
    }
  }

  destroy(): void {
    this.destroyed = true;
    if (this.rafId !== 0) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    window.removeEventListener('resize', this.handleResize);
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    this.input.destroy();
    this.renderer.destroy();
    gameMusic.setPaused(true);
  }
}
