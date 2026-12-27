// Renderizador PixiJS v8 de alto rendimiento (GPU-first):
// - Suelo hueso + grano bloqueado al mundo (TilingSprite), aro de luz orgánico (máscara stencil GPU),
//   borde punteado 1-bit, manchas secas (atlas), ojos del vacío, presas, jefe y horda masiva (450+
//   enemigos y 320+ proyectiles en 1 atlas compartido).
// - Solo la criatura procedural metaball (+ patas IK, zarcillos Verlet y hasta 12 lenguas) usa un
//   sub-buffer compacto transparente 256x256 con scaleMode 'nearest'.

import {
  Application,
  CanvasSource,
  Container,
  Graphics,
  Mesh,
  MeshGeometry,
  Sprite,
  Texture,
  TilingSprite,
} from 'pixi.js';
import {
  ATLAS_BOIL_FRAMES,
  ATLAS_WORM_MID_COL,
  ATLAS_WORM_TAIL_COL,
  DEATH_FRAMES,
  GameAtlas,
  PROJ_FRAMES,
} from './atlas';
import {
  BOSS_ACTIVE,
  BOSS_HEAD_RADIUS,
  BOSS_LASER_FADE,
  BOSS_LASER_FIRE,
  BOSS_LASER_TELEGRAPH,
  BOSS_MAX_LASERS,
  BOSS_PATROL,
  getBossSegRadius,
  isBossWeakSpotSeg,
  ScarWormBoss,
} from './boss';
import {
  BOSS_SEGMENTS,
  BOSS_SEG_SPACING,
  COL_BONE_GRAIN,
  COL_BONE_RESIDUE,
  COL_INK,
  COL_WORM_WHITE,
  DEATH_POOL_SIZE,
  EAT_POOL_SIZE,
  ENEMY_POOL_SIZE,
  GRID_SIZE,
  LEG_COUNT,
  LIGHT_RING_RADIUS,
  LOBE_COUNT,
  PROJECTILE_POOL_SIZE,
  RING_LUT_SIZE,
  STAIN_POOL_SIZE,
  TENDRIL_NODES,
} from './constants';
import { Creature } from './creature';
import {
  ENEMY_SCRIB_WORM,
  EnemyPool,
  PreyPool,
  ProjectilePool,
  STAIN_DRAG,
  STAIN_SPLATTER,
  StainPool,
  VoidEyePool,
} from './entities';
import {
  BOSS_HEAD_BASE_R,
  BOSS_RIBBON_BODY_V_HALF,
  BOSS_RIBBON_TILE_WORLD_LEN,
  BossAtlas,
} from './bossAtlas';
import { FloorAtlas, STAIN_REF_RADIUS } from './floorAtlas';
import {
  CHAIN_ARC_POOL_SIZE,
  LARVA_POOL_SIZE,
  LIGHT_RING_POOL_SIZE,
  MAW_POOL_SIZE,
  MAX_ECHOES,
  NEURAL_POOL_SIZE,
  RIB_POOL_SIZE,
  SAW_RADIUS_TABLE,
  SHADOW_PULSE_RADIUS_TABLE,
  SHADOW_WAVE_POOL_SIZE,
  VORTEX_POOL_SIZE,
  type MutationFxPool,
} from './mutationFx';
import { DisfigurePostFilter } from './postFilter';
import { TouchInput } from './touchInput';

// Colores hexadecimales equivalentes a la paleta monocromática (piedra oscura agrietada + coloso blanco píxel duro)
const HEX_INK = 0x040405;
const HEX_BONE = 0xeae5dc;
const HEX_BONE_GRAIN = 0x58544f;
const HEX_BONE_RESIDUE = 0x4a4642;
const HEX_TRENCH_DARK = 0x3b3834;
const HEX_RIM_STIPPLE = 0xc8c2b6;
const HEX_WORM_WHITE = 0xfaf7f4;
const HEX_INK_RED = 0x861a1e;
const GLOW_TEX_SIZE = 32;

const HERO_BUF_SIZE = 256;
const HERO_BUF_HALF = HERO_BUF_SIZE * 0.5;
const ECHO_BUF_SIZE = 64;
const ECHO_BUF_HALF = ECHO_BUF_SIZE * 0.5;
const WORM_EXTRA_POOL_SIZE = 220;
const RING_MASK_VERTS = 64;
const TEMP_RING_VERTS = 24;
const BONE_TILE_SPAN = 1152;
const BOSS_MESH_NODES = BOSS_SEGMENTS + 1;
const BOSS_NECK_OFFSET = 46;
const BOSS_TAIL_CAP_LEN = 28;

function hash2i(x: number, y: number): number {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = ((h ^ (h >>> 13)) * 1274126177) | 0;
  return (h ^ (h >>> 16)) >>> 0;
}

export class GameRenderer {
  app: Application | null = null;
  bufW = GRID_SIZE;
  bufH = GRID_SIZE;
  halfW = GRID_SIZE * 0.5;
  halfH = GRID_SIZE * 0.5;
  scale = 1;
  private baseScale = 1;
  viewportW = 0;
  viewportH = 0;

  // Métricas ligeras del último frame (cero GC)
  lastLightMs = 0;
  lastEntitiesMs = 0;
  lastCreatureMs = 0;
  lastUploadMs = 0;
  lastGlMs = 0;
  lastDrawCalls = 0;
  lastTriangles = 0;
  lastTriMut = 0;
  lastTriFx = 0;
  lastTriRim = 0;
  lastTriMask = 0;
  lastTriPrey = 0;
  lastTriEyes = 0;
  lastTriBoss = 0;
  gpuBufW = 0;
  gpuBufH = 0;
  stainsDrawn = 0;
  stainsCulled = 0;
  enemiesDrawn = 0;
  enemiesCulled = 0;
  projDrawn = 0;
  tempRingsActive = 0;
  bossVisibleOnScreen = false;

  // Toggles A/B del profiler para aislar costos en GPU sin afectar lógica de juego
  dbgShowPost = true;
  dbgShowTempRings = true;
  dbgShowStains = true;
  dbgShowBoss = true;
  dbgShowMutFx = true;
  dbgShowFloorFx = true;
  private glDrawCalls = 0;
  private glTriangles = 0;
  private instGlCounters = false;
  private fieldDirtyMinX = 0;
  private fieldDirtyMaxX = HERO_BUF_SIZE - 1;
  private fieldDirtyMinY = 0;
  private fieldDirtyMaxY = HERO_BUF_SIZE - 1;

  // Sub-buffer compacto transparente SOLO para la criatura procedural + lenguas
  private heroCanvas: HTMLCanvasElement;
  private heroCtx: CanvasRenderingContext2D;
  private heroImageData: ImageData;
  private pixels: Uint32Array;
  private field: Float32Array;

  // LUT y polígonos preasignados para el aro de luz dinámico (cero GC)
  private ringLut: Float32Array;
  private ringPoly: number[];
  private tempRingPolys: number[][];

  // Capas GPU en PixiJS v8
  private floorAtlas: FloorAtlas | null = null;
  private atlas: GameAtlas | null = null;
  private voidEyesGfx: Graphics | null = null;
  private rimStippleGfx: Graphics | null = null;
  private lightMaskGfx: Graphics | null = null;
  private litWorldContainer: Container | null = null;
  private boneGrainTile: TilingSprite | null = null;
  private stainsLayer: Container | null = null;
  private stainSprites: Sprite[] = [];
  private fxGfx: Graphics | null = null;
  private bossAtlas: BossAtlas | null = null;
  private bossFloorGfx: Graphics | null = null;
  private bossLayer: Container | null = null;
  private bossBodyMesh: Mesh<MeshGeometry> | null = null;
  private bossMeshGeom: MeshGeometry | null = null;
  private bossMeshPositions: Float32Array = new Float32Array(BOSS_MESH_NODES * 4);
  private bossSpineX: Float32Array = new Float32Array(BOSS_MESH_NODES);
  private bossSpineY: Float32Array = new Float32Array(BOSS_MESH_NODES);
  private bossSpineR: Float32Array = new Float32Array(BOSS_MESH_NODES);
  private bossHeadSprite: Sprite | null = null;
  private bossEyeSprite: Sprite | null = null;
  private bossAttacksGfx: Graphics | null = null;
  private bossAttacksHadContent = false;
  private mutationFxGfx: Graphics | null = null;
  private mutationFxHadContent = false;
  private boltNodesX = new Float32Array(36);
  private boltNodesY = new Float32Array(36);
  private hordeLayer: Container | null = null;
  private projGlowLayer: Container | null = null;
  private projGlowSprites: Sprite[] = [];
  private brightProjGlowLayer: Container | null = null;
  private brightProjGlowSprites: Sprite[] = [];
  private brightProjLayer: Container | null = null;
  private brightProjSprites: Sprite[] = [];
  private enemySprites: Sprite[] = [];
  private wormExtraSprites: Sprite[] = [];
  private deathSprites: Sprite[] = [];
  private projSprites: Sprite[] = [];
  private glowSource: CanvasSource | null = null;
  private glowTexture: Texture | null = null;
  private ringShadeSource: CanvasSource | null = null;
  private ringShadeTexture: Texture | null = null;
  private ringShadeSprite: Sprite | null = null;
  private postFilter: DisfigurePostFilter | null = null;
  private preyGfx: Graphics | null = null;
  private heroSource: CanvasSource | null = null;
  private heroSprite: Sprite | null = null;
  private echoCanvas: HTMLCanvasElement;
  private echoCtx: CanvasRenderingContext2D;
  private echoImageData: ImageData;
  private echoPixels: Uint32Array;
  private echoSource: CanvasSource | null = null;
  private echoTexture: Texture | null = null;
  private echoWhiteCanvas: HTMLCanvasElement;
  private echoWhiteCtx: CanvasRenderingContext2D;
  private echoWhiteImageData: ImageData;
  private echoWhitePixels: Uint32Array;
  private echoWhiteSource: CanvasSource | null = null;
  private echoWhiteTexture: Texture | null = null;
  private echoSprites: Sprite[] = [];
  private flashGfx: Graphics | null = null;
  private touchAnchorGfx: Graphics | null = null;
  private touchThumbGfx: Graphics | null = null;

  constructor() {
    this.heroCanvas = document.createElement('canvas');
    this.heroCanvas.width = HERO_BUF_SIZE;
    this.heroCanvas.height = HERO_BUF_SIZE;
    const hCtx = this.heroCanvas.getContext('2d', { alpha: true });
    if (!hCtx) {
      throw new Error('No se pudo inicializar el buffer de la criatura.');
    }
    this.heroCtx = hCtx;
    this.heroImageData = hCtx.createImageData(HERO_BUF_SIZE, HERO_BUF_SIZE);
    this.pixels = new Uint32Array(this.heroImageData.data.buffer);
    this.field = new Float32Array(HERO_BUF_SIZE * HERO_BUF_SIZE);
    this.ringLut = new Float32Array(RING_LUT_SIZE);
    this.ringPoly = new Array<number>(RING_MASK_VERTS * 2).fill(0);
    this.tempRingPolys = Array.from(
      { length: LIGHT_RING_POOL_SIZE },
      () => new Array<number>(TEMP_RING_VERTS * 2).fill(0)
    );

    // Buffers compactos 64x64 para el Eco gemelo (clon exacto de Umbra + silueta blanca de destello)
    this.echoCanvas = document.createElement('canvas');
    this.echoCanvas.width = ECHO_BUF_SIZE;
    this.echoCanvas.height = ECHO_BUF_SIZE;
    const eCtx = this.echoCanvas.getContext('2d', { alpha: true });
    if (!eCtx) throw new Error('No se pudo inicializar el buffer de eco gemelo.');
    this.echoCtx = eCtx;
    this.echoImageData = eCtx.createImageData(ECHO_BUF_SIZE, ECHO_BUF_SIZE);
    this.echoPixels = new Uint32Array(this.echoImageData.data.buffer);

    this.echoWhiteCanvas = document.createElement('canvas');
    this.echoWhiteCanvas.width = ECHO_BUF_SIZE;
    this.echoWhiteCanvas.height = ECHO_BUF_SIZE;
    const ewCtx = this.echoWhiteCanvas.getContext('2d', { alpha: true });
    if (!ewCtx) throw new Error('No se pudo inicializar el buffer blanco de eco gemelo.');
    this.echoWhiteCtx = ewCtx;
    this.echoWhiteImageData = ewCtx.createImageData(ECHO_BUF_SIZE, ECHO_BUF_SIZE);
    this.echoWhitePixels = new Uint32Array(this.echoWhiteImageData.data.buffer);
  }

  async init(container: HTMLElement): Promise<void> {
    const app = new Application();
    await app.init({
      background: '#060607',
      antialias: false,
      resolution: Math.min(window.devicePixelRatio || 1, 1.25),
      autoDensity: true,
      autoStart: false,
      resizeTo: container,
      preference: 'webgl',
    });
    app.ticker.stop();

    app.canvas.style.width = '100%';
    app.canvas.style.height = '100%';
    app.canvas.style.touchAction = 'none';
    container.appendChild(app.canvas);
    this.app = app;

    // Instrumentación mínima de draw calls / triángulos WebGL (cero GC por frame)
    const rAny = app.renderer as unknown as {
      gl?: WebGLRenderingContext | WebGL2RenderingContext;
    };
    const gl = rAny.gl;
    if (gl && !this.instGlCounters) {
      this.instGlCounters = true;
      const origDrawElements = gl.drawElements.bind(gl);
      gl.drawElements = (mode: number, count: number, type: number, offset: number) => {
        this.glDrawCalls++;
        if (mode === 4) this.glTriangles += (count / 3) | 0;
        origDrawElements(mode, count, type, offset);
      };
      const origDrawArrays = gl.drawArrays.bind(gl);
      gl.drawArrays = (mode: number, first: number, count: number) => {
        this.glDrawCalls++;
        if (mode === 4) this.glTriangles += (count / 3) | 0;
        origDrawArrays(mode, first, count);
      };
      if ('drawElementsInstanced' in gl) {
        const gl2 = gl as WebGL2RenderingContext;
        const origDrawElInst = gl2.drawElementsInstanced.bind(gl2);
        gl2.drawElementsInstanced = (
          mode: number,
          count: number,
          type: number,
          offset: number,
          instanceCount: number
        ) => {
          this.glDrawCalls++;
          if (mode === 4) this.glTriangles += ((count / 3) | 0) * instanceCount;
          origDrawElInst(mode, count, type, offset, instanceCount);
        };
      }
      if ('drawArraysInstanced' in gl) {
        const gl2 = gl as WebGL2RenderingContext;
        const origDrawArrInst = gl2.drawArraysInstanced.bind(gl2);
        gl2.drawArraysInstanced = (
          mode: number,
          first: number,
          count: number,
          instanceCount: number
        ) => {
          this.glDrawCalls++;
          if (mode === 4) this.glTriangles += ((count / 3) | 0) * instanceCount;
          origDrawArrInst(mode, first, count, instanceCount);
        };
      }
    }

    // Atlas GPU: suelo/manchas + enemigos/proyectiles + textura radial de falso bloom (1 sola vez)
    const floorAtlas = new FloorAtlas();
    this.floorAtlas = floorAtlas;
    const atlas = new GameAtlas();
    this.atlas = atlas;
    const bossAtlas = new BossAtlas();
    this.bossAtlas = bossAtlas;

    // Halo radial píxel duro con tramado Bayer 4x4 (scaleMode 'nearest' — cero blur suave)
    const glowCanvas = document.createElement('canvas');
    glowCanvas.width = GLOW_TEX_SIZE;
    glowCanvas.height = GLOW_TEX_SIZE;
    const gCtx = glowCanvas.getContext('2d');
    if (gCtx) {
      const bayer4 = [
        0, 8, 2, 10,
        12, 4, 14, 6,
        3, 11, 1, 9,
        15, 7, 13, 5,
      ];
      const img = gCtx.createImageData(GLOW_TEX_SIZE, GLOW_TEX_SIZE);
      const px = new Uint32Array(img.data.buffer);
      const half = GLOW_TEX_SIZE * 0.5;
      for (let y = 0; y < GLOW_TEX_SIZE; y++) {
        for (let x = 0; x < GLOW_TEX_SIZE; x++) {
          const dx = (x + 0.5 - half) / half;
          const dy = (y + 0.5 - half) / half;
          const d = Math.sqrt(dx * dx + dy * dy);
          if (d >= 1.0) continue;
          const fall = Math.pow(1.0 - d, 1.85);
          const threshold = (bayer4[(y & 3) * 4 + (x & 3)] + 0.5) / 16.0;
          if (fall > threshold) {
            px[y * GLOW_TEX_SIZE + x] = 0xfff6fcff; // blanco hueso sólido en ABGR
          }
        }
      }
      gCtx.putImageData(img, 0, 0);
    }
    this.glowSource = new CanvasSource({
      resource: glowCanvas,
      scaleMode: 'nearest',
    });
    const glowTex = new Texture({ source: this.glowSource });
    this.glowTexture = glowTex;

    // 1. Ojos estéticos vigilando desde la oscuridad (detrás del aro de luz)
    const voidEyesGfx = new Graphics();
    app.stage.addChild(voidEyesGfx);
    this.voidEyesGfx = voidEyesGfx;

    // 2. Borde punteado 1-bit orgánico justo afuera del aro de luz
    const rimStippleGfx = new Graphics();
    app.stage.addChild(rimStippleGfx);
    this.rimStippleGfx = rimStippleGfx;

    // 3. Máscara stencil GPU dinámica para todo lo iluminado
    const lightMaskGfx = new Graphics();
    app.stage.addChild(lightMaskGfx);
    this.lightMaskGfx = lightMaskGfx;

    const litWorld = new Container();
    litWorld.mask = lightMaskGfx;
    app.stage.addChild(litWorld);
    this.litWorldContainer = litWorld;

    // 3a. Suelo hueso con grano sutil bloqueado al mundo (TilingSprite GPU)
    const boneGrainTile = new TilingSprite({
      texture: floorAtlas.grainTexture,
      width: BONE_TILE_SPAN,
      height: BONE_TILE_SPAN,
    });
    boneGrainTile.anchor.set(0.5, 0.5);
    litWorld.addChild(boneGrainTile);
    this.boneGrainTile = boneGrainTile;

    // 3a2. Degradado radial muy sutil dentro del aro de luz sólido (centro levemente más claro, borde un poco más hondo)
    const shadeSize = 128;
    const shadeCanvas = document.createElement('canvas');
    shadeCanvas.width = shadeSize;
    shadeCanvas.height = shadeSize;
    const sCtx = shadeCanvas.getContext('2d');
    if (sCtx) {
      const half = shadeSize * 0.5;
      sCtx.clearRect(0, 0, shadeSize, shadeSize);
      const grad = sCtx.createRadialGradient(half, half, 0, half, half, half);
      grad.addColorStop(0.0, 'rgba(255, 252, 245, 0.14)');
      grad.addColorStop(0.32, 'rgba(255, 252, 245, 0.04)');
      grad.addColorStop(0.56, 'rgba(10, 10, 11, 0.06)');
      grad.addColorStop(0.78, 'rgba(8, 8, 9, 0.22)');
      grad.addColorStop(0.88, 'rgba(6, 6, 7, 0.26)');
      grad.addColorStop(0.95, 'rgba(6, 6, 7, 0.08)');
      grad.addColorStop(1.0, 'rgba(6, 6, 7, 0.0)');
      sCtx.fillStyle = grad;
      sCtx.fillRect(0, 0, shadeSize, shadeSize);
    }
    this.ringShadeSource = new CanvasSource({
      resource: shadeCanvas,
      scaleMode: 'linear',
    });
    const ringShadeTex = new Texture({ source: this.ringShadeSource });
    this.ringShadeTexture = ringShadeTex;
    const ringShadeSprite = new Sprite(ringShadeTex);
    ringShadeSprite.anchor.set(0.5, 0.5);
    ringShadeSprite.position.set(0, 0);
    litWorld.addChild(ringShadeSprite);
    this.ringShadeSprite = ringShadeSprite;

    // 3b. Piscina de manchas secas en GPU (160 sprites)
    const stainsLayer = new Container();
    litWorld.addChild(stainsLayer);
    this.stainsLayer = stainsLayer;
    const defaultStainTex = floorAtlas.getStainTexture(0, 0);
    this.stainSprites = new Array<Sprite>(STAIN_POOL_SIZE);
    for (let i = 0; i < STAIN_POOL_SIZE; i++) {
      const ss = new Sprite(defaultStainTex);
      ss.anchor.set(0.5, 0.5);
      ss.visible = false;
      stainsLayer.addChild(ss);
      this.stainSprites[i] = ss;
    }

    // 3c. Ondas de pulso y huellas sutiles en GPU
    const fxGfx = new Graphics();
    litWorld.addChild(fxGfx);
    this.fxGfx = fxGfx;

    // 3d. Surco circular y sombra del coloso en el suelo (dentro del aro de luz)
    const bossFloorGfx = new Graphics();
    litWorld.addChild(bossFloorGfx);
    this.bossFloorGfx = bossFloorGfx;

    // 3e. Horda masiva y proyectiles rebotando (1 atlas compartido en GPU) + falso bloom aditivo en balas
    const projGlowLayer = new Container();
    litWorld.addChild(projGlowLayer);
    this.projGlowLayer = projGlowLayer;

    this.projGlowSprites = new Array<Sprite>(PROJECTILE_POOL_SIZE);
    for (let i = 0; i < PROJECTILE_POOL_SIZE; i++) {
      const pg = new Sprite(glowTex);
      pg.anchor.set(0.5, 0.5);
      pg.blendMode = 'add';
      pg.visible = false;
      projGlowLayer.addChild(pg);
      this.projGlowSprites[i] = pg;
    }

    const hordeLayer = new Container();
    litWorld.addChild(hordeLayer);
    this.hordeLayer = hordeLayer;

    const defaultEnemyTex = atlas.getEnemyTexture(0, 0, 0);
    this.enemySprites = new Array<Sprite>(ENEMY_POOL_SIZE);
    for (let i = 0; i < ENEMY_POOL_SIZE; i++) {
      const es = new Sprite(defaultEnemyTex);
      es.anchor.set(0.5, 0.5);
      es.visible = false;
      hordeLayer.addChild(es);
      this.enemySprites[i] = es;
    }

    const defaultSegTex = atlas.getEnemyTexture(ATLAS_WORM_MID_COL, 0, 0);
    this.wormExtraSprites = new Array<Sprite>(WORM_EXTRA_POOL_SIZE);
    for (let i = 0; i < WORM_EXTRA_POOL_SIZE; i++) {
      const ws = new Sprite(defaultSegTex);
      ws.anchor.set(0.5, 0.5);
      ws.visible = false;
      hordeLayer.addChild(ws);
      this.wormExtraSprites[i] = ws;
    }

    const defaultDeathTex = atlas.getDeathTexture(0, 0);
    this.deathSprites = new Array<Sprite>(DEATH_POOL_SIZE);
    for (let i = 0; i < DEATH_POOL_SIZE; i++) {
      const ds = new Sprite(defaultDeathTex);
      ds.anchor.set(0.5, 0.5);
      ds.visible = false;
      hordeLayer.addChild(ds);
      this.deathSprites[i] = ds;
    }

    const defaultProjTex = atlas.getProjectileTexture(false, 0);
    this.projSprites = new Array<Sprite>(PROJECTILE_POOL_SIZE);
    for (let i = 0; i < PROJECTILE_POOL_SIZE; i++) {
      const ps = new Sprite(defaultProjTex);
      ps.anchor.set(0.58, 0.5);
      ps.visible = false;
      hordeLayer.addChild(ps);
      this.projSprites[i] = ps;
    }

    // 3f. Disparos blancos emisivos y sus halos POR ENCIMA del aro negro (sin máscara)
    const brightProjGlowLayer = new Container();
    app.stage.addChild(brightProjGlowLayer);
    this.brightProjGlowLayer = brightProjGlowLayer;

    this.brightProjGlowSprites = new Array<Sprite>(PROJECTILE_POOL_SIZE);
    for (let i = 0; i < PROJECTILE_POOL_SIZE; i++) {
      const bpg = new Sprite(glowTex);
      bpg.anchor.set(0.5, 0.5);
      bpg.blendMode = 'add';
      bpg.visible = false;
      brightProjGlowLayer.addChild(bpg);
      this.brightProjGlowSprites[i] = bpg;
    }

    const brightProjLayer = new Container();
    app.stage.addChild(brightProjLayer);
    this.brightProjLayer = brightProjLayer;

    const defaultWhiteProjTex = atlas.getProjectileTexture(false, 0, true);
    this.brightProjSprites = new Array<Sprite>(PROJECTILE_POOL_SIZE);
    for (let i = 0; i < PROJECTILE_POOL_SIZE; i++) {
      const bps = new Sprite(defaultWhiteProjTex);
      bps.anchor.set(0.58, 0.5);
      bps.visible = false;
      brightProjLayer.addChild(bps);
      this.brightProjSprites[i] = bps;
    }

    // 4. Presas luminosas (visibles en oscuridad y dentro de la luz)
    const preyGfx = new Graphics();
    app.stage.addChild(preyGfx);
    this.preyGfx = preyGfx;

    // 4b. Coloso blanco perimetral: 1 sola Mesh GPU continua + iris móvil detrás + cabeza al frente
    const bossLayer = new Container();
    bossLayer.visible = false;
    app.stage.addChild(bossLayer);
    this.bossLayer = bossLayer;

    const uvs = new Float32Array(BOSS_MESH_NODES * 4);
    const indices = new Uint32Array((BOSS_MESH_NODES - 1) * 6);
    let accumDist = 0;
    for (let m = 0; m < BOSS_MESH_NODES; m++) {
      if (m === 1) accumDist += Math.max(8, BOSS_SEG_SPACING - BOSS_NECK_OFFSET);
      else if (m === BOSS_MESH_NODES - 1) accumDist += BOSS_TAIL_CAP_LEN;
      else if (m > 1) accumDist += BOSS_SEG_SPACING;
      const u = accumDist / BOSS_RIBBON_TILE_WORLD_LEN;
      uvs[m * 4] = u;
      uvs[m * 4 + 1] = 0;
      uvs[m * 4 + 2] = u;
      uvs[m * 4 + 3] = 1;
      if (m < BOSS_MESH_NODES - 1) {
        const v0 = m * 2;
        const ii = m * 6;
        indices[ii] = v0;
        indices[ii + 1] = v0 + 1;
        indices[ii + 2] = v0 + 2;
        indices[ii + 3] = v0 + 1;
        indices[ii + 4] = v0 + 3;
        indices[ii + 5] = v0 + 2;
      }
    }
    const bossMeshGeom = new MeshGeometry({
      positions: this.bossMeshPositions,
      uvs,
      indices,
    });
    const bossBodyMesh = new Mesh({
      geometry: bossMeshGeom,
      texture: bossAtlas.bodyRibbonTexture,
    });
    this.bossMeshGeom = bossMeshGeom;
    this.bossBodyMesh = bossBodyMesh;
    bossLayer.addChild(bossBodyMesh);

    const bossEyeSprite = new Sprite(bossAtlas.eyeSlitTexture);
    bossEyeSprite.anchor.set(0.5, 0.5);
    bossEyeSprite.visible = false;
    this.bossEyeSprite = bossEyeSprite;
    bossLayer.addChild(bossEyeSprite);

    const bossHeadSprite = new Sprite(bossAtlas.headTexture);
    bossHeadSprite.anchor.set(0.5, 0.5);
    bossHeadSprite.visible = false;
    this.bossHeadSprite = bossHeadSprite;
    bossLayer.addChild(bossHeadSprite);

    // 4c. Ataques perimetrales del coloso (láseres telegrafiados de ramas + disparos blancos)
    const bossAttacksGfx = new Graphics();
    app.stage.addChild(bossAttacksGfx);
    this.bossAttacksGfx = bossAttacksGfx;

    // 4d. Efectos de mutaciones del Lote 1 (Rayo negro, Descarga neural, Pulso de sombra)
    const mutationFxGfx = new Graphics();
    app.stage.addChild(mutationFxGfx);
    this.mutationFxGfx = mutationFxGfx;

    // 4e. Clones de Eco gemelo (debajo de Umbra, usando exactamente su silueta en píxel duro)
    this.echoSource = new CanvasSource({
      resource: this.echoCanvas,
      scaleMode: 'nearest',
    });
    const echoTex = new Texture({ source: this.echoSource });
    this.echoTexture = echoTex;

    this.echoWhiteSource = new CanvasSource({
      resource: this.echoWhiteCanvas,
      scaleMode: 'nearest',
    });
    const echoWhiteTex = new Texture({ source: this.echoWhiteSource });
    this.echoWhiteTexture = echoWhiteTex;

    this.echoSprites = new Array<Sprite>(MAX_ECHOES);
    for (let i = 0; i < MAX_ECHOES; i++) {
      const es = new Sprite(echoTex);
      es.anchor.set(0.5, 0.5);
      es.visible = false;
      app.stage.addChild(es);
      this.echoSprites[i] = es;
    }

    // 5. Capa compacta superior para la criatura procedural metaball + patas IK + lenguas
    this.heroSource = new CanvasSource({
      resource: this.heroCanvas,
      scaleMode: 'nearest',
    });
    const heroTex = new Texture({ source: this.heroSource });
    const heroSprite = new Sprite(heroTex);
    heroSprite.anchor.set(0.5, 0.5);
    app.stage.addChild(heroSprite);
    this.heroSprite = heroSprite;

    // 6. Destello rojo tinta GPU (1 rectángulo)
    const flashGfx = new Graphics();
    flashGfx.rect(0, 0, 1, 1).fill(HEX_INK_RED);
    flashGfx.visible = false;
    app.stage.addChild(flashGfx);
    this.flashGfx = flashGfx;

    // 7. Indicador táctil minimalista
    const anchorGfx = new Graphics();
    anchorGfx.circle(0, 0, 26).stroke({ width: 1.5, color: HEX_BONE, alpha: 0.22 });
    anchorGfx.visible = false;
    app.stage.addChild(anchorGfx);
    this.touchAnchorGfx = anchorGfx;

    const thumbGfx = new Graphics();
    thumbGfx.circle(0, 0, 8).fill({ color: HEX_BONE, alpha: 0.42 });
    thumbGfx.visible = false;
    app.stage.addChild(thumbGfx);
    this.touchThumbGfx = thumbGfx;

    // 8. Filtro único ultraligero de pantalla completa (aberración cromática en bordes, scanlines, grano, glitch en golpes)
    const postFilter = new DisfigurePostFilter();
    postFilter.resolution = app.renderer.resolution;
    this.postFilter = postFilter;
    app.stage.filterArea = app.screen;
    app.stage.filters = [postFilter];

    this.resize(container.clientWidth, container.clientHeight);
  }

  resize(width: number, height: number): void {
    if (width <= 0 || height <= 0) return;

    const minSide = Math.min(width, height);
    const ringDiameter = (LIGHT_RING_RADIUS + 4) * 2;
    const baseScale = Math.max(1.0, (minSide * 0.88) / ringDiameter);

    this.viewportW = Math.round(width);
    this.viewportH = Math.round(height);
    this.baseScale = baseScale;
    this.scale = baseScale;
    this.updateLogicalBounds(baseScale);

    const cx = width * 0.5;
    const cy = height * 0.5;

    this.voidEyesGfx?.position.set(cx, cy);
    this.rimStippleGfx?.position.set(cx, cy);
    this.lightMaskGfx?.position.set(cx, cy);
    this.litWorldContainer?.position.set(cx, cy);
    this.brightProjGlowLayer?.position.set(cx, cy);
    this.brightProjLayer?.position.set(cx, cy);
    this.preyGfx?.position.set(cx, cy);
    this.bossLayer?.position.set(cx, cy);
    this.bossAttacksGfx?.position.set(cx, cy);
    this.mutationFxGfx?.position.set(cx, cy);
    this.heroSprite?.position.set(cx, cy);

    this.applyScaleToLayers(baseScale);

    if (this.flashGfx) {
      this.flashGfx.scale.set(width, height);
    }
    if (this.app) {
      this.app.stage.filterArea = this.app.screen;
    }
  }

  private updateLogicalBounds(effScale: number): void {
    const safeScale = Math.max(0.25, effScale);
    this.bufW = Math.ceil(this.viewportW / safeScale);
    this.bufH = Math.ceil(this.viewportH / safeScale);
    this.halfW = this.bufW * 0.5;
    this.halfH = this.bufH * 0.5;
  }

  private applyScaleToLayers(effScale: number): void {
    this.voidEyesGfx?.scale.set(effScale, effScale);
    this.rimStippleGfx?.scale.set(effScale, effScale);
    this.lightMaskGfx?.scale.set(effScale, effScale);
    this.litWorldContainer?.scale.set(effScale, effScale);
    this.brightProjGlowLayer?.scale.set(effScale, effScale);
    this.brightProjLayer?.scale.set(effScale, effScale);
    this.preyGfx?.scale.set(effScale, effScale);
    this.bossLayer?.scale.set(effScale, effScale);
    this.bossAttacksGfx?.scale.set(effScale, effScale);
    this.mutationFxGfx?.scale.set(effScale, effScale);
    this.heroSprite?.scale.set(effScale, effScale);
  }

  render(
    creature: Creature,
    prey: PreyPool,
    enemies: EnemyPool,
    projectiles: ProjectilePool,
    stains: StainPool,
    voidEyes: VoidEyePool,
    boss: ScarWormBoss,
    input: TouchInput,
    mutationFx?: MutationFxPool
  ): void {
    const tRender0 = performance.now();

    // 1. Zoom dinámico suave aplicado en GPU a todas las capas PixiJS
    const effScale = this.baseScale * creature.cameraZoom;
    this.scale = effScale;
    this.updateLogicalBounds(effScale);
    this.applyScaleToLayers(effScale);

    const t = creature.time;
    const isBossConvulsing = boss.deathSeqActive === 1 && boss.deathBlastDone === 0;
    const shakeAmp = isBossConvulsing ? 3.2 : 2.5;
    const shakeX =
      creature.shake > 0
        ? (Math.sin(t * 78) + (isBossConvulsing ? Math.sin(t * 173) * 0.65 : 0)) * creature.shake * shakeAmp
        : 0;
    const shakeY =
      creature.shake > 0
        ? (Math.cos(t * 67) + (isBossConvulsing ? Math.cos(t * 191) * 0.65 : 0)) * creature.shake * shakeAmp
        : 0;
    const camX = creature.camX + shakeX;
    const camY = creature.camY + shakeY;

    // 2. LUT angular del aro de luz + máscara stencil orgánica GPU (64 vértices)
    const speedPulse = (creature.speed / 72) * 0.85;
    const baseR = creature.ringRadius + Math.sin(t * 1.9) * 0.85 + speedPulse;
    const ringLut = this.ringLut;
    const ringPoly = this.ringPoly;
    const twoPiOverLut = (Math.PI * 2) / RING_LUT_SIZE;
    for (let i = 0; i < RING_LUT_SIZE; i++) {
      const a = i * twoPiOverLut;
      const r =
        baseR +
        Math.sin(a * 3 + t * 1.35) * 0.95 +
        Math.cos(a * 5 - t * 1.1) * 0.6 +
        Math.sin(a * 9 + t * 0.8) * 0.35;
      ringLut[i] = r;
      if ((i & 1) === 0) {
        const vi = i;
        ringPoly[vi] = Math.round(Math.cos(a) * r);
        ringPoly[vi + 1] = Math.round(Math.sin(a) * r);
      }
    }

    if (this.lightMaskGfx) {
      const maskGfx = this.lightMaskGfx;
      maskGfx.clear();
      maskGfx.poly(ringPoly).fill(0xffffff);
      if (this.dbgShowTempRings && mutationFx && mutationFx.activeLightRingCount > 0) {
        const stepA = (Math.PI * 2) / TEMP_RING_VERTS;
        for (let i = 0; i < LIGHT_RING_POOL_SIZE; i++) {
          if (mutationFx.lightRingActive[i] === 0) continue;
          const r = mutationFx.lightRingRadius[i];
          if (r < 1.5) continue;
          const lx = mutationFx.lightRingX[i] - camX;
          const ly = mutationFx.lightRingY[i] - camY;
          if (
            Math.abs(lx) > this.halfW + r + 16 ||
            Math.abs(ly) > this.halfH + r + 16
          ) {
            continue;
          }
          const tempPoly = this.tempRingPolys[i];
          for (let v = 0; v < TEMP_RING_VERTS; v++) {
            const a = v * stepA;
            const wr =
              r +
              Math.sin(a * 3 + t * 2.1 + i * 1.7) * 0.75 +
              Math.cos(a * 5 - t * 1.5 + i) * 0.45;
            tempPoly[v * 2] = Math.round(lx + Math.cos(a) * wr);
            tempPoly[v * 2 + 1] = Math.round(ly + Math.sin(a) * wr);
          }
          maskGfx.poly(tempPoly).fill(0xffffff);
        }
      }
    }

    // 3. Borde punteado 1-bit orgánico afuera del corte de luz (y de aros temporales)
    this.drawRimStipple(t, camX, camY, mutationFx);

    // 4. Suelo hueso bloqueado al mundo (GPU TilingSprite) + degradado radial ajustado al aro
    if (this.boneGrainTile) {
      this.boneGrainTile.tilePosition.set(-camX, -camY);
    }
    if (this.ringShadeSprite) {
      const shadeScale = (baseR * 2.24) / 128;
      this.ringShadeSprite.scale.set(shadeScale, shadeScale);
    }

    // 5. Manchas secas (piscina de sprites GPU), ondas de pulso y huellas
    this.updateStainSprites(stains, camX, camY, baseR, mutationFx);
    this.drawFloorFx(creature, projectiles, camX, camY);

    const tAfterLight = performance.now();
    this.lastLightMs = tAfterLight - tRender0;

    // 6. Ojos del vacío, presas, jefe y horda masiva en GPU
    this.drawVoidEyes(voidEyes, creature.x, creature.y, camX, camY);
    this.drawPrey(prey, camX, camY, t, baseR);
    this.drawBoss(boss, creature.x, creature.y, camX, camY, t, baseR);
    this.updateHordeSprites(enemies, projectiles, camX, camY, t, baseR, creature.getEdibleRatio(), mutationFx);
    if (mutationFx) {
      this.drawMutationFx(mutationFx, creature, camX, camY, t);
    }

    const tAfterEntities = performance.now();
    this.lastEntitiesMs = tAfterEntities - tAfterLight;

    // 7. Sub-buffer compacto transparente (256x256) SOLO para la criatura metaball + lenguas
    const tBeforeHero = performance.now();
    const heroPixels = this.pixels;
    const field = this.field;
    const hBufW = HERO_BUF_SIZE;
    const hBufH = HERO_BUF_SIZE;
    heroPixels.fill(0);
    if (this.fieldDirtyMaxY >= this.fieldDirtyMinY && this.fieldDirtyMaxX >= this.fieldDirtyMinX) {
      const fMinX = this.fieldDirtyMinX;
      const fMaxX = this.fieldDirtyMaxX;
      for (let py = this.fieldDirtyMinY; py <= this.fieldDirtyMaxY; py++) {
        const row = py * hBufW;
        field.fill(0, row + fMinX, row + fMaxX + 1);
      }
    }
    this.fieldDirtyMinX = hBufW;
    this.fieldDirtyMinY = hBufH;
    this.fieldDirtyMaxX = -1;
    this.fieldDirtyMaxY = -1;

    const hOffX = creature.x - HERO_BUF_HALF;
    const hOffY = creature.y - HERO_BUF_HALF;
    this.heroSprite?.position.set(
      this.viewportW * 0.5 + (creature.x - camX) * effScale,
      this.viewportH * 0.5 + (creature.y - camY) * effScale
    );

    const cx = HERO_BUF_HALF;
    const cy = HERO_BUF_HALF;
    const breath = Math.sin(creature.breathPhase) * 0.45;
    const coreR = 7.4 + breath + creature.coreBulge * 2.7;

    this.stampMetaball(cx, cy, coreR, 1.38);

    const jawGrowth = creature.abyssalTonguesRank * 0.9;
    const headX =
      cx + Math.cos(creature.heading) * (2.6 + jawGrowth * 0.65 + creature.squash * 5.0) + creature.jawReachX;
    const headY =
      cy + Math.sin(creature.heading) * (2.6 + jawGrowth * 0.65 + creature.squash * 5.0) + creature.jawReachY;
    this.stampMetaball(
      headX,
      headY,
      5.2 + jawGrowth - creature.squash * 1.4 + creature.jawBulge * 2.5,
      1.05
    );

    const ax = creature.abdX - hOffX;
    const ay = creature.abdY - hOffY;
    this.stampMetaball(
      ax,
      ay,
      5.6 - creature.squash * 1.1 + creature.abdBulge * 2.8,
      1.18
    );

    for (let i = 0; i < LOBE_COUNT; i++) {
      this.stampMetaball(
        creature.lobeWorldX[i] - hOffX,
        creature.lobeWorldY[i] - hOffY,
        creature.lobeCurrR[i],
        0.72
      );
    }

    const activeSatCount = creature.getActiveSatelliteCount();
    const volleyBoost = Math.min(0.9, creature.mutationRank * 0.06);
    for (let i = 0; i < activeSatCount; i++) {
      const regrow = creature.satRegrow[i];
      if (regrow < 0.15) continue;
      const swell = regrow < 1 ? 1 - (1 - regrow) * (1 - regrow) : 1;
      const windupBoost = i === creature.windupSat ? 1 + creature.windupProg * (0.48 + volleyBoost) : 1;
      const sx = creature.satX[i] - hOffX;
      const sy = creature.satY[i] - hOffY;
      this.stampMetaball(
        sx,
        sy,
        creature.satR[i] * swell * windupBoost,
        0.92 * swell * windupBoost
      );
      if (i === creature.windupSat) {
        const mx = cx + (sx - cx) * 0.55;
        const my = cy + (sy - cy) * 0.55;
        this.stampMetaball(mx, my, 1.55 * (1 - creature.windupProg * 0.3), 0.78);
      }
    }

    const activeTendrils = creature.getActiveTendrilCount();
    for (let ti = 0; ti < activeTendrils; ti++) {
      const base = ti * TENDRIL_NODES;
      this.stampMetaball(
        creature.tendrilX[base + 1] - hOffX,
        creature.tendrilY[base + 1] - hOffY,
        2.5,
        0.82
      );
      this.stampMetaball(
        creature.tendrilX[base + 2] - hOffX,
        creature.tendrilY[base + 2] - hOffY,
        1.7,
        0.7
      );
    }

    for (let i = 0; i < LEG_COUNT; i++) {
      const lx0 = creature.legAnchorX[i] - hOffX;
      const ly0 = creature.legAnchorY[i] - hOffY;
      const lkx = creature.legKneeX[i] - hOffX;
      const lky = creature.legKneeY[i] - hOffY;
      this.stampMetaball(
        lx0 + (lkx - lx0) * 0.35,
        ly0 + (lky - ly0) * 0.35,
        2.25,
        0.85
      );
    }

    // Volcar metaball umbralizado en el buffer de la criatura
    const bodyCol =
      creature.hitFlash > 0 && ((t * 40) | 0) % 2 === 0 ? COL_BONE_RESIDUE : COL_INK;
    const bodyBound = 32;
    const minBX = Math.max(0, Math.floor(cx - bodyBound));
    const maxBX = Math.min(hBufW - 1, Math.ceil(cx + bodyBound));
    const minBY = Math.max(0, Math.floor(cy - bodyBound));
    const maxBY = Math.min(hBufH - 1, Math.ceil(cy + bodyBound));

    for (let py = minBY; py <= maxBY; py++) {
      const rowOffset = py * hBufW;
      for (let px = minBX; px <= maxBX; px++) {
        const idx = rowOffset + px;
        if (field[idx] >= 1.0) {
          heroPixels[idx] = bodyCol;
        }
      }
    }

    // Patas IK procedurales
    const legNeedleBonus = creature.spindleLegsRank * 0.25;
    for (let i = 0; i < LEG_COUNT; i++) {
      const x0 = creature.legAnchorX[i] - hOffX;
      const y0 = creature.legAnchorY[i] - hOffY;
      const x1 = creature.legKneeX[i] - hOffX;
      const y1 = creature.legKneeY[i] - hOffY;
      const x2 = creature.legFootX[i] - hOffX;
      const y2 = creature.legFootY[i] - hOffY - creature.legLift[i] * 2.4;

      this.drawTaperedLine(x0, y0, x1, y1, 2.2 + legNeedleBonus, 1.35 + legNeedleBonus);
      this.drawTaperedLine(x1, y1, x2, y2, 1.35 + legNeedleBonus, creature.spindleLegsRank > 0 ? 0.85 : 0.55);
      this.drawInkDisk(x1, y1, 1.25 + legNeedleBonus * 0.5);
      if (creature.spindleLegsRank > 0) {
        const fx = Math.round(x2);
        const fy = Math.round(y2);
        if (fx >= 0 && fx < hBufW && fy >= 0 && fy < hBufH) {
          heroPixels[fy * hBufW + fx] = COL_BONE_GRAIN;
        }
      }
    }

    // Zarcillos Verlet traseros
    const whipBonus = creature.barbedTendrilsRank * 0.32;
    for (let ti = 0; ti < activeTendrils; ti++) {
      const base = ti * TENDRIL_NODES;
      for (let n = 0; n < TENDRIL_NODES - 1; n++) {
        const x0 = creature.tendrilX[base + n] - hOffX;
        const y0 = creature.tendrilY[base + n] - hOffY;
        const x1 = creature.tendrilX[base + n + 1] - hOffX;
        const y1 = creature.tendrilY[base + n + 1] - hOffY;
        const r0 = (2.0 + whipBonus) * (1 - n / TENDRIL_NODES);
        const r1 = (2.0 + whipBonus) * (1 - (n + 1) / TENDRIL_NODES);
        this.drawTaperedLine(x0, y0, x1, y1, Math.max(0.45, r0), Math.max(0.35, r1));
      }
      if (creature.barbedTendrilsRank > 0) {
        const tx = creature.tendrilX[base + TENDRIL_NODES - 1] - hOffX;
        const ty = creature.tendrilY[base + TENDRIL_NODES - 1] - hOffY;
        this.drawInkDisk(tx, ty, 1.05 + creature.barbedTendrilsRank * 0.25);
        const ix = Math.round(tx);
        const iy = Math.round(ty);
        if (ix >= 0 && ix < hBufW && iy >= 0 && iy < hBufH) {
          heroPixels[iy * hBufW + ix] = COL_BONE_GRAIN;
        }
      }
    }

    // Espasmo sombrío: púas defensivas
    if (creature.frenzySpasmRank > 0) {
      const spikeCount = 3 + creature.frenzySpasmRank * 2;
      const spikeLen = 10.5 + creature.frenzySpasmRank * 1.4 + (creature.invulnTimer > 0 ? 2.5 : 0);
      for (let sp = 0; sp < spikeCount; sp++) {
        const sa = (sp / spikeCount) * Math.PI * 2 + t * 0.7;
        this.drawTaperedLine(
          cx + Math.cos(sa) * 6.0,
          cy + Math.sin(sa) * 6.0,
          cx + Math.cos(sa) * spikeLen,
          cy + Math.sin(sa) * spikeLen,
          1.1,
          0.35
        );
      }
    }

    // Hilo viscoso estirándose al cargar disparo
    if (creature.windupSat !== -1) {
      const ws = creature.windupSat;
      this.drawTaperedLine(
        cx,
        cy,
        creature.satX[ws] - hOffX,
        creature.satY[ws] - hOffY,
        Math.max(0.55, 1.45 - creature.windupProg * 0.65),
        Math.max(0.45, 0.9 - creature.windupProg * 0.35)
      );
    }

    // Lenguas/zarcillos prensiles (hasta 12 simultáneas sobre la horda)
    this.drawGrabTendrils(creature, hOffX, hOffY);

    // Partículas de tinta flotantes
    const pt = creature.particles;
    for (let i = 0; i < pt.capacity; i++) {
      if (pt.active[i] === 0) continue;
      const sx = pt.x[i] - hOffX;
      const sy = pt.y[i] - hOffY;
      const lifeRatio = pt.life[i] / pt.maxLife[i];
      if (lifeRatio > 0.4 && pt.size[i] > 1.1) {
        this.drawInkDisk(sx, sy, 0.95);
      } else {
        const ix = Math.round(sx);
        const iy = Math.round(sy);
        if (ix >= 0 && ix < hBufW && iy >= 0 && iy < hBufH) {
          heroPixels[iy * hBufW + ix] = COL_INK;
        }
      }
    }

    // Ojo expresivo principal, micro-ojos y destello de lengua lista
    this.drawEyes(creature, cx, cy);

    // Forma trascendida: Umbra pasa a blanco hueso puro y sus ojos/acentos a tinta pura
    if (creature.transcended) {
      const tMinY = Math.max(0, Math.min(minBY, this.fieldDirtyMinY) - 42);
      const tMaxY = Math.min(hBufH - 1, Math.max(maxBY, this.fieldDirtyMaxY) + 42);
      const tStart = tMinY * hBufW;
      const tEnd = (tMaxY + 1) * hBufW;
      for (let i = tStart; i < tEnd; i++) {
        const c = heroPixels[i];
        if (c === COL_INK) heroPixels[i] = COL_WORM_WHITE;
        else if (c === COL_WORM_WHITE || c === COL_BONE_GRAIN) heroPixels[i] = COL_INK;
      }
    }

    const tBeforeUpload = performance.now();
    this.lastCreatureMs = tBeforeUpload - tBeforeHero;

    this.heroCtx.putImageData(this.heroImageData, 0, 0);
    if (this.heroSource) {
      this.heroSource.update();
    }

    // 7b. Actualizar clones de Eco gemelo (mismo sprite de Umbra ladeado + flashazo blanco al disparar)
    const echoCount = mutationFx ? mutationFx.echoActiveCount : 0;
    if (echoCount > 0 && mutationFx && this.echoTexture && this.echoWhiteTexture) {
      const hasSaw = creature.sawOrbitRank > 0;
      const sawIdx = Math.min(SAW_RADIUS_TABLE.length - 1, creature.sawOrbitRank);
      const cropR = hasSaw ? Math.min(28, Math.max(18, Math.round(SAW_RADIUS_TABLE[sawIdx] - mutationFx.sawBladeR - 2))) : ECHO_BUF_HALF;
      const cropRSq = cropR * cropR;
      const startX = HERO_BUF_HALF - ECHO_BUF_HALF;
      const startY = HERO_BUF_HALF - ECHO_BUF_HALF;

      let anyFlashing = false;
      for (let i = 0; i < echoCount; i++) {
        if (mutationFx.echoFlash[i] > 0.04) {
          anyFlashing = true;
          break;
        }
      }

      const ePx = this.echoPixels;
      const ewPx = this.echoWhitePixels;
      const echoFlashCol = creature.transcended ? COL_INK : COL_WORM_WHITE;
      for (let ey = 0; ey < ECHO_BUF_SIZE; ey++) {
        const dy = ey - ECHO_BUF_HALF;
        const srcRow = (startY + ey) * HERO_BUF_SIZE + startX;
        const dstRow = ey * ECHO_BUF_SIZE;
        for (let ex = 0; ex < ECHO_BUF_SIZE; ex++) {
          const dx = ex - ECHO_BUF_HALF;
          if (hasSaw && dx * dx + dy * dy > cropRSq) {
            ePx[dstRow + ex] = 0;
            if (anyFlashing) ewPx[dstRow + ex] = 0;
            continue;
          }
          const c = heroPixels[srcRow + ex];
          ePx[dstRow + ex] = c;
          if (anyFlashing) {
            ewPx[dstRow + ex] = c !== 0 ? echoFlashCol : 0;
          }
        }
      }

      this.echoCtx.putImageData(this.echoImageData, 0, 0);
      this.echoSource?.update();
      if (anyFlashing) {
        this.echoWhiteCtx.putImageData(this.echoWhiteImageData, 0, 0);
        this.echoWhiteSource?.update();
      }

      const vpHalfW = this.viewportW * 0.5;
      const vpHalfH = this.viewportH * 0.5;
      for (let i = 0; i < MAX_ECHOES; i++) {
        const es = this.echoSprites[i];
        if (!es) continue;
        if (i >= echoCount) {
          if (es.visible) es.visible = false;
          continue;
        }
        const flash = mutationFx.echoFlash[i];
        if (flash <= 0.04) {
          if (es.visible) es.visible = false;
          continue;
        }
        es.visible = true;
        es.position.set(
          vpHalfW + (mutationFx.echoX[i] - camX) * effScale,
          vpHalfH + (mutationFx.echoY[i] - camY) * effScale
        );
        es.rotation = mutationFx.echoTilt[i];
        const popScale = 0.92 + flash * 0.14;
        es.scale.set(effScale * popScale, effScale * popScale);
        es.texture = this.echoWhiteTexture;
        es.alpha = Math.min(1, flash * 0.95);
      }
    } else {
      for (let i = 0; i < this.echoSprites.length; i++) {
        if (this.echoSprites[i].visible) this.echoSprites[i].visible = false;
      }
    }

    this.lastUploadMs = performance.now() - tBeforeUpload;

    // 8. Destello rojo tinta en GPU (se oculta durante el negativo / explosión blanca del jefe)
    if (this.flashGfx) {
      if (boss.flashAlpha > 0.04 && boss.screenInvert < 0.5 && boss.screenWhiteout < 0.1) {
        this.flashGfx.visible = true;
        this.flashGfx.alpha = Math.min(0.65, boss.flashAlpha * 0.65);
      } else {
        this.flashGfx.visible = false;
      }
    }

    // 9. Indicador táctil minimalista
    const anchorGfx = this.touchAnchorGfx;
    const thumbGfx = this.touchThumbGfx;
    if (anchorGfx && thumbGfx) {
      if (input.active) {
        anchorGfx.visible = true;
        thumbGfx.visible = true;
        anchorGfx.position.set(input.anchorX, input.anchorY);
        thumbGfx.position.set(input.currentX, input.currentY);
      } else {
        anchorGfx.visible = false;
        thumbGfx.visible = false;
      }
    }

    // 10. Actualizar shader único estilo Disfigure (halo suave en blancos, aberración radial y vacío vivo)
    if (this.postFilter && this.dbgShowPost) {
      const impact = Math.max(boss.flashAlpha, Math.min(1, creature.shake * 0.72));
      const abStrength = 0.0092 + impact * 0.011;
      const glitch = impact > 0.25 ? (impact - 0.25) * 1.1 : 0;
      const safeScale = Math.max(0.25, effScale);
      const virtW = (this.viewportW || 360) / safeScale;
      const virtH = (this.viewportH || 640) / safeScale;
      this.postFilter.update(
        t,
        abStrength,
        glitch,
        this.viewportH || 640,
        virtW,
        virtH,
        boss.screenInvert,
        boss.screenWhiteout
      );
    }

    // 11. Captura unificada del render WebGL real en el mismo rAF (sin doble ticker de Pixi)
    this.bossVisibleOnScreen = Boolean(this.dbgShowBoss && this.bossLayer && this.bossLayer.visible);
    this.tempRingsActive = this.dbgShowTempRings && mutationFx ? mutationFx.activeLightRingCount : 0;
    this.lastTriMut = this.estimateGfxTris(this.mutationFxGfx);
    this.lastTriFx = this.estimateGfxTris(this.fxGfx);
    this.lastTriRim = this.estimateGfxTris(this.rimStippleGfx);
    this.lastTriMask = this.estimateGfxTris(this.lightMaskGfx);
    this.lastTriPrey = this.estimateGfxTris(this.preyGfx);
    this.lastTriEyes = this.estimateGfxTris(this.voidEyesGfx);
    this.lastTriBoss =
      this.estimateGfxTris(this.bossFloorGfx) + this.estimateGfxTris(this.bossAttacksGfx);
    if (this.app) {
      this.gpuBufW = this.app.canvas.width;
      this.gpuBufH = this.app.canvas.height;
      this.glDrawCalls = 0;
      this.glTriangles = 0;
      const tGl0 = performance.now();
      this.app.renderer.render(this.app.stage);
      this.lastGlMs = performance.now() - tGl0;
      this.lastDrawCalls = this.glDrawCalls;
      this.lastTriangles = this.glTriangles;
    }
  }

  private estimateGfxTris(gfx: Graphics | null): number {
    if (!gfx || !gfx.visible) return 0;
    const ctx = gfx.context as unknown as {
      instructions?: Array<{
        action?: string;
        data?: {
          path?: {
            shapePath?: {
              shapePrimitives?: Array<{
                shape?: { type?: string; points?: number[] };
              }>;
            };
          };
        };
      }>;
    };
    const insts = ctx?.instructions;
    if (!insts) return 0;
    let total = 0;
    for (let i = 0; i < insts.length; i++) {
      const inst = insts[i];
      const prims = inst?.data?.path?.shapePath?.shapePrimitives;
      if (!prims) continue;
      const isStroke = inst.action === 'stroke';
      for (let j = 0; j < prims.length; j++) {
        const sh = prims[j]?.shape;
        if (!sh) continue;
        const tp = sh.type;
        if (tp === 'rectangle') {
          total += isStroke ? 8 : 2;
        } else if (tp === 'polygon') {
          const pts = sh.points;
          const n = pts ? pts.length >> 1 : 0;
          if (n >= 3) total += isStroke ? (n - 1) * 2 : n - 2;
        } else if (tp === 'circle' || tp === 'ellipse') {
          total += isStroke ? 48 : 24;
        } else {
          total += 2;
        }
      }
    }
    return total;
  }

  setProfilerToggles(
    post: boolean,
    rings: boolean,
    stains: boolean,
    boss: boolean,
    mutFx: boolean,
    floorFx: boolean
  ): void {
    this.dbgShowPost = post;
    this.dbgShowTempRings = rings;
    this.dbgShowStains = stains;
    this.dbgShowBoss = boss;
    this.dbgShowMutFx = mutFx;
    this.dbgShowFloorFx = floorFx;
    if (this.app && this.postFilter) {
      this.app.stage.filters = post ? [this.postFilter] : null;
    }
    if (this.stainsLayer) {
      this.stainsLayer.visible = stains;
    }
    if (this.mutationFxGfx) {
      this.mutationFxGfx.visible = mutFx;
    }
    if (this.fxGfx) {
      this.fxGfx.visible = floorFx;
    }
    if (!boss) {
      if (this.bossLayer) this.bossLayer.visible = false;
      if (this.bossFloorGfx) this.bossFloorGfx.visible = false;
      if (this.bossAttacksGfx) this.bossAttacksGfx.visible = false;
    } else {
      if (this.bossFloorGfx) this.bossFloorGfx.visible = true;
      if (this.bossAttacksGfx) this.bossAttacksGfx.visible = true;
    }
  }

  private isInsideTempLightRing(
    wx: number,
    wy: number,
    pad: number,
    fx?: MutationFxPool
  ): boolean {
    if (!this.dbgShowTempRings || !fx || fx.activeLightRingCount === 0) return false;
    for (let i = 0; i < LIGHT_RING_POOL_SIZE; i++) {
      if (fx.lightRingActive[i] === 0) continue;
      const r = fx.lightRingRadius[i] + pad;
      const dx = wx - fx.lightRingX[i];
      const dy = wy - fx.lightRingY[i];
      if (dx * dx + dy * dy <= r * r) return true;
    }
    return false;
  }

  private drawRimStipple(
    t: number,
    camX: number,
    camY: number,
    mutationFx?: MutationFxPool
  ): void {
    const gfx = this.rimStippleGfx;
    if (!gfx) return;
    gfx.clear();

    const ringLut = this.ringLut;
    const twoPiOverLut = (Math.PI * 2) / RING_LUT_SIZE;
    const tick = (t * 5) | 0;
    const hasTemp = this.dbgShowTempRings && Boolean(mutationFx && mutationFx.activeLightRingCount > 0);
    let drew = false;

    for (let i = 0; i < RING_LUT_SIZE; i++) {
      const stipple = hash2i(i + tick, i * 3);
      if ((i & 1) === 0 && (stipple & 3) === 0) {
        const a = i * twoPiOverLut;
        const r = ringLut[i] + 1;
        const sx = Math.round(Math.cos(a) * r);
        const sy = Math.round(Math.sin(a) * r);
        if (hasTemp && this.isInsideTempLightRing(sx + camX, sy + camY, 0.5, mutationFx)) {
          continue;
        }
        gfx.rect(sx, sy, 1, 1);
        drew = true;
      }
    }

    if (hasTemp && mutationFx) {
      const stepA = (Math.PI * 2) / TEMP_RING_VERTS;
      for (let i = 0; i < LIGHT_RING_POOL_SIZE; i++) {
        if (mutationFx.lightRingActive[i] === 0) continue;
        const baseR = mutationFx.lightRingRadius[i];
        if (baseR < 2) continue;
        const lx = mutationFx.lightRingX[i] - camX;
        const ly = mutationFx.lightRingY[i] - camY;
        if (
          Math.abs(lx) > this.halfW + baseR + 12 ||
          Math.abs(ly) > this.halfH + baseR + 12
        ) {
          continue;
        }
        for (let v = 0; v < TEMP_RING_VERTS; v++) {
          const stipple = hash2i(v * 5 + i * 19 + tick, i * 7 + 11);
          if ((stipple & 1) !== 0) continue;
          const a = v * stepA;
          const r =
            baseR +
            1 +
            Math.sin(a * 3 + t * 2.1 + i * 1.7) * 0.75 +
            Math.cos(a * 5 - t * 1.5 + i) * 0.45;
          const sx = Math.round(lx + Math.cos(a) * r);
          const sy = Math.round(ly + Math.sin(a) * r);
          // No dibujar punteado dentro del aro principal ni dentro de otro aro temporal
          const angMain = Math.atan2(sy, sx);
          let lutIdx = Math.round(((angMain + Math.PI * 2) % (Math.PI * 2)) / twoPiOverLut) & (RING_LUT_SIZE - 1);
          const mainR = ringLut[lutIdx];
          if (sx * sx + sy * sy < mainR * mainR) continue;
          let insideOther = false;
          for (let j = 0; j < LIGHT_RING_POOL_SIZE; j++) {
            if (j === i || mutationFx.lightRingActive[j] === 0) continue;
            const otherR = mutationFx.lightRingRadius[j] + 0.5;
            const ox = sx + camX - mutationFx.lightRingX[j];
            const oy = sy + camY - mutationFx.lightRingY[j];
            if (ox * ox + oy * oy < otherR * otherR) {
              insideOther = true;
              break;
            }
          }
          if (insideOther) continue;
          gfx.rect(sx, sy, 1, 1);
          drew = true;
        }
      }
    }

    if (drew) {
      gfx.fill(HEX_RIM_STIPPLE);
    }
  }

  private updateStainSprites(
    stains: StainPool,
    camX: number,
    camY: number,
    lightRadius: number,
    mutationFx?: MutationFxPool
  ): void {
    if (!this.dbgShowStains) {
      this.stainsDrawn = 0;
      this.stainsCulled = 0;
      return;
    }
    const atlas = this.floorAtlas;
    if (!atlas) return;
    const sprites = this.stainSprites;
    const cap = stains.capacity;
    let drawn = 0;
    let culled = 0;

    for (let i = 0; i < cap; i++) {
      const ss = sprites[i];
      if (stains.active[i] === 0) {
        if (ss.visible) ss.visible = false;
        continue;
      }

      const wx = stains.x[i];
      const wy = stains.y[i];
      const sx = wx - camX;
      const sy = wy - camY;
      const r = stains.radius[i];
      const cullR = lightRadius + r + 14;
      if (
        sx * sx + sy * sy > cullR * cullR &&
        !this.isInsideTempLightRing(wx, wy, r + 10, mutationFx)
      ) {
        if (ss.visible) ss.visible = false;
        culled++;
        continue;
      }
      drawn++;

      const kind = stains.kind[i];
      const seed = stains.seed[i] | 0;
      const refR = STAIN_REF_RADIUS[kind] || 6;
      const scale = r / refR;

      ss.texture = atlas.getStainTexture(kind, seed);
      ss.position.set(sx, sy);
      ss.scale.set(scale, scale);
      if (kind === STAIN_SPLATTER || kind === STAIN_DRAG) {
        ss.rotation = Math.atan2(stains.dirY[i], stains.dirX[i]);
      } else {
        ss.rotation = (seed & 0xff) * 0.02454;
      }
      if (!ss.visible) ss.visible = true;
    }

    this.stainsDrawn = drawn;
    this.stainsCulled = culled;
  }

  private drawFloorFx(
    creature: Creature,
    projectiles: ProjectilePool,
    camX: number,
    camY: number
  ): void {
    const gfx = this.fxGfx;
    if (!gfx || !this.dbgShowFloorFx) return;
    gfx.clear();

    // Ondas 1-bit de expansión al tragar o recibir golpe
    const pulses = creature.pulses;
    let drewResidue = false;
    for (let i = 0; i < pulses.capacity; i++) {
      if (pulses.active[i] === 0) continue;
      const cx = pulses.x[i] - camX;
      const cy = pulses.y[i] - camY;
      const radius = pulses.radius[i];
      const steps = Math.max(20, Math.min(96, Math.ceil(radius * Math.PI * 1.1)));
      const stepA = (Math.PI * 2) / steps;
      for (let s = 0; s < steps; s += 2) {
        const a = s * stepA;
        gfx.rect(cx + Math.cos(a) * radius, cy + Math.sin(a) * radius, 1.2, 1.2);
      }
      drewResidue = true;
    }

    // Huellas frescas
    const fp = creature.footprints;
    for (let i = 0; i < fp.capacity; i++) {
      if (fp.active[i] === 0) continue;
      const lifeRatio = fp.life[i] / fp.maxLife[i];
      if (lifeRatio <= 0.45) continue;
      gfx.rect(fp.x[i] - camX, fp.y[i] - camY, fp.radius[i] > 1.0 ? 1.8 : 1.1, 1.1);
      drewResidue = true;
    }
    if (drewResidue) {
      gfx.fill(HEX_BONE_RESIDUE);
    }

    let drewGrain = false;
    for (let i = 0; i < fp.capacity; i++) {
      if (fp.active[i] === 0) continue;
      const lifeRatio = fp.life[i] / fp.maxLife[i];
      if (lifeRatio > 0.45) continue;
      gfx.rect(fp.x[i] - camX, fp.y[i] - camY, 1.1, 1.1);
      drewGrain = true;
    }
    if (drewGrain) {
      gfx.fill(HEX_BONE_GRAIN);
    }

    // Cordones elásticos de tinta fresca que se estiran y rompen al nacer cada gota escupida
    const crx = creature.x;
    const cry = creature.y;
    let drewCord = false;
    for (let i = 0; i < projectiles.capacity; i++) {
      if (projectiles.active[i] === 0) continue;
      const dur = projectiles.tetherDur[i];
      if (dur <= 0) continue;
      const age = projectiles.age[i];
      if (age >= dur) continue;
      const u = age / dur;
      const dx = projectiles.x[i] - crx;
      const dy = projectiles.y[i] - cry;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist < 4 || dist > 38) continue;
      const nx = dx / dist;
      const ny = dy / dist;
      // Ancla en el borde frontal del cuerpo hacia la gota
      const ax = crx + nx * 4.5 - camX;
      const ay = cry + ny * 4.5 - camY;
      const bx = projectiles.x[i] - camX;
      const by = projectiles.y[i] - camY;
      const steps = Math.max(4, Math.min(18, Math.ceil((dist - 4.5) * 0.85)));
      const invS = 1 / steps;
      const perpX = -ny;
      const perpY = nx;
      const snapBreak = u > 0.62;
      for (let s = 0; s <= steps; s++) {
        if (snapBreak && ((s + i) & 1) === 1 && s > 1 && s < steps - 1) continue;
        const tCord = s * invS;
        const wobble = Math.sin(tCord * Math.PI) * Math.sin(age * 42 + i * 1.7) * (1.1 + u * 0.9);
        const px = ax + (bx - ax) * tCord + perpX * wobble;
        const py = ay + (by - ay) * tCord + perpY * wobble;
        const thickness = (1 - tCord * 0.45) * (1 - u * 0.65);
        const sz = thickness > 0.62 ? 1.85 : thickness > 0.34 ? 1.25 : 0.85;
        gfx.rect(px - sz * 0.5, py - sz * 0.5, sz, sz);
      }
      drewCord = true;
    }
    if (drewCord) {
      gfx.fill(creature.transcended ? HEX_WORM_WHITE : HEX_INK);
    }
  }

  private drawVoidEyes(
    voidEyes: VoidEyePool,
    targetWorldX: number,
    targetWorldY: number,
    camX: number,
    camY: number
  ): void {
    const gfx = this.voidEyesGfx;
    if (!gfx) return;
    gfx.clear();

    const limX = this.halfW + 24;
    const limY = this.halfH + 24;

    // Pase 1: líneas tenues de párpados cerrándose / abriéndose
    let drewDim = false;
    for (let i = 0; i < voidEyes.capacity; i++) {
      if (voidEyes.active[i] === 0) continue;
      const open = voidEyes.openAmt[i];
      if (open <= 0.08) continue;

      const sx = Math.round(voidEyes.x[i] - camX);
      const sy = Math.round(voidEyes.y[i] - camY);
      if (sx < -limX || sx > limX || sy < -limY || sy > limY) continue;

      const style = voidEyes.style[i];
      const eyeRx = Math.max(2, Math.round(voidEyes.rx[i]));
      const eyeRy = Math.max(0, Math.round(voidEyes.ry[i] * open));

      if (open < 0.24 || eyeRy === 0) {
        if (style === 5) {
          const lineH = Math.max(3, Math.round(voidEyes.ry[i] * 1.4));
          gfx.rect(sx, sy - (lineH >> 1), 1, lineH);
        } else if (style === 4) {
          const gap = Math.max(3, eyeRx + 2);
          gfx.rect(sx - gap - 1, sy, Math.max(2, eyeRx), 1);
          gfx.rect(sx + 1, sy + voidEyes.tilt[i], Math.max(2, eyeRx), 1);
        } else {
          const lineW = Math.max(3, eyeRx * 2 - 2);
          gfx.rect(sx - (lineW >> 1), sy, lineW, 1);
        }
        drewDim = true;
        continue;
      }

      // Rabillo pixelado sutil en ojos medianos/grandes (estilos 0 y 1)
      if ((style === 0 || style === 1) && eyeRx >= 5) {
        const t = voidEyes.tilt[i];
        gfx.rect(sx - eyeRx - 1, sy - t, 1, 1);
        gfx.rect(sx + eyeRx, sy + t, 1, 1);
        drewDim = true;
      }
    }
    if (drewDim) {
      gfx.fill(HEX_BONE_GRAIN);
    }

    // Pase 2: esclerótica en píxeles duros enteros (6 estilos irregulares)
    let drewBone = false;
    for (let i = 0; i < voidEyes.capacity; i++) {
      if (voidEyes.active[i] === 0) continue;
      const open = voidEyes.openAmt[i];
      if (open < 0.24) continue;

      const eyeRy = Math.max(0, Math.round(voidEyes.ry[i] * open));
      if (eyeRy === 0) continue;

      const sx = Math.round(voidEyes.x[i] - camX);
      const sy = Math.round(voidEyes.y[i] - camY);
      if (sx < -limX || sx > limX || sy < -limY || sy > limY) continue;

      const style = voidEyes.style[i];
      const tilt = voidEyes.tilt[i];
      const seed = voidEyes.seed[i];
      const eyeRx = Math.max(2, Math.round(voidEyes.rx[i]));

      if (style === 1) {
        // Rendija ancha escalonada con posible inclinación diagonal de 1px
        for (let oy = -eyeRy; oy <= eyeRy; oy++) {
          const u = oy / (eyeRy + 0.45);
          const span = Math.max(1, Math.round(eyeRx * (1 - u * u * 0.85)));
          const shift = tilt !== 0 ? Math.round((oy / Math.max(1, eyeRy)) * tilt) : 0;
          gfx.rect(sx - span + shift, sy + oy, span * 2, 1);
        }
        drewBone = true;
      } else if (style === 2) {
        // Rombo / diamante duro
        for (let oy = -eyeRy; oy <= eyeRy; oy++) {
          const frac = 1 - Math.abs(oy) / (eyeRy + 0.5);
          const span = Math.max(1, Math.round(eyeRx * frac));
          gfx.rect(sx - span, sy + oy, span * 2 + 1, 1);
        }
        drewBone = true;
      } else if (style === 4) {
        // Par doble asimétrico (uno un poco más pequeño y desfasado)
        const gap = Math.max(2, Math.round(eyeRx * 0.95) + 1);
        const r2x = Math.max(1, eyeRx - 1);
        const r2y = Math.max(1, eyeRy - (seed & 1));
        const offY = tilt;
        const c1x = sx - gap;
        const c2x = sx + gap;
        const c2y = sy + offY;
        for (let oy = -eyeRy; oy <= eyeRy; oy++) {
          const u = oy / (eyeRy + 0.5);
          const span = Math.max(1, Math.round(eyeRx * Math.sqrt(Math.max(0, 1 - u * u))));
          gfx.rect(c1x - span, sy + oy, span * 2, 1);
        }
        for (let oy = -r2y; oy <= r2y; oy++) {
          const u = oy / (r2y + 0.5);
          const span = Math.max(1, Math.round(r2x * Math.sqrt(Math.max(0, 1 - u * u))));
          gfx.rect(c2x - span, c2y + oy, span * 2, 1);
        }
        drewBone = true;
      } else if (style === 5) {
        // Ojo vertical estrecho
        for (let oy = -eyeRy; oy <= eyeRy; oy++) {
          const u = oy / (eyeRy + 0.45);
          const span = Math.max(1, Math.round(eyeRx * Math.sqrt(Math.max(0, 1 - u * u))));
          const jag = ((oy + seed) & 7) === 0 ? 1 : 0;
          gfx.rect(sx - span, sy + oy, span * 2 + jag, 1);
        }
        drewBone = true;
      } else {
        // Estilos 0 y 3: óvalo duro con leve asimetría pixelada
        const leftBias = (seed & 1) === 0 ? 0 : 1;
        const rightBias = (seed & 2) === 0 ? 0 : 1;
        for (let oy = -eyeRy; oy <= eyeRy; oy++) {
          const u = oy / (eyeRy + 0.5);
          const span = Math.max(1, Math.round(eyeRx * Math.sqrt(Math.max(0, 1 - u * u))));
          const lNudge = oy > 0 ? leftBias : 0;
          const rNudge = oy < 0 ? rightBias : 0;
          const x0 = sx - span - lNudge;
          const w = Math.max(1, span * 2 + lNudge + rNudge);
          gfx.rect(x0, sy + oy, w, 1);
        }
        drewBone = true;
      }
    }
    if (drewBone) {
      gfx.fill(HEX_BONE);
    }

    // Pase 3: pupilas e iris negros en píxeles duros siguiendo a Umbra
    let drewPupil = false;
    for (let i = 0; i < voidEyes.capacity; i++) {
      if (voidEyes.active[i] === 0) continue;
      const open = voidEyes.openAmt[i];
      if (open <= 0.38) continue;

      const eyeRy = Math.max(0, Math.round(voidEyes.ry[i] * open));
      if (eyeRy === 0) continue;

      const sx = Math.round(voidEyes.x[i] - camX);
      const sy = Math.round(voidEyes.y[i] - camY);
      if (sx < -limX || sx > limX || sy < -limY || sy > limY) continue;

      const style = voidEyes.style[i];
      const tilt = voidEyes.tilt[i];
      const seed = voidEyes.seed[i];
      const eyeRx = Math.max(2, Math.round(voidEyes.rx[i]));

      const dxT = targetWorldX - voidEyes.x[i];
      const dyT = targetWorldY - voidEyes.y[i];
      const dist = Math.sqrt(dxT * dxT + dyT * dyT) || 1;
      const lookX = dxT / dist;
      const lookY = dyT / dist;

      if (style === 1) {
        // Rendija vertical afilada
        const pw = eyeRx >= 8 ? 2 : 1;
        const ph = Math.max(2, eyeRy * 2 - (eyeRy >= 3 ? 1 : 0));
        const px = Math.round(sx + lookX * (eyeRx * 0.42)) - (pw >> 1);
        const py = sy - (ph >> 1);
        gfx.rect(px, py, pw, ph);
        drewPupil = true;
      } else if (style === 2) {
        // Núcleo cuadrado/vertical centrado dentro del rombo
        const ps = eyeRx >= 6 ? 3 : eyeRx >= 4 ? 2 : 1;
        const px = Math.round(sx + lookX * Math.max(0, eyeRx * 0.25)) - (ps >> 1);
        const py = Math.round(sy + lookY * Math.max(0, eyeRy * 0.22)) - (ps >> 1);
        gfx.rect(px, py, ps, Math.max(ps, eyeRy >= 5 ? ps + 1 : ps));
        drewPupil = true;
      } else if (style === 3) {
        // Iris anular oscuro (centro brillante se añade en pase 4)
        const ir = Math.max(2, Math.min(eyeRx - 1, eyeRy, Math.round(Math.min(eyeRx, eyeRy) * 0.62)));
        const px = Math.round(sx + lookX * (eyeRx * 0.28));
        const py = Math.round(sy + lookY * (eyeRy * 0.25));
        gfx.rect(px - ir, py - ir, ir * 2 + 1, ir * 2 + 1);
        drewPupil = true;
      } else if (style === 4) {
        // Pupilas sincronizadas en ambos ojos del par
        const gap = Math.max(2, Math.round(eyeRx * 0.95) + 1);
        const r2x = Math.max(1, eyeRx - 1);
        const r2y = Math.max(1, eyeRy - (seed & 1));
        const pw = eyeRx >= 5 ? 2 : 1;
        const ph = eyeRy >= 4 ? 2 : 1;
        const p1x = Math.round(sx - gap + lookX * (eyeRx * 0.34));
        const p1y = Math.round(sy + lookY * (eyeRy * 0.30));
        const p2x = Math.round(sx + gap + lookX * (r2x * 0.32));
        const p2y = Math.round(sy + tilt + lookY * (r2y * 0.30));
        gfx.rect(p1x, p1y, pw, ph);
        gfx.rect(p2x, p2y, 1, ph);
        drewPupil = true;
      } else if (style === 5) {
        // Pupila de grieta vertical u horizontal
        const px = Math.round(sx + lookX * (eyeRx * 0.25));
        const py = Math.round(sy + lookY * (eyeRy * 0.36));
        if ((seed & 1) === 0) {
          const ph = Math.max(2, Math.round(eyeRy * 0.85));
          gfx.rect(px, py - (ph >> 1), eyeRx >= 4 ? 2 : 1, ph);
        } else {
          const pw = Math.max(2, Math.round(eyeRx * 1.1));
          gfx.rect(px - (pw >> 1), py, pw, 1);
        }
        drewPupil = true;
      } else {
        // Estilo 0: pupila escalada según tamaño real del ojo
        const pw = eyeRx >= 8 ? 3 : eyeRx >= 5 ? 2 : 1;
        const ph = eyeRy >= 6 ? 4 : eyeRy >= 4 ? 3 : eyeRy >= 2 ? 2 : 1;
        const px = Math.round(sx + lookX * (eyeRx * 0.36)) - (pw >> 1);
        const py = Math.round(sy + lookY * (eyeRy * 0.32)) - (ph >> 1);
        gfx.rect(px, py, pw, ph);
        drewPupil = true;
      }
    }
    if (drewPupil) {
      gfx.fill(HEX_INK);
    }

    // Pase 4: punto blanco central en los ojos anulares (estilo 3)
    let drewGlint = false;
    for (let i = 0; i < voidEyes.capacity; i++) {
      if (voidEyes.active[i] === 0 || voidEyes.style[i] !== 3) continue;
      const open = voidEyes.openAmt[i];
      if (open <= 0.42) continue;

      const eyeRy = Math.max(0, Math.round(voidEyes.ry[i] * open));
      if (eyeRy < 2) continue;

      const sx = Math.round(voidEyes.x[i] - camX);
      const sy = Math.round(voidEyes.y[i] - camY);
      if (sx < -limX || sx > limX || sy < -limY || sy > limY) continue;

      const eyeRx = Math.max(2, Math.round(voidEyes.rx[i]));
      const dxT = targetWorldX - voidEyes.x[i];
      const dyT = targetWorldY - voidEyes.y[i];
      const dist = Math.sqrt(dxT * dxT + dyT * dyT) || 1;
      const px = Math.round(sx + (dxT / dist) * (eyeRx * 0.28));
      const py = Math.round(sy + (dyT / dist) * (eyeRy * 0.25));
      const gsz = eyeRx >= 8 ? 2 : 1;
      gfx.rect(px - (gsz >> 1), py - (gsz >> 1), gsz, gsz);
      drewGlint = true;
    }
    if (drewGlint) {
      gfx.fill(HEX_WORM_WHITE);
    }
  }

  private drawPrey(
    prey: PreyPool,
    camX: number,
    camY: number,
    t: number,
    baseR: number
  ): void {
    const gfx = this.preyGfx;
    if (!gfx) return;
    gfx.clear();

    const ringRSq = baseR * baseR;
    const limX = this.halfW + 10;
    const limY = this.halfH + 10;

    for (let i = 0; i < prey.capacity; i++) {
      if (prey.active[i] === 0) continue;
      const shake = prey.state[i] === 1 ? Math.sin(t * 58 + i) * 0.9 : 0;
      const sx = Math.round(prey.x[i] - camX + shake);
      const sy = Math.round(prey.y[i] - camY + Math.cos(t * 52 + i) * (prey.state[i] === 1 ? 0.9 : 0));
      if (sx < -limX || sx > limX || sy < -limY || sy > limY) continue;

      const pulse = Math.sin(prey.phase[i]) * 0.5;
      const rInt = Math.max(2, Math.round(prey.radius[i] - prey.squish[i] * 0.9 + pulse * 0.35));
      const inVoid = sx * sx + sy * sy > ringRSq;

      if (inVoid) {
        // Rombo de píxeles duros escalonados en el vacío
        for (let oy = -rInt; oy <= rInt; oy++) {
          const span = rInt - Math.abs(oy);
          gfx.rect(sx - span, sy + oy, span * 2 + 1, 1);
        }
        gfx.fill(HEX_BONE);
        const flare = rInt + (((t * 4 + i) | 0) % 2 === 0 ? 2 : 1);
        gfx
          .rect(sx - flare, sy, 1, 1)
          .rect(sx + flare, sy, 1, 1)
          .rect(sx, sy - flare, 1, 1)
          .rect(sx, sy + flare, 1, 1)
          .fill(HEX_BONE_GRAIN);
      } else {
        const outR = rInt + 1;
        for (let oy = -outR; oy <= outR; oy++) {
          const span = outR - Math.abs(oy);
          gfx.rect(sx - span, sy + oy, span * 2 + 1, 1);
        }
        gfx.fill(HEX_INK);
        for (let oy = -rInt; oy <= rInt; oy++) {
          const span = rInt - Math.abs(oy);
          gfx.rect(sx - span, sy + oy, span * 2 + 1, 1);
        }
        gfx.fill(HEX_BONE);
        gfx.rect(sx, sy, 1, 1).fill(prey.state[i] === 1 ? HEX_BONE_RESIDUE : HEX_INK);
      }
    }
  }

  private drawBoss(
    boss: ScarWormBoss,
    playerX: number,
    playerY: number,
    camX: number,
    camY: number,
    t: number,
    lightRadius: number
  ): void {
    const floorGfx = this.bossFloorGfx;
    const layer = this.bossLayer;
    if (!layer || !floorGfx) return;
    if (!this.dbgShowBoss) {
      layer.visible = false;
      floorGfx.visible = false;
      if (this.bossAttacksGfx) this.bossAttacksGfx.visible = false;
      return;
    }
    floorGfx.visible = true;
    if (this.bossAttacksGfx) this.bossAttacksGfx.visible = true;

    floorGfx.clear();

    // 1. Surco circular colosal grabado permanentemente en el MUNDO (índices fijos -> nunca se desliza al caminar)
    const distFromOrigin = Math.sqrt(camX * camX + camY * camY);
    const trackR = boss.trackRadius;
    if (Math.abs(distFromOrigin - trackR) < lightRadius + 150) {
      const worldSegs = 288;
      const segStep = (Math.PI * 2) / worldSegs;
      const baseAngle = Math.atan2(camY, camX);
      const span = Math.min(Math.PI, (lightRadius + 165) / Math.max(200, trackR));
      const bandW = 114;
      let drewRim = false;

      for (let side = -1; side <= 1; side += 2) {
        const rr = trackR + side * bandW;
        for (let k = 0; k < worldSegs; k++) {
          const a0 = k * segStep;
          let diff = a0 - baseAngle;
          while (diff > Math.PI) diff -= Math.PI * 2;
          while (diff < -Math.PI) diff += Math.PI * 2;
          if (Math.abs(diff) > span) continue;

          const h = hash2i(k * 17 + (side > 0 ? 9 : 3), 55);
          if ((h & 7) === 0) continue;
          const hNext = hash2i(((k + 1) % worldSegs) * 17 + (side > 0 ? 9 : 3), 55);
          const a1 = a0 + segStep;
          const j0 = (((h & 7) / 7) - 0.5) * 9;
          const j1 = (((hNext & 7) / 7) - 0.5) * 9;
          floorGfx
            .moveTo(Math.cos(a0) * (rr + j0) - camX, Math.sin(a0) * (rr + j0) - camY)
            .lineTo(Math.cos(a1) * (rr + j1) - camX, Math.sin(a1) * (rr + j1) - camY);
          drewRim = true;
        }
      }
      if (drewRim) {
        floorGfx.stroke({ width: 2.6, color: HEX_TRENCH_DARK });
      }

      let drewCracks = false;
      for (let k = 0; k < worldSegs; k += 2) {
        const a = (k + 0.5) * segStep;
        let diff = a - baseAngle;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        if (Math.abs(diff) > span) continue;

        const h = hash2i(k * 31, 91);
        const cr = trackR + (((h & 0xf) / 15) - 0.5) * 185;
        const cLen = 14 + ((h >>> 4) & 15);
        floorGfx
          .moveTo(Math.cos(a) * (cr - cLen * 0.5) - camX, Math.sin(a) * (cr - cLen * 0.5) - camY)
          .lineTo(Math.cos(a) * (cr + cLen * 0.5) - camX, Math.sin(a) * (cr + cLen * 0.5) - camY);
        drewCracks = true;
      }
      if (drewCracks) {
        floorGfx.stroke({ width: 1.8, color: HEX_BONE_RESIDUE });
      }
    }

    this.drawBossAttacks(boss, camX, camY, t);

    const active =
      boss.state === BOSS_PATROL ||
      boss.state === BOSS_ACTIVE ||
      (boss.deathSeqActive === 1 && boss.deathBlastDone === 0);
    if (!active) {
      if (layer.visible) layer.visible = false;
      return;
    }

    // Descarte rápido cuando el jugador está en el centro del enorme anillo (ahorra upload del buffer)
    const viewRad = Math.max(this.halfW, this.halfH) + 260;
    if (boss.state === BOSS_PATROL && Math.abs(distFromOrigin - trackR) > viewRad) {
      if (layer.visible) layer.visible = false;
      return;
    }

    if (!layer.visible) layer.visible = true;

    const headAng = boss.segAngle[0];
    const cosH = Math.cos(headAng);
    const sinH = Math.sin(headAng);
    const spineX = this.bossSpineX;
    const spineY = this.bossSpineY;
    const spineR = this.bossSpineR;

    // 2. Construir columna vertebral continua (empieza detrás de los agujeros de la cabeza -> cero solapamiento)
    spineX[0] = boss.segX[0] - cosH * BOSS_NECK_OFFSET - camX;
    spineY[0] = boss.segY[0] - sinH * BOSS_NECK_OFFSET - camY;
    spineR[0] = Math.sqrt(Math.max(100, BOSS_HEAD_RADIUS * BOSS_HEAD_RADIUS - BOSS_NECK_OFFSET * BOSS_NECK_OFFSET)) - 0.5;

    for (let i = 1; i < BOSS_SEGMENTS; i++) {
      spineX[i] = boss.segX[i] - camX;
      spineY[i] = boss.segY[i] - camY;
      spineR[i] = getBossSegRadius(i);
    }

    const lastIdx = BOSS_SEGMENTS - 1;
    const tailAng = boss.segAngle[lastIdx];
    spineX[BOSS_SEGMENTS] = spineX[lastIdx] - Math.cos(tailAng) * BOSS_TAIL_CAP_LEN;
    spineY[BOSS_SEGMENTS] = spineY[lastIdx] - Math.sin(tailAng) * BOSS_TAIL_CAP_LEN;
    spineR[BOSS_SEGMENTS] = 5;

    // 3. Actualizar 1 sola Mesh GPU continua (cero "salchicha de pelotas", 1 draw call, cero GC)
    const meshPositions = this.bossMeshPositions;
    const invVHalf = 1 / BOSS_RIBBON_BODY_V_HALF;
    for (let m = 0; m < BOSS_MESH_NODES; m++) {
      let tx: number;
      let ty: number;
      if (m === 0) {
        tx = cosH;
        ty = sinH;
      } else if (m === BOSS_MESH_NODES - 1) {
        tx = spineX[m - 1] - spineX[m];
        ty = spineY[m - 1] - spineY[m];
      } else {
        tx = spineX[m - 1] - spineX[m + 1];
        ty = spineY[m - 1] - spineY[m + 1];
      }
      const tLen = Math.sqrt(tx * tx + ty * ty) || 1;
      const nx = -ty / tLen;
      const ny = tx / tLen;
      const hw = spineR[m] * invVHalf;

      const pi = m * 4;
      meshPositions[pi] = spineX[m] + nx * hw;
      meshPositions[pi + 1] = spineY[m] + ny * hw;
      meshPositions[pi + 2] = spineX[m] - nx * hw;
      meshPositions[pi + 3] = spineY[m] - ny * hw;
    }

    if (this.bossMeshGeom) {
      this.bossMeshGeom.getBuffer('aPosition').update();
    }

    const isHitFlash = boss.hurtFlash > 0;
    if (this.bossBodyMesh) {
      this.bossBodyMesh.tint = isHitFlash && boss.hurtSeg > 0 ? 0xd8d2c8 : 0xffffff;
    }

    // 4. Cabeza colosal (escala proporcional a BOSS_HEAD_RADIUS)
    const headScale = BOSS_HEAD_RADIUS / BOSS_HEAD_BASE_R;
    const headSp = this.bossHeadSprite;
    const headSX = boss.segX[0] - camX;
    const headSY = boss.segY[0] - camY;
    const headLimX = this.halfW + BOSS_HEAD_RADIUS + 110;
    const headLimY = this.halfH + BOSS_HEAD_RADIUS + 110;
    const headVisible =
      headSX >= -headLimX && headSX <= headLimX && headSY >= -headLimY && headSY <= headLimY;

    if (headSp) {
      if (headVisible) {
        headSp.position.set(headSX, headSY);
        headSp.rotation = headAng;
        headSp.scale.set(headScale, headScale);
        headSp.tint = isHitFlash && boss.hurtSeg === 0 ? HEX_INK : 0xffffff;
        if (!headSp.visible) headSp.visible = true;
      } else if (headSp.visible) {
        headSp.visible = false;
      }
    }

    // 5. Iris móvil DETRÁS de la cabeza: sigue al jugador y queda recortado por el agujero real del ojo
    const eyeSp = this.bossEyeSprite;
    if (eyeSp) {
      if (headVisible) {
        const perpX = -sinH;
        const perpY = cosH;

        const eyeWorldX = boss.segX[0] + cosH * (18 * headScale);
        const eyeWorldY = boss.segY[0] + sinH * (18 * headScale);
        const toPX = playerX - eyeWorldX;
        const toPY = playerY - eyeWorldY;
        const toPDist = Math.sqrt(toPX * toPX + toPY * toPY) || 1;
        const nx = toPX / toPDist;
        const ny = toPY / toPDist;

        const fwdDot = nx * cosH + ny * sinH;
        const latDot = nx * perpX + ny * perpY;
        const offFwd = Math.max(-12, Math.min(12, fwdDot * 12)) * headScale;
        const offLat = Math.max(-5, Math.min(5, latDot * 6)) * headScale;

        const sx = eyeWorldX - camX + cosH * offFwd + perpX * offLat;
        const sy = eyeWorldY - camY + sinH * offFwd + perpY * offLat;
        eyeSp.position.set(sx, sy);
        eyeSp.rotation = Math.atan2(toPY, toPX);
        eyeSp.scale.set(headScale, headScale);
        eyeSp.tint = HEX_WORM_WHITE;
        if (!eyeSp.visible) eyeSp.visible = true;
      } else if (eyeSp.visible) {
        eyeSp.visible = false;
      }
    }
  }

  private stampPixelLine(
    gfx: Graphics,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    blockSize: number,
    _stepStride: number
  ): void {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (dist < 0.5) return;
    const half = Math.max(0.75, blockSize * 0.5);
    const nx = (-dy / dist) * half;
    const ny = (dx / dist) * half;
    const ax = Math.round(x0);
    const ay = Math.round(y0);
    const bx = Math.round(x1);
    const by = Math.round(y1);
    // 1 quad (2 triángulos) en vez de decenas de .rect() solapados; cero GC y pixel duro vía postprocesado
    gfx
      .moveTo(ax + nx, ay + ny)
      .lineTo(bx + nx, by + ny)
      .lineTo(bx - nx, by - ny)
      .lineTo(ax - nx, ay - ny)
      .closePath();
  }

  private stampPixelDiamond(
    gfx: Graphics,
    cx: number,
    cy: number,
    radius: number,
    _cell: number
  ): void {
    const ix = Math.round(cx);
    const iy = Math.round(cy);
    const r = Math.max(1, Math.round(radius));
    gfx
      .moveTo(ix, iy - r)
      .lineTo(ix + r, iy)
      .lineTo(ix, iy + r)
      .lineTo(ix - r, iy)
      .closePath();
  }

  private drawBossAttacks(
    boss: ScarWormBoss,
    camX: number,
    camY: number,
    t: number
  ): void {
    const gfx = this.bossAttacksGfx;
    if (!gfx) return;

    const bossAlive =
      boss.state === BOSS_PATROL ||
      boss.state === BOSS_ACTIVE ||
      (boss.deathSeqActive === 1 && boss.deathBlastDone === 0);
    const limX = this.halfW + 120;
    const limY = this.halfH + 120;

    // Comprobar si hay algún punto débil visible en pantalla
    let hasVisibleWeakSpot = false;
    if (bossAlive) {
      for (let i = 1; i < BOSS_SEGMENTS; i++) {
        if (!isBossWeakSpotSeg(i)) continue;
        const wx = boss.segX[i] - camX;
        const wy = boss.segY[i] - camY;
        if (wx >= -limX && wx <= limX && wy >= -limY && wy <= limY) {
          hasVisibleWeakSpot = true;
          break;
        }
      }
    }

    if (boss.activeLaserCount === 0 && !hasVisibleWeakSpot) {
      if (this.bossAttacksHadContent) {
        gfx.clear();
        this.bossAttacksHadContent = false;
      }
      return;
    }

    gfx.clear();
    this.bossAttacksHadContent = true;

    const nodesX = this.boltNodesX;
    const nodesY = this.boltNodesY;
    const nodeCount = 32; // ~30px por quiebre en 940px
    const boilTick = (t * 20) | 0;

    // Pase 0: fisuras oscuras píxel duro marcando los puntos débiles (2x daño) sobre el caparazón blanco
    if (hasVisibleWeakSpot) {
      const pulseStep = ((t * 5.5) | 0) & 1;
      let drewWeakInk = false;
      let drewWeakCore = false;
      for (let i = 1; i < BOSS_SEGMENTS; i++) {
        if (!isBossWeakSpotSeg(i)) continue;
        const sx = boss.segX[i];
        const sy = boss.segY[i];
        const wx = sx - camX;
        const wy = sy - camY;
        if (wx < -limX || wx > limX || wy < -limY || wy > limY) continue;

        // Desplazar la fisura ligeramente hacia el interior de la Zona 1 para máxima lectura
        const dC = Math.sqrt(sx * sx + sy * sy) || 1;
        const inX = -sx / dC;
        const inY = -sy / dC;
        const segR = getBossSegRadius(i);
        const cx = wx + inX * (segR * 0.42);
        const cy = wy + inY * (segR * 0.42);
        const hitThis = boss.hurtFlash > 0 && boss.hurtSeg === i;

        const r = (hitThis ? 20 : 14 + pulseStep * 2);
        this.stampPixelDiamond(gfx, cx, cy, r, 4);

        // Grietas angulares pixeladas irradiando hacia el borde del segmento
        const tanX = -inY;
        const tanY = inX;
        this.stampPixelLine(gfx, cx - tanX * (r + 16), cy - tanY * (r + 16), cx + tanX * (r + 16), cy + tanY * (r + 16), 4, 4);
        this.stampPixelLine(gfx, cx + inX * (r * 0.5), cy + inY * (r * 0.5), cx + inX * (segR * 0.55), cy + inY * (segR * 0.55), 4, 4);
        drewWeakInk = true;
      }
      if (drewWeakInk) {
        gfx.fill(HEX_INK);
      }

      // Núcleo blanco cegador interior latiendo dentro de cada fisura (o destello amplio al golpear)
      for (let i = 1; i < BOSS_SEGMENTS; i++) {
        if (!isBossWeakSpotSeg(i)) continue;
        const sx = boss.segX[i];
        const sy = boss.segY[i];
        const wx = sx - camX;
        const wy = sy - camY;
        if (wx < -limX || wx > limX || wy < -limY || wy > limY) continue;

        const dC = Math.sqrt(sx * sx + sy * sy) || 1;
        const inX = -sx / dC;
        const inY = -sy / dC;
        const segR = getBossSegRadius(i);
        const cx = wx + inX * (segR * 0.42);
        const cy = wy + inY * (segR * 0.42);
        const hitThis = boss.hurtFlash > 0 && boss.hurtSeg === i;
        if (hitThis) {
          this.stampPixelDiamond(gfx, cx, cy, 10, 4);
          drewWeakCore = true;
        } else if (pulseStep === 1) {
          gfx.rect(Math.round(cx) - 4, Math.round(cy) - 4, 8, 8);
          drewWeakCore = true;
        } else {
          gfx.rect(Math.round(cx) - 2, Math.round(cy) - 2, 4, 4);
          drewWeakCore = true;
        }
      }
      if (drewWeakCore) {
        gfx.fill(HEX_WORM_WHITE);
      }
    }

    // Pase 1: cuerpo secundario/estela ceniza (#C8C2B6) y chispas — cero bordes negros
    let drewAsh = false;
    for (let i = 0; i < BOSS_MAX_LASERS; i++) {
      const st = boss.laserState[i];
      if (st === 0) continue;

      const ox = boss.laserOriginX[i] - camX;
      const oy = boss.laserOriginY[i] - camY;
      const dx = boss.laserDirX[i];
      const dy = boss.laserDirY[i];
      const perpX = -dy;
      const perpY = dx;
      const len = boss.laserLen[i];
      const segLen = len / (nodeCount - 1);
      const seed = hash2i(i * 97 + boilTick * 13, st * 31 + 7);
      const sweepDir = boss.laserSweepDelta[i] >= 0 ? 1 : -1;

      if (st === BOSS_LASER_TELEGRAPH) {
        const locked = boss.laserLocked[i] === 1;
        const charge = 1 - boss.laserTimer[i] / Math.max(0.01, boss.laserDuration[i]);
        const jitterAmp = locked ? 3.5 : 5.5;
        nodesX[0] = ox;
        nodesY[0] = oy;
        for (let k = 1; k < nodeCount; k++) {
          const hk = hash2i(seed + k * 23, i * 19 + 3);
          const zig = (((hk & 0xff) / 255) - 0.5) * 2 * jitterAmp;
          const d = k * segLen;
          nodesX[k] = ox + dx * d + perpX * zig;
          nodesY[k] = oy + dy * d + perpY * zig;
        }
        for (let k = 0; k < nodeCount - 1; k++) {
          const ax = nodesX[k];
          const ay = nodesY[k];
          const bx = nodesX[k + 1];
          const by = nodesY[k + 1];
          if ((ax < -limX && bx < -limX) || (ax > limX && bx > limX) || (ay < -limY && by < -limY) || (ay > limY && by > limY)) continue;
          if (!locked && ((k + boilTick) & 2) === 0) continue;
          this.stampPixelLine(gfx, ax, ay, bx, by, 2, 4);
          drewAsh = true;
        }
        // Chispa acumulándose en la punta de la rama
        if (ox > -limX && ox < limX && oy > -limY && oy < limY) {
          this.stampPixelDiamond(gfx, ox, oy, 3 + charge * 6, 2);
          drewAsh = true;
        }
      } else if (st === BOSS_LASER_FIRE) {
        const elapsed = boss.laserDuration[i] - boss.laserTimer[i];
        const impactBoost = elapsed < 0.11 ? 3 : 0;
        const trailOff = -sweepDir * 4;
        const jagAmp = 10.5 + impactBoost * 0.8;

        nodesX[0] = ox;
        nodesY[0] = oy;
        for (let k = 1; k < nodeCount; k++) {
          const hk = hash2i(seed + k * 41, i * 29 + 11);
          const bigKink = (hk & 7) === 0 ? 1.75 : 1.0;
          const off = (((hk >>> 3) & 0xff) / 255 - 0.5) * 2 * jagAmp * bigKink;
          const d = k * segLen;
          nodesX[k] = ox + dx * d + perpX * off;
          nodesY[k] = oy + dy * d + perpY * off;
        }

        const ashSize = Math.round((boss.laserHalfW[i] * 2) + 2 + impactBoost);
        for (let k = 0; k < nodeCount - 1; k++) {
          const ax = nodesX[k] + perpX * trailOff;
          const ay = nodesY[k] + perpY * trailOff;
          const bx = nodesX[k + 1] + perpX * trailOff;
          const by = nodesY[k + 1] + perpY * trailOff;
          if ((ax < -limX && bx < -limX) || (ax > limX && bx > limX) || (ay < -limY && by < -limY) || (ay > limY && by > limY)) continue;
          this.stampPixelLine(gfx, ax, ay, bx, by, ashSize, Math.max(2, Math.floor(ashSize * 0.6)));
          drewAsh = true;

          // Ramas laterales de trueno en ceniza (píxeles finos que saltan del tronco)
          const hf = hash2i(seed + k * 71, 17);
          if ((hf & 3) === 0) {
            const side = (hf & 4) === 0 ? 1 : -1;
            const bAng = Math.atan2(dy, dx) + side * (0.48 + ((hf >>> 4) & 7) * 0.08);
            const bLen = 18 + ((hf >>> 8) & 31);
            const midX = ax + Math.cos(bAng) * (bLen * 0.55) + perpX * (side * 4);
            const midY = ay + Math.sin(bAng) * (bLen * 0.55) + perpY * (side * 4);
            const endX = ax + Math.cos(bAng + side * 0.25) * bLen;
            const endY = ay + Math.sin(bAng + side * 0.25) * bLen;
            this.stampPixelLine(gfx, ax, ay, midX, midY, 2, 2);
            this.stampPixelLine(gfx, midX, midY, endX, endY, 1, 2);
          }
        }

        // Chispas cuadradas sueltas desprendiéndose alrededor del barrido
        for (let sp = 0; sp < 14; sp++) {
          const hs = hash2i(seed + sp * 53, 89);
          const sd = 20 + ((hs & 0xff) / 255) * (len * 0.65);
          const sOff = (((hs >>> 8) & 0xff) / 255 - 0.5) * 38;
          const sx = Math.round(ox + dx * sd + perpX * sOff);
          const sy = Math.round(oy + dy * sd + perpY * sOff);
          if (sx < -limX || sx > limX || sy < -limY || sy > limY) continue;
          const ss = (hs & 3) === 0 ? 3 : 2;
          gfx.rect(sx, sy, ss, ss);
          drewAsh = true;
        }
      } else if (st === BOSS_LASER_FADE) {
        // Fractura: el rayo se parte en bloques flotantes que se desvanecen
        const ratio = Math.max(0, boss.laserTimer[i] / Math.max(0.01, boss.laserDuration[i]));
        const block = Math.max(2, Math.round(4 * ratio));
        for (let k = 0; k < nodeCount - 1; k++) {
          const hk = hash2i(seed + k * 37, 23);
          if (((hk & 0xff) / 255) > ratio + 0.15) continue;
          const d0 = k * segLen;
          const off = (((hk >>> 8) & 0xff) / 255 - 0.5) * 26 * (1.2 - ratio);
          const sx = Math.round(ox + dx * d0 + perpX * off);
          const sy = Math.round(oy + dy * d0 + perpY * off);
          if (sx < -limX || sx > limX || sy < -limY || sy > limY) continue;
          gfx.rect(sx, sy, block * 2, block);
          drewAsh = true;
        }
      }
    }
    if (drewAsh) {
      gfx.fill(HEX_RIM_STIPPLE);
    }

    // Pase 2: núcleo eléctrico blanco puro (#FAF7F4) macizo y dentado encima
    let drewWhite = false;
    for (let i = 0; i < BOSS_MAX_LASERS; i++) {
      const st = boss.laserState[i];
      if (st === 0) continue;

      const ox = boss.laserOriginX[i] - camX;
      const oy = boss.laserOriginY[i] - camY;
      const dx = boss.laserDirX[i];
      const dy = boss.laserDirY[i];
      const perpX = -dy;
      const perpY = dx;
      const len = boss.laserLen[i];
      const segLen = len / (nodeCount - 1);
      const seed = hash2i(i * 97 + boilTick * 13, st * 31 + 7);

      if (st === BOSS_LASER_TELEGRAPH) {
        const locked = boss.laserLocked[i] === 1;
        const charge = 1 - boss.laserTimer[i] / Math.max(0.01, boss.laserDuration[i]);
        const flashOn = (boilTick + i) & 1;

        if (locked && flashOn === 0) {
          for (let k = 1; k < nodeCount; k += 2) {
            const hk = hash2i(seed + k * 23, i * 19 + 3);
            const zig = (((hk & 0xff) / 255) - 0.5) * 6;
            const d0 = (k - 1) * segLen;
            const d1 = k * segLen;
            this.stampPixelLine(
              gfx,
              ox + dx * d0,
              oy + dy * d0,
              ox + dx * d1 + perpX * zig,
              oy + dy * d1 + perpY * zig,
              2,
              4
            );
            drewWhite = true;
          }
        }
        if (ox > -limX && ox < limX && oy > -limY && oy < limY) {
          this.stampPixelDiamond(gfx, ox, oy, 2 + charge * 4, 2);
          drewWhite = true;
        }
      } else if (st === BOSS_LASER_FIRE) {
        const elapsed = boss.laserDuration[i] - boss.laserTimer[i];
        const impactBoost = elapsed < 0.11 ? 3 : 0;
        const jagAmp = 10.5 + impactBoost * 0.8;

        nodesX[0] = ox;
        nodesY[0] = oy;
        for (let k = 1; k < nodeCount; k++) {
          const hk = hash2i(seed + k * 41, i * 29 + 11);
          const bigKink = (hk & 7) === 0 ? 1.75 : 1.0;
          const off = (((hk >>> 3) & 0xff) / 255 - 0.5) * 2 * jagAmp * bigKink;
          const d = k * segLen;
          nodesX[k] = ox + dx * d + perpX * off;
          nodesY[k] = oy + dy * d + perpY * off;
        }

        const coreSize = Math.round(boss.laserHalfW[i] * 1.65 + impactBoost);
        for (let k = 0; k < nodeCount - 1; k++) {
          const ax = nodesX[k];
          const ay = nodesY[k];
          const bx = nodesX[k + 1];
          const by = nodesY[k + 1];
          if ((ax < -limX && bx < -limX) || (ax > limX && bx > limX) || (ay < -limY && by < -limY) || (ay > limY && by > limY)) continue;

          // Pequeña variación orgánica de grosor por segmento (aspecto de descarga real)
          const wJitter = (k + boilTick) % 3 === 0 ? 1 : 0;
          const segSize = Math.max(3, coreSize + wJitter);
          this.stampPixelLine(gfx, ax, ay, bx, by, segSize, Math.max(2, Math.floor(segSize * 0.55)));
          drewWhite = true;

          // Micro-ramificaciones blancas vivas desde los codos del rayo
          const hf = hash2i(seed + k * 71, 17);
          if ((hf & 7) === 0) {
            const side = (hf & 8) === 0 ? 1 : -1;
            const bAng = Math.atan2(dy, dx) + side * (0.45 + ((hf >>> 4) & 7) * 0.08);
            const bLen = 14 + ((hf >>> 8) & 15);
            this.stampPixelLine(gfx, ax, ay, ax + Math.cos(bAng) * bLen, ay + Math.sin(bAng) * bLen, 2, 3);
          }
        }

        // Estallido macizo en píxeles duros donde el rayo nace de la rama del coloso
        if (ox > -limX && ox < limX && oy > -limY && oy < limY) {
          this.stampPixelDiamond(gfx, ox, oy, 10 + impactBoost * 2.5, 2);
          drewWhite = true;
        }
      } else if (st === BOSS_LASER_FADE) {
        const ratio = Math.max(0, boss.laserTimer[i] / Math.max(0.01, boss.laserDuration[i]));
        if (ratio > 0.35) {
          const bSize = Math.max(2, Math.round(5 * ratio));
          for (let k = 0; k < nodeCount - 1; k += 2) {
            const hk = hash2i(seed + k * 31, 47);
            if ((hk & 1) === 0) continue;
            const d0 = k * segLen;
            const off = (((hk >>> 4) & 0xff) / 255 - 0.5) * 18;
            const sx = Math.round(ox + dx * d0 + perpX * off);
            const sy = Math.round(oy + dy * d0 + perpY * off);
            if (sx < -limX || sx > limX || sy < -limY || sy > limY) continue;
            gfx.rect(sx, sy, bSize, bSize);
            drewWhite = true;
          }
        }
      }
    }
    if (drewWhite) {
      gfx.fill(HEX_WORM_WHITE);
    }
  }

  private drawMutationFx(
    fx: MutationFxPool,
    creature: Creature,
    camX: number,
    camY: number,
    t: number
  ): void {
    const gfx = this.mutationFxGfx;
    if (!gfx || !this.dbgShowMutFx) return;

    const showAura = creature.shadowPulseRank > 0;
    const hasSaws = fx.sawBladeCount > 0;
    const hasContent =
      showAura ||
      hasSaws ||
      fx.activeArcCount > 0 ||
      fx.activeNeuralCount > 0 ||
      fx.activeWaveCount > 0 ||
      fx.activeRibCount > 0 ||
      fx.activeMawCount > 0 ||
      fx.activeVortexCount > 0 ||
      fx.eyeActiveCount > 0 ||
      fx.activeLarvaCount > 0;
    if (!hasContent) {
      if (this.mutationFxHadContent) {
        gfx.clear();
        this.mutationFxHadContent = false;
      }
      return;
    }

    gfx.clear();
    this.mutationFxHadContent = true;

    const limX = this.halfW + 140;
    const limY = this.halfH + 140;
    const boilTick = (t * 22) | 0;

    // 0. Perímetro sutil del Pulso de sombra alrededor de Umbra
    if (showAura) {
      const cx = creature.x - camX;
      const cy = creature.y - camY;
      const auraIdx = Math.min(SHADOW_PULSE_RADIUS_TABLE.length - 1, creature.shadowPulseRank);
      const auraR = SHADOW_PULSE_RADIUS_TABLE[auraIdx];
      const dots = Math.max(18, Math.min(44, Math.round(auraR * 0.42)));
      const rot = t * 0.35;
      for (let d = 0; d < dots; d++) {
        const a = rot + (d / dots) * Math.PI * 2;
        gfx.rect(Math.round(cx + Math.cos(a) * auraR), Math.round(cy + Math.sin(a) * auraR), 1.5, 1.5);
      }
      gfx.fill(HEX_BONE_GRAIN);
    }

    // 0b. Halo de humo/sombra roto para Fauces abisales, Agujero de tinta y Ojos centinela
    if (
      fx.activeMawCount > 0 ||
      fx.activeVortexCount > 0 ||
      fx.eyeActiveCount > 0
    ) {
      let drewMist = false;
      for (let i = 0; i < MAW_POOL_SIZE; i++) {
        const st = fx.mawState[i];
        if (st === 0) continue;
        const mx = fx.mawX[i] - camX;
        const my = fx.mawY[i] - camY;
        if (mx < -limX || mx > limX || my < -limY || my > limY) continue;

        const ang = fx.mawAng[i];
        const range = fx.mawRange[i];
        const halfArc = fx.mawHalfArc[i];
        const prog = 1 - Math.max(0, fx.mawTimer[i] / Math.max(0.01, fx.mawDuration[i]));
        const fade = st === 1 ? 0.55 + prog * 0.45 : Math.max(0, 1 - prog);
        if (fade <= 0.05) continue;

        const jawOpen = st === 1 ? 0.7 + prog * 0.3 : Math.max(0, 1 - prog * 3.8);
        const jawSpread = halfArc * (0.12 + jawOpen * 0.88);
        const samples = Math.round(9 * fade) + 5;

        for (const side of [-1, 1]) {
          for (let s = 0; s < samples; s++) {
            const h = hash2i(i * 131 + s * 37 + boilTick * 17, side > 0 ? 11 : 23);
            const u = ((h & 0xff) / 255);
            const a = ang + side * jawSpread * (1 - u * 0.46) + ((((h >>> 8) & 0x3f) / 63) - 0.5) * 0.22;
            const rr = 12 + (range - 10) * u + ((((h >>> 14) & 0x1f) / 31) - 0.5) * 14;
            const px = Math.round(mx + Math.cos(a) * rr);
            const py = Math.round(my + Math.sin(a) * rr);
            const sz = ((h >>> 20) & 3) === 0 ? 3 : 2;
            gfx.rect(px, py, sz, sz);
            drewMist = true;
          }
        }
      }

      // Agujero de tinta: espiral de polvo sombrío girando hacia el abismo
      for (let i = 0; i < VORTEX_POOL_SIZE; i++) {
        const st = fx.vortexState[i];
        if (st === 0) continue;
        const vx = fx.vortexX[i] - camX;
        const vy = fx.vortexY[i] - camY;
        if (vx < -limX || vx > limX || vy < -limY || vy > limY) continue;
        const pullR = fx.vortexPullR[i];
        const prog = 1 - Math.max(0, fx.vortexTimer[i] / Math.max(0.01, fx.vortexDuration[i]));
        if (st === 1) {
          const rot = t * 2.8 + i * 1.9;
          const arms = 3;
          const pts = 5;
          for (let aIdx = 0; aIdx < arms; aIdx++) {
            const baseA = rot + (aIdx / arms) * Math.PI * 2;
            for (let p = 0; p < pts; p++) {
              const u = p / (pts - 1);
              const rr = pullR * (0.18 + u * 0.78);
              const a = baseA + u * 1.55;
              const j = ((hash2i(i * 41 + aIdx * 17 + p * 7 + boilTick, 29) & 3) - 1.5) * 2.2;
              const px = Math.round(vx + Math.cos(a) * (rr + j));
              const py = Math.round(vy + Math.sin(a) * (rr + j));
              const sz = u < 0.35 ? 3 : 2;
              gfx.rect(px, py, sz, sz);
              drewMist = true;
            }
          }
        } else if (st === 2) {
          const popR = pullR * (0.28 + prog * 0.78);
          const count = 12;
          for (let s = 0; s < count; s++) {
            const h = hash2i(i * 73 + s * 29 + boilTick, 53);
            const a = (s / count) * Math.PI * 2 + (((h & 0xf) / 15) - 0.5) * 0.2;
            const rr = popR + (((h >>> 4) & 0x1f) / 31 - 0.5) * 14;
            gfx.rect(Math.round(vx + Math.cos(a) * rr), Math.round(vy + Math.sin(a) * rr), 3, 3);
            drewMist = true;
          }
        }
      }

      // Ojo centinela: halo mínimo de bruma alrededor del ojo flotante
      for (let i = 0; i < fx.eyeActiveCount; i++) {
        const ex = fx.eyeX[i] - camX;
        const ey = fx.eyeY[i] - camY;
        if (ex < -limX || ex > limX || ey < -limY || ey > limY) continue;
        for (let m = 0; m < 6; m++) {
          const h = hash2i(i * 37 + m * 19 + boilTick * 3, 61);
          const a = (m / 6) * Math.PI * 2 + t * 2.2 + i;
          const r = 7 + (h & 3);
          gfx.rect(Math.round(ex + Math.cos(a) * r) - 1, Math.round(ey + Math.sin(a) * r) - 1, 2, 2);
          drewMist = true;
        }
      }

      if (drewMist) {
        gfx.fill(HEX_TRENCH_DARK);
      }
    }

    // 1. Pase tinta negra (#040405): fundas duras de ondas, arcos en cadena, telegrafiados y troncos neurales
    let drewInk = false;

    // Órbita cortante en GPU (masas orgánicas con estela líquida; cero costo en buffer metaball CPU)
    if (hasSaws && !creature.transcended) {
      const bCount = fx.sawBladeCount;
      const baseR = fx.sawBladeR;
      const crx = creature.x;
      const cry = creature.y;
      for (let b = 0; b < bCount; b++) {
        const ox = fx.sawX[b];
        const oy = fx.sawY[b];
        const dxO = ox - crx;
        const dyO = oy - cry;
        const orbR = Math.sqrt(dxO * dxO + dyO * dyO) || 1;
        const orbAng = Math.atan2(dyO, dxO);
        const pulse = 1 + Math.sin(t * 7.2 + b * 2.15) * 0.14;
        const coreR = baseR * 0.85 * pulse;
        const bx = ox - camX;
        const by = oy - camY;
        const tailA = orbAng - 0.34;
        const tailX = crx + Math.cos(tailA) * orbR - camX;
        const tailY = cry + Math.sin(tailA) * orbR - camY;
        this.stampPixelLine(gfx, tailX, tailY, bx, by, coreR * 0.82, 4);
        this.stampPixelDiamond(gfx, bx, by, coreR, 2);
        const lAng = t * 4.4 + b * 1.9;
        this.stampPixelDiamond(
          gfx,
          bx + Math.cos(lAng) * (coreR * 0.55),
          by + Math.sin(lAng) * (coreR * 0.55),
          coreR * 0.58,
          2
        );
        drewInk = true;
      }
    }

    for (let i = 0; i < SHADOW_WAVE_POOL_SIZE; i++) {
      if (fx.waveActive[i] === 0) continue;
      const cx = fx.waveX[i] - camX;
      const cy = fx.waveY[i] - camY;
      const r = fx.waveRadius[i];
      if (cx + r < -limX || cx - r > limX || cy + r < -limY || cy - r > limY) continue;
      const segs = 14;
      const stepA = (Math.PI * 2) / segs;
      let px = cx + r;
      let py = cy;
      for (let s = 1; s <= segs; s++) {
        const a = s * stepA;
        const j = s === segs ? 0 : ((hash2i(s * 17 + boilTick, i * 13) & 3) - 1.5) * 1.8;
        const qx = cx + Math.cos(a) * (r + j);
        const qy = cy + Math.sin(a) * (r + j);
        this.stampPixelLine(gfx, px, py, qx, qy, 3, 4);
        px = qx;
        py = qy;
      }
      drewInk = true;
    }

    for (let i = 0; i < CHAIN_ARC_POOL_SIZE; i++) {
      if (fx.arcActive[i] === 0) continue;
      const x1 = fx.arcX1[i] - camX;
      const y1 = fx.arcY1[i] - camY;
      const x2 = fx.arcX2[i] - camX;
      const y2 = fx.arcY2[i] - camY;
      if (
        (x1 < -limX && x2 < -limX) ||
        (x1 > limX && x2 > limX) ||
        (y1 < -limY && y2 < -limY) ||
        (y1 > limY && y2 > limY)
      ) {
        continue;
      }
      const dx = x2 - x1;
      const dy = y2 - y1;
      const len = Math.sqrt(dx * dx + dy * dy) || 1;
      const nx = -dy / len;
      const ny = dx / len;
      const segs = 5;
      const seed = fx.arcSeed[i] ^ (boilTick * 2654435761);
      let px = x1;
      let py = y1;
      for (let k = 1; k <= segs; k++) {
        const u = k / segs;
        let qx = x1 + dx * u;
        let qy = y1 + dy * u;
        if (k < segs) {
          const hk = hash2i(seed + k * 29, i * 11 + 5);
          const off = (((hk & 0xff) / 255) - 0.5) * Math.min(18, len * 0.36);
          qx += nx * off;
          qy += ny * off;
        }
        this.stampPixelLine(gfx, px, py, qx, qy, 4, 3);
        px = qx;
        py = qy;
      }
      this.stampPixelDiamond(gfx, x2, y2, 4, 2);
      drewInk = true;
    }

    for (let i = 0; i < NEURAL_POOL_SIZE; i++) {
      const st = fx.neuralState[i];
      if (st === 0) continue;
      const tx = fx.neuralX[i] - camX;
      const ty = fx.neuralY[i] - camY;
      if (tx < -limX || tx > limX || ty < -limY || ty > limY) continue;
      const r = fx.neuralRadius[i];

      if (st === 1) {
        // Telegrafiado: diana angular de fisuras en píxel duro cerrándose al centro
        const prog = 1 - Math.max(0, fx.neuralTimer[i] / Math.max(0.01, fx.neuralDuration[i]));
        const ringR = r * (1.0 - prog * 0.55);
        const steps = Math.max(12, Math.min(28, Math.round(ringR * 0.4)));
        for (let s = 0; s < steps; s += 2) {
          const a = (s / steps) * Math.PI * 2;
          gfx.rect(Math.round(tx + Math.cos(a) * ringR) - 1, Math.round(ty + Math.sin(a) * ringR) - 1, 2, 2);
        }
        this.stampPixelDiamond(gfx, tx, ty, 4 + prog * 6, 3);
        drewInk = true;
      } else if (st === 2) {
        // Impacto neural: tronco biomecánico bajando desde la oscuridad superior
        const ox = tx + fx.neuralOriginOffsetX[i];
        const oy = Math.max(-this.halfH - 40, ty - (this.halfH + 120));
        const dx = tx - ox;
        const dy = ty - oy;
        const len = Math.sqrt(dx * dx + dy * dy) || 1;
        const nx = -dy / len;
        const ny = dx / len;
        const nodes = 11;
        const seed = fx.neuralSeed[i] + boilTick * 73;
        let px = ox;
        let py = oy;
        for (let k = 1; k <= nodes; k++) {
          const u = k / nodes;
          let qx = ox + dx * u;
          let qy = oy + dy * u;
          if (k < nodes) {
            const hk = hash2i(seed + k * 41, i * 19);
            const off = (((hk & 0xff) / 255) - 0.5) * 44;
            qx += nx * off;
            qy += ny * off;
          }
          this.stampPixelLine(gfx, px, py, qx, qy, 8, 4);
          if (k > 2 && k < nodes - 1 && (k & 1) === 0) {
            const hb = hash2i(seed + k * 83, 7);
            const side = (hb & 1) === 0 ? 1 : -1;
            const bLen = 22 + ((hb >>> 2) & 31);
            const bx = qx + nx * side * bLen + (dx / len) * 14;
            const by = qy + ny * side * bLen + (dy / len) * 14;
            this.stampPixelLine(gfx, qx, qy, bx, by, 4, 3);
          }
          px = qx;
          py = qy;
        }
        this.stampPixelDiamond(gfx, tx, ty, Math.max(12, r * 0.42), 4);
        drewInk = true;
      }
    }

    // Lote 2 pase tinta: costillas del suelo y fauces de sombra rota (desgarradas, sin bloques sólidos)
    for (let i = 0; i < RIB_POOL_SIZE; i++) {
      const st = fx.ribState[i];
      if (st === 0) continue;
      const sx = fx.ribX[i] - camX;
      const sy = fx.ribY[i] - camY;
      if (sx < -limX || sx > limX || sy < -limY || sy > limY) continue;
      if (st === 1) {
        // Grieta anticipando el brote de la costilla
        gfx.rect(Math.round(sx) - 2, Math.round(sy) - 2, 4, 4);
        drewInk = true;
      } else if (st === 2) {
        const ratio = Math.max(0, fx.ribTimer[i] / Math.max(0.01, fx.ribDuration[i]));
        const pop = ratio > 0.82 ? (1 - ratio) / 0.18 : Math.min(1, ratio * 1.6);
        const h = fx.ribHeight[i] * pop;
        const leanX = Math.cos(fx.ribAng[i]) * (h * 0.35);
        const tipX = sx + leanX;
        const tipY = sy - h;
        this.stampPixelDiamond(gfx, sx, sy, 5, 2);
        this.stampPixelLine(gfx, sx - 2, sy, tipX, tipY, 6, 3);
        this.stampPixelLine(gfx, sx + 2, sy, tipX, tipY, 5, 3);
        drewInk = true;
      }
    }

    for (let i = 0; i < MAW_POOL_SIZE; i++) {
      const st = fx.mawState[i];
      if (st === 0) continue;
      const mx = fx.mawX[i] - camX;
      const my = fx.mawY[i] - camY;
      if (mx < -limX || mx > limX || my < -limY || my > limY) continue;

      const ang = fx.mawAng[i];
      const range = fx.mawRange[i];
      const halfArc = fx.mawHalfArc[i];
      const prog = 1 - Math.max(0, fx.mawTimer[i] / Math.max(0.01, fx.mawDuration[i]));
      const fade = st === 1 ? 0.65 + prog * 0.35 : Math.max(0, 1 - prog * 1.15);
      if (fade <= 0.04) continue;

      const jawOpen = st === 1 ? 0.7 + prog * 0.3 : Math.max(0, 1 - prog * 3.8);
      const jawSpread = halfArc * (0.1 + jawOpen * 0.9);
      const wisps = 9;

      // Curvas desgarradas de humo/tinta negra con colmillos de sombra que se cierran y se deshacen
      for (const side of [-1, 1]) {
        for (let s = 0; s < wisps; s++) {
          const u = s / (wisps - 1);
          const h = hash2i(i * 97 + s * 41 + boilTick * 13, side > 0 ? 5 : 19);
          // Disolución progresiva al cerrar
          if (st === 2 && ((h & 0xff) / 255) > fade * 1.15) continue;

          const a = ang + side * jawSpread * (1 - u * 0.45);
          const jitterR = (((h >>> 8) & 0x1f) / 31 - 0.5) * 6;
          const rr = 12 + (range - 12) * u + jitterR;
          const qx = mx + Math.cos(a) * rr;
          const qy = my + Math.sin(a) * rr;

          const sz = (st === 2 && prog < 0.25) ? 4 : (((h >>> 13) & 3) === 0 ? 3 : 2);
          gfx.rect(Math.round(qx) - (sz >> 1), Math.round(qy) - (sz >> 1), sz, sz);

          // Motas sueltas de sombra hacia el exterior
          if ((h & 1) === 0) {
            const outA = a + side * (0.15 + ((h >>> 15) & 7) * 0.04);
            const outR = rr + 4 + ((h >>> 18) & 7);
            gfx.rect(
              Math.round(mx + Math.cos(outA) * outR),
              Math.round(my + Math.sin(outA) * outR),
              2,
              2
            );
          }

          // Hilachas finas de colmillo negro apuntando hacia dentro de la mordida
          if (s > 1 && s < wisps - 1 && (s % 2) === 0) {
            const fangLen = (6 + (h & 7)) * fade * (st === 2 && prog < 0.35 ? 1.45 : 1.0);
            const inX = Math.cos(a - side * 1.35);
            const inY = Math.sin(a - side * 1.35);
            this.stampPixelLine(gfx, qx, qy, qx + inX * fangLen, qy + inY * fangLen, 2, 2);
          }
        }
      }

      // En el instante del cierre: grieta de sombra quebrada en el centro del mordisco
      if (st === 2 && prog < 0.38) {
        const cx = mx + Math.cos(ang) * (range * 0.56);
        const cy = my + Math.sin(ang) * (range * 0.56);
        const spread = 16 + prog * 48;
        for (let d = 0; d < 10; d++) {
          const hd = hash2i(i * 53 + d * 29 + boilTick * 7, 41);
          const da = ang + (((hd & 0xff) / 255) - 0.5) * 1.8;
          const dr = ((hd >>> 8) & 0xff) / 255 * spread;
          const dx = Math.round(cx + Math.cos(da) * dr);
          const dy = Math.round(cy + Math.sin(da) * dr);
          gfx.rect(dx, dy, (hd & 1) === 0 ? 3 : 2, 2);
        }
      }
      drewInk = true;
    }

    // Lote 3 pase tinta: Agujero de tinta, Ojo centinela, Eco gemelo y Parásitos buscadores
    for (let i = 0; i < VORTEX_POOL_SIZE; i++) {
      const st = fx.vortexState[i];
      if (st === 0) continue;
      const vx = fx.vortexX[i] - camX;
      const vy = fx.vortexY[i] - camY;
      if (vx < -limX || vx > limX || vy < -limY || vy > limY) continue;
      const pullR = fx.vortexPullR[i];
      const prog = 1 - Math.max(0, fx.vortexTimer[i] / Math.max(0.01, fx.vortexDuration[i]));

      if (st === 1) {
        const pulse = Math.sin(t * 9 + i * 2.3) * 1.5;
        const coreR = Math.max(6, Math.min(13, pullR * 0.14) + pulse);
        this.stampPixelDiamond(gfx, vx, vy, coreR, 2);
        const rot = t * 4.2 + i * 2.1;
        const arms = 3;
        for (let aIdx = 0; aIdx < arms; aIdx++) {
          const baseA = rot + (aIdx / arms) * Math.PI * 2;
          for (let p = 0; p < 5; p++) {
            const u = p / 4;
            const rr = coreR + 3 + u * (pullR * 0.62);
            const a = baseA + u * 1.45;
            const sz = u < 0.4 ? 3 : 2;
            gfx.rect(Math.round(vx + Math.cos(a) * rr) - 1, Math.round(vy + Math.sin(a) * rr) - 1, sz, sz);
          }
        }
      } else if (st === 2) {
        const burstR = pullR * (0.2 + prog * 0.72);
        for (let s = 0; s < 16; s++) {
          const h = hash2i(i * 89 + s * 31 + boilTick, 97);
          const a = (s / 16) * Math.PI * 2 + (((h & 0xf) / 15) - 0.5) * 0.25;
          const r0 = Math.max(4, burstR * 0.55);
          const r1 = burstR + ((h >>> 4) & 7);
          this.stampPixelLine(gfx, vx + Math.cos(a) * r0, vy + Math.sin(a) * r0, vx + Math.cos(a) * r1, vy + Math.sin(a) * r1, 3, 2);
        }
        if (prog < 0.55) {
          this.stampPixelDiamond(gfx, vx, vy, 12 * (1 - prog * 1.4), 2);
        }
      }
      drewInk = true;
    }

    for (let i = 0; i < fx.eyeActiveCount; i++) {
      const ex = fx.eyeX[i] - camX;
      const ey = fx.eyeY[i] - camY;
      if (ex < -limX || ex > limX || ey < -limY || ey > limY) continue;
      // Cuenco negro orgánico + hilachas colgantes debajo del ojo
      gfx.rect(Math.round(ex) - 6, Math.round(ey) - 3, 12, 6);
      gfx.rect(Math.round(ex) - 4, Math.round(ey) - 5, 8, 10);
      const sway = Math.sin(t * 7 + i * 2.4) * 2;
      gfx.rect(Math.round(ex - 3 + sway * 0.5), Math.round(ey) + 5, 2, 3);
      gfx.rect(Math.round(ex + 1 - sway * 0.4), Math.round(ey) + 5, 2, 4);
      gfx.rect(Math.round(ex + sway), Math.round(ey) + 8, 1, 2);
      drewInk = true;
    }

    for (let i = 0; i < LARVA_POOL_SIZE; i++) {
      if (fx.larvaActive[i] === 0) continue;
      const lx = fx.larvaX[i] - camX;
      const ly = fx.larvaY[i] - camY;
      if (lx < -limX || lx > limX || ly < -limY || ly > limY) continue;
      const vx = fx.larvaVx[i];
      const vy = fx.larvaVy[i];
      const vLen = Math.sqrt(vx * vx + vy * vy) || 1;
      const bx = -vx / vLen;
      const by = -vy / vLen;
      const px = -by;
      const py = bx;
      const ph = t * 18 + fx.larvaPhase[i];
      // Cabeza compacta + 3 segmentos de cola serpenteando
      gfx.rect(Math.round(lx) - 2, Math.round(ly) - 2, 4, 4);
      for (let seg = 1; seg <= 3; seg++) {
        const dist = seg * 3.1;
        const wag = Math.sin(ph - seg * 1.35) * (0.9 + seg * 0.55);
        const sx = Math.round(lx + bx * dist + px * wag);
        const sy = Math.round(ly + by * dist + py * wag);
        const sz = seg < 3 ? 2 : 1;
        gfx.rect(sx - (sz >> 1), sy - (sz >> 1), sz, sz);
      }
      drewInk = true;
    }

    if (drewInk) {
      gfx.fill(HEX_INK);
    }

    // 2. Pase blanco hueso (#FAF7F4): núcleos de energía dura para máximo contraste en B&N
    let drewWhite = false;

    if (hasSaws && creature.transcended) {
      const bCount = fx.sawBladeCount;
      const baseR = fx.sawBladeR;
      const crx = creature.x;
      const cry = creature.y;
      for (let b = 0; b < bCount; b++) {
        const ox = fx.sawX[b];
        const oy = fx.sawY[b];
        const dxO = ox - crx;
        const dyO = oy - cry;
        const orbR = Math.sqrt(dxO * dxO + dyO * dyO) || 1;
        const orbAng = Math.atan2(dyO, dxO);
        const pulse = 1 + Math.sin(t * 7.2 + b * 2.15) * 0.14;
        const coreR = baseR * 0.85 * pulse;
        const bx = ox - camX;
        const by = oy - camY;
        const tailA = orbAng - 0.34;
        const tailX = crx + Math.cos(tailA) * orbR - camX;
        const tailY = cry + Math.sin(tailA) * orbR - camY;
        this.stampPixelLine(gfx, tailX, tailY, bx, by, coreR * 0.82, 4);
        this.stampPixelDiamond(gfx, bx, by, coreR, 2);
        const lAng = t * 4.4 + b * 1.9;
        this.stampPixelDiamond(
          gfx,
          bx + Math.cos(lAng) * (coreR * 0.55),
          by + Math.sin(lAng) * (coreR * 0.55),
          coreR * 0.58,
          2
        );
        drewWhite = true;
      }
    }

    for (let i = 0; i < SHADOW_WAVE_POOL_SIZE; i++) {
      if (fx.waveActive[i] === 0) continue;
      const lifeRatio = fx.waveLife[i] / Math.max(0.01, fx.waveMaxLife[i]);
      if (lifeRatio < 0.22) continue;
      const cx = fx.waveX[i] - camX;
      const cy = fx.waveY[i] - camY;
      const r = Math.max(4, fx.waveRadius[i] - 2);
      if (cx + r < -limX || cx - r > limX || cy + r < -limY || cy - r > limY) continue;
      const segs = 12;
      const stepA = (Math.PI * 2) / segs;
      for (let s = 0; s < segs; s += 2) {
        const a0 = s * stepA;
        const a1 = (s + 1) * stepA;
        this.stampPixelLine(
          gfx,
          cx + Math.cos(a0) * r,
          cy + Math.sin(a0) * r,
          cx + Math.cos(a1) * r,
          cy + Math.sin(a1) * r,
          2,
          4
        );
      }
      drewWhite = true;
    }

    for (let i = 0; i < CHAIN_ARC_POOL_SIZE; i++) {
      if (fx.arcActive[i] === 0) continue;
      const lifeRatio = fx.arcLife[i] / Math.max(0.01, fx.arcMaxLife[i]);
      if (lifeRatio < 0.25) continue;
      const x1 = fx.arcX1[i] - camX;
      const y1 = fx.arcY1[i] - camY;
      const x2 = fx.arcX2[i] - camX;
      const y2 = fx.arcY2[i] - camY;
      if (
        (x1 < -limX && x2 < -limX) ||
        (x1 > limX && x2 > limX) ||
        (y1 < -limY && y2 < -limY) ||
        (y1 > limY && y2 > limY)
      ) {
        continue;
      }
      const dx = x2 - x1;
      const dy = y2 - y1;
      const len = Math.sqrt(dx * dx + dy * dy) || 1;
      const nx = -dy / len;
      const ny = dx / len;
      const segs = 5;
      const seed = fx.arcSeed[i] ^ (boilTick * 2654435761);
      let px = x1;
      let py = y1;
      for (let k = 1; k <= segs; k++) {
        const u = k / segs;
        let qx = x1 + dx * u;
        let qy = y1 + dy * u;
        if (k < segs) {
          const hk = hash2i(seed + k * 29, i * 11 + 5);
          const off = (((hk & 0xff) / 255) - 0.5) * Math.min(18, len * 0.36);
          qx += nx * off;
          qy += ny * off;
        }
        this.stampPixelLine(gfx, px, py, qx, qy, 2, 3);
        px = qx;
        py = qy;
      }
      gfx.rect(Math.round(x2) - 2, Math.round(y2) - 2, 4, 4);
      drewWhite = true;
    }

    for (let i = 0; i < NEURAL_POOL_SIZE; i++) {
      const st = fx.neuralState[i];
      if (st === 0) continue;
      const tx = fx.neuralX[i] - camX;
      const ty = fx.neuralY[i] - camY;
      if (tx < -limX || tx > limX || ty < -limY || ty > limY) continue;
      const r = fx.neuralRadius[i];

      if (st === 1) {
        if ((boilTick & 1) === 0) {
          gfx.rect(Math.round(tx) - 2, Math.round(ty) - 2, 4, 4);
          drewWhite = true;
        }
      } else if (st === 2) {
        const lifeRatio = fx.neuralTimer[i] / Math.max(0.01, fx.neuralDuration[i]);
        if (lifeRatio < 0.25) continue;
        const ox = tx + fx.neuralOriginOffsetX[i];
        const oy = Math.max(-this.halfH - 40, ty - (this.halfH + 120));
        const dx = tx - ox;
        const dy = ty - oy;
        const len = Math.sqrt(dx * dx + dy * dy) || 1;
        const nx = -dy / len;
        const ny = dx / len;
        const nodes = 11;
        const seed = fx.neuralSeed[i] + boilTick * 73;
        let px = ox;
        let py = oy;
        for (let k = 1; k <= nodes; k++) {
          const u = k / nodes;
          let qx = ox + dx * u;
          let qy = oy + dy * u;
          if (k < nodes) {
            const hk = hash2i(seed + k * 41, i * 19);
            const off = (((hk & 0xff) / 255) - 0.5) * 44;
            qx += nx * off;
            qy += ny * off;
          }
          this.stampPixelLine(gfx, px, py, qx, qy, lifeRatio > 0.65 ? 4 : 2, 4);
          px = qx;
          py = qy;
        }
        this.stampPixelDiamond(gfx, tx, ty, lifeRatio > 0.6 ? Math.max(8, r * 0.28) : 6, 3);
        drewWhite = true;
      }
    }

    // Lote 2 pase blanco hueso: solo espinas óseas (órbita y fauces ahora son 100% tinta/sombra negra)
    for (let i = 0; i < RIB_POOL_SIZE; i++) {
      if (fx.ribState[i] !== 2) continue;
      const sx = fx.ribX[i] - camX;
      const sy = fx.ribY[i] - camY;
      if (sx < -limX || sx > limX || sy < -limY || sy > limY) continue;
      const ratio = Math.max(0, fx.ribTimer[i] / Math.max(0.01, fx.ribDuration[i]));
      const pop = ratio > 0.82 ? (1 - ratio) / 0.18 : Math.min(1, ratio * 1.6);
      const h = fx.ribHeight[i] * pop;
      const leanX = Math.cos(fx.ribAng[i]) * (h * 0.35);
      const tipX = sx + leanX;
      const tipY = sy - h;
      this.stampPixelLine(gfx, sx, sy - 1, tipX, tipY, ratio > 0.65 ? 3 : 2, 2);
      drewWhite = true;
    }

    // Lote 3 pase blanco hueso: fisuras del agujero de tinta, esclerótica de ojos centinela, mirada del eco y chispa de larvas
    for (let i = 0; i < VORTEX_POOL_SIZE; i++) {
      const st = fx.vortexState[i];
      if (st === 0) continue;
      const vx = fx.vortexX[i] - camX;
      const vy = fx.vortexY[i] - camY;
      if (vx < -limX || vx > limX || vy < -limY || vy > limY) continue;
      const pullR = fx.vortexPullR[i];
      const prog = 1 - Math.max(0, fx.vortexTimer[i] / Math.max(0.01, fx.vortexDuration[i]));
      if (st === 1) {
        const coreR = Math.max(6, Math.min(13, pullR * 0.14));
        const rot = -t * 5.0 + i;
        for (let k = 0; k < 5; k++) {
          const a = rot + (k / 5) * Math.PI * 2;
          gfx.rect(Math.round(vx + Math.cos(a) * (coreR + 2)), Math.round(vy + Math.sin(a) * (coreR + 2)), 2, 2);
        }
        drewWhite = true;
      } else if (st === 2 && prog < 0.72) {
        this.stampPixelDiamond(gfx, vx, vy, 9 * (1 - prog * 0.8), 2);
        drewWhite = true;
      }
    }

    for (let i = 0; i < fx.eyeActiveCount; i++) {
      const ex = fx.eyeX[i] - camX;
      const ey = fx.eyeY[i] - camY;
      if (ex < -limX || ex > limX || ey < -limY || ey > limY) continue;
      const blinking = fx.eyeBlink[i] > 0.35;
      if (blinking) {
        gfx.rect(Math.round(ex) - 4, Math.round(ey), 8, 1);
      } else {
        gfx.rect(Math.round(ex) - 4, Math.round(ey) - 2, 8, 4);
        gfx.rect(Math.round(ex) - 2, Math.round(ey) - 3, 4, 6);
      }
      drewWhite = true;
    }

    for (let i = 0; i < LARVA_POOL_SIZE; i++) {
      if (fx.larvaActive[i] === 0) continue;
      const lx = fx.larvaX[i] - camX;
      const ly = fx.larvaY[i] - camY;
      if (lx < -limX || lx > limX || ly < -limY || ly > limY) continue;
      gfx.rect(Math.round(lx), Math.round(ly), 1, 1);
      drewWhite = true;
    }

    if (drewWhite) {
      gfx.fill(HEX_WORM_WHITE);
    }

    // 3. Pase final tinta: pupila vertical del Ojo centinela sobre la esclerótica blanca
    if (fx.eyeActiveCount > 0) {
      let drewPupil = false;
      for (let i = 0; i < fx.eyeActiveCount; i++) {
        if (fx.eyeBlink[i] > 0.35) continue;
        const ex = fx.eyeX[i] - camX;
        const ey = fx.eyeY[i] - camY;
        if (ex < -limX || ex > limX || ey < -limY || ey > limY) continue;
        const px = Math.round(ex + fx.eyeLookX[i] * 2.2);
        const py = Math.round(ey + fx.eyeLookY[i] * 1.1);
        gfx.rect(px - 1, py - 2, 2, 4);
        drewPupil = true;
      }
      if (drewPupil) {
        gfx.fill(HEX_INK);
      }
    }
  }

  private updateHordeSprites(
    enemies: EnemyPool,
    projectiles: ProjectilePool,
    camX: number,
    camY: number,
    t: number,
    lightRadius: number,
    edibleRatio: number,
    mutationFx?: MutationFxPool
  ): void {
    const atlas = this.atlas;
    if (!atlas) return;

    const eSprites = this.enemySprites;
    const wSprites = this.wormExtraSprites;
    const pSprites = this.projSprites;
    const bpSprites = this.brightProjSprites;

    const enemyCullR = lightRadius + 40;
    const enemyCullRSq = enemyCullR * enemyCullR;
    let drawn = 0;
    let culled = 0;
    let wormCursor = 0;

    for (let i = 0; i < enemies.capacity; i++) {
      const es = eSprites[i];
      if (enemies.active[i] === 0) {
        if (es.visible) es.visible = false;
        continue;
      }

      const ewx = enemies.x[i];
      const ewy = enemies.y[i];
      const ex = ewx - camX;
      const ey = ewy - camY;
      if (
        ex * ex + ey * ey > enemyCullRSq &&
        !this.isInsideTempLightRing(ewx, ewy, 28, mutationFx)
      ) {
        if (es.visible) es.visible = false;
        culled++;
        continue;
      }
      drawn++;

      const type = enemies.kind[i];
      const edible = enemies.hp[i] <= enemies.maxHp[i] * edibleRatio;
      const grabbed = enemies.state[i] === 1;
      const flash = enemies.hurtFlash[i] > 0;
      const jitterMag = grabbed ? 1.1 : edible ? 0.65 : 0;
      const jx = jitterMag > 0 ? Math.sin(t * 54 + i * 3) * jitterMag : 0;
      const jy = jitterMag > 0 ? Math.cos(t * 48 + i * 2) * jitterMag : 0;

      const boil = (((t * (edible || grabbed ? 14 : 11) + i) | 0) % ATLAS_BOIL_FRAMES);
      const state = flash ? 2 : edible ? 1 : 0;

      es.texture = atlas.getEnemyTexture(type, boil, state);
      es.position.set(ex + jx, ey + jy);
      es.rotation = enemies.angle[i];
      if (!es.visible) es.visible = true;

      if (type === ENEMY_SCRIB_WORM) {
        const s1x = enemies.seg1X[i] - camX + jx * 0.5;
        const s1y = enemies.seg1Y[i] - camY + jy * 0.5;
        if (wormCursor < WORM_EXTRA_POOL_SIZE) {
          const ws1 = wSprites[wormCursor++];
          ws1.texture = atlas.getEnemyTexture(ATLAS_WORM_MID_COL, boil, state);
          ws1.position.set(s1x, s1y);
          ws1.rotation = Math.atan2(ey - s1y, ex - s1x);
          if (!ws1.visible) ws1.visible = true;
        }
        if (wormCursor < WORM_EXTRA_POOL_SIZE) {
          const s2x = enemies.seg2X[i] - camX;
          const s2y = enemies.seg2Y[i] - camY;
          const ws2 = wSprites[wormCursor++];
          ws2.texture = atlas.getEnemyTexture(ATLAS_WORM_TAIL_COL, boil, state);
          ws2.position.set(s2x, s2y);
          ws2.rotation = Math.atan2(s1y - s2y, s1x - s2x);
          if (!ws2.visible) ws2.visible = true;
        }
      }
    }

    for (let w = wormCursor; w < WORM_EXTRA_POOL_SIZE; w++) {
      const ws = wSprites[w];
      if (ws.visible) ws.visible = false;
    }

    const dSprites = this.deathSprites;
    for (let d = 0; d < DEATH_POOL_SIZE; d++) {
      const ds = dSprites[d];
      if (enemies.deathActive[d] === 0) {
        if (ds.visible) ds.visible = false;
        continue;
      }
      const dwx = enemies.deathX[d];
      const dwy = enemies.deathY[d];
      const dx = dwx - camX;
      const dy = dwy - camY;
      if (
        dx * dx + dy * dy > enemyCullRSq &&
        !this.isInsideTempLightRing(dwx, dwy, 28, mutationFx)
      ) {
        if (ds.visible) ds.visible = false;
        continue;
      }
      const u = enemies.deathAge[d] / Math.max(0.01, enemies.deathDur[d]);
      const frame = Math.min(DEATH_FRAMES - 1, (u * DEATH_FRAMES) | 0);
      const pop = frame === 0 ? 1.06 : 1.0 + u * 0.22;
      const sc = enemies.deathScale[d] * pop;
      ds.texture = atlas.getDeathTexture(enemies.deathKind[d], frame);
      ds.position.set(dx, dy);
      ds.rotation = enemies.deathAng[d];
      ds.scale.set(sc, sc);
      if (!ds.visible) ds.visible = true;
    }

    const projCullR = lightRadius + 12;
    const projCullRSq = projCullR * projCullR;
    const vpCullX = this.halfW + 32;
    const vpCullY = this.halfH + 32;
    const pgSprites = this.projGlowSprites;
    const bpgSprites = this.brightProjGlowSprites;
    let pDrawn = 0;

    for (let i = 0; i < projectiles.capacity; i++) {
      const ps = pSprites[i];
      const pg = pgSprites[i];
      const bps = bpSprites[i];
      const bpg = bpgSprites[i];
      if (projectiles.active[i] === 0) {
        if (ps.visible) ps.visible = false;
        if (pg && pg.visible) pg.visible = false;
        if (bps && bps.visible) bps.visible = false;
        if (bpg && bpg.visible) bpg.visible = false;
        continue;
      }

      const pwx = projectiles.x[i];
      const pwy = projectiles.y[i];
      const px = pwx - camX;
      const py = pwy - camY;
      const isWhite = projectiles.isWhite[i] === 1;

      if (isWhite) {
        if (ps.visible) ps.visible = false;
        if (pg && pg.visible) pg.visible = false;
        if (px < -vpCullX || px > vpCullX || py < -vpCullY || py > vpCullY) {
          if (bps && bps.visible) bps.visible = false;
          if (bpg && bpg.visible) bpg.visible = false;
          continue;
        }
      } else {
        if (bps && bps.visible) bps.visible = false;
        if (bpg && bpg.visible) bpg.visible = false;
        if (
          px * px + py * py > projCullRSq &&
          !this.isInsideTempLightRing(pwx, pwy, 12, mutationFx)
        ) {
          if (ps.visible) ps.visible = false;
          if (pg && pg.visible) pg.visible = false;
          continue;
        }
      }
      pDrawn++;

      const vx = projectiles.vx[i];
      const vy = projectiles.vy[i];
      const speed = Math.sqrt(vx * vx + vy * vy);
      const ang = Math.atan2(vy, vx);
      const rad = projectiles.radius[i];
      const isBig = rad > 2.6;
      const refR = isBig ? 2.95 : 2.15;
      const sizeScale = Math.max(0.76, Math.min(1.38, rad / refR));
      const smearX = Math.min(1.9, (1.08 + speed * 0.004) * sizeScale);
      const smearY = Math.max(0.78, (0.98 - speed * 0.0007) * sizeScale);

      const frame = Math.abs((projectiles.phase[i] * 0.55) | 0) % PROJ_FRAMES;
      const targetProj = isWhite ? bps : ps;
      const targetGlow = isWhite ? bpg : pg;

      if (targetProj) {
        targetProj.texture = atlas.getProjectileTexture(isBig, frame, isWhite);
        targetProj.position.set(px, py);
        targetProj.rotation = ang;
        targetProj.scale.set(smearX, smearY);
        if (!targetProj.visible) targetProj.visible = true;
      }

      if (targetGlow) {
        targetGlow.position.set(px, py);
        targetGlow.rotation = ang;
        const gs = (isBig ? 0.38 : 0.25) * sizeScale * (isWhite ? 1.28 : 1.0);
        targetGlow.scale.set(gs * (smearX / sizeScale) * 1.12, gs);
        targetGlow.alpha = isWhite ? (isBig ? 0.42 : 0.3) : isBig ? 0.26 : 0.16;
        if (!targetGlow.visible) targetGlow.visible = true;
      }
    }

    this.enemiesDrawn = drawn;
    this.enemiesCulled = culled;
    this.projDrawn = pDrawn;
  }

  private drawGrabTendrils(creature: Creature, hOffX: number, hOffY: number): void {
    if (creature.activeGrabCount === 0) return;

    const mouthX = creature.x - hOffX + creature.jawReachX * 0.7;
    const mouthY = creature.y - hOffY + creature.jawReachY * 0.7;
    const mutBonus = Math.min(1.9, creature.abyssalTonguesRank * 0.38);

    for (let slot = 0; slot < EAT_POOL_SIZE; slot++) {
      if (creature.grabActive[slot] === 0) continue;

      const isEnemy = creature.grabKind[slot] >= 1;
      const thickBonus = mutBonus + (isEnemy ? 0.65 : 0);

      const tipX = creature.grabTipX[slot] - hOffX;
      const tipY = creature.grabTipY[slot] - hOffY;
      const dx = tipX - mouthX;
      const dy = tipY - mouthY;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist < 0.5) continue;

      const perpX = -dy / dist;
      const perpY = dx / dist;
      const tension = creature.grabPhase[slot] === 0 ? 1 : 0.42;
      const arcSpread = 0.7 + (slot % 3) * 0.28;
      const bend =
        Math.sin(creature.time * 18 + slot * 2.1) * 3.2 * tension +
        creature.grabCurveSign[slot] * Math.min(7.5, dist * 0.22 * arcSpread) * tension;
      const midX = (mouthX + tipX) * 0.5 + perpX * bend;
      const midY = (mouthY + tipY) * 0.5 + perpY * bend;

      const segs = 6;
      let prevX = mouthX;
      let prevY = mouthY;
      let prevR = 2.6 + thickBonus;

      for (let s = 1; s <= segs; s++) {
        const u = s / segs;
        const inv = 1 - u;
        const nx = inv * inv * mouthX + 2 * inv * u * midX + u * u * tipX;
        const ny = inv * inv * mouthY + 2 * inv * u * midY + u * u * tipY;
        const nr = 0.85 + (1 - u) * (1.75 + thickBonus);
        this.drawTaperedLine(prevX, prevY, nx, ny, prevR, nr);
        prevX = nx;
        prevY = ny;
        prevR = nr;
      }

      const knotR = creature.grabPhase[slot] === 1 ? (isEnemy ? 3.5 : 2.5) + mutBonus * 0.4 : 1.5;
      this.drawInkDisk(tipX, tipY, knotR);
    }
  }

  private stampMetaball(cx: number, cy: number, radius: number, strength: number): void {
    const field = this.field;
    const influence = radius * 1.72;
    const minX = Math.max(0, Math.floor(cx - influence));
    const maxX = Math.min(HERO_BUF_SIZE - 1, Math.ceil(cx + influence));
    const minY = Math.max(0, Math.floor(cy - influence));
    const maxY = Math.min(HERO_BUF_SIZE - 1, Math.ceil(cy + influence));
    if (minX > maxX || minY > maxY) return;
    if (minX < this.fieldDirtyMinX) this.fieldDirtyMinX = minX;
    if (maxX > this.fieldDirtyMaxX) this.fieldDirtyMaxX = maxX;
    if (minY < this.fieldDirtyMinY) this.fieldDirtyMinY = minY;
    if (maxY > this.fieldDirtyMaxY) this.fieldDirtyMaxY = maxY;
    const rSq = radius * radius;
    const maxDSq = influence * influence;

    for (let py = minY; py <= maxY; py++) {
      const dy = py - cy;
      const dySq = dy * dy;
      const rowOffset = py * HERO_BUF_SIZE;
      for (let px = minX; px <= maxX; px++) {
        const dx = px - cx;
        const dSq = dx * dx + dySq;
        if (dSq >= maxDSq) continue;
        field[rowOffset + px] += (rSq / (dSq + 1.0)) * strength;
      }
    }
  }

  private drawInkDisk(cx: number, cy: number, radius: number): void {
    const pixels = this.pixels;
    const rSq = radius * radius;
    const minX = Math.max(0, Math.floor(cx - radius));
    const maxX = Math.min(HERO_BUF_SIZE - 1, Math.ceil(cx + radius));
    const minY = Math.max(0, Math.floor(cy - radius));
    const maxY = Math.min(HERO_BUF_SIZE - 1, Math.ceil(cy + radius));

    for (let py = minY; py <= maxY; py++) {
      const dy = py - cy;
      const dySq = dy * dy;
      const rowOffset = py * HERO_BUF_SIZE;
      for (let px = minX; px <= maxX; px++) {
        const dx = px - cx;
        if (dx * dx + dySq <= rSq) {
          pixels[rowOffset + px] = COL_INK;
        }
      }
    }
  }

  private drawTaperedLine(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    r0: number,
    r1: number
  ): void {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const dist = Math.sqrt(dx * dx + dy * dy);
    const steps = Math.max(1, Math.ceil(dist * 1.4));
    const pixels = this.pixels;

    for (let s = 0; s <= steps; s++) {
      const u = s / steps;
      const px = x0 + dx * u;
      const py = y0 + dy * u;
      const r = r0 + (r1 - r0) * u;
      if (r <= 0.68) {
        const ix = Math.round(px);
        const iy = Math.round(py);
        if (ix >= 0 && ix < HERO_BUF_SIZE && iy >= 0 && iy < HERO_BUF_SIZE) {
          pixels[iy * HERO_BUF_SIZE + ix] = COL_INK;
        }
      } else {
        this.drawInkDisk(px, py, r);
      }
    }
  }

  private drawEyes(creature: Creature, cx: number, cy: number): void {
    const pixels = this.pixels;
    const ex = cx + creature.eyeLookX + creature.jawReachX * 0.45;
    const ey = cy + creature.eyeLookY + creature.jawReachY * 0.45;
    const speedRatio = creature.speed / 72;

    const openFactor =
      (1 - creature.blinkAmount) * (1 - speedRatio * 0.22 + creature.eyeDilate * 0.26);
    const eyeRx = 2.6 + creature.eyeDilate * 0.6 + (1 - Math.min(1, openFactor)) * 0.3;
    const eyeRy = Math.max(0.45, 2.35 * openFactor);

    const minX = Math.max(0, Math.floor(ex - eyeRx - 1));
    const maxX = Math.min(HERO_BUF_SIZE - 1, Math.ceil(ex + eyeRx + 1));
    const minY = Math.max(0, Math.floor(ey - eyeRy - 1));
    const maxY = Math.min(HERO_BUF_SIZE - 1, Math.ceil(ey + eyeRy + 1));

    const invRxSq = 1 / (eyeRx * eyeRx);
    const invRySq = 1 / (eyeRy * eyeRy);

    if (creature.blinkAmount < 0.88) {
      for (let py = minY; py <= maxY; py++) {
        const dy = py - ey;
        const ny = dy * dy * invRySq;
        const rowOffset = py * HERO_BUF_SIZE;
        for (let px = minX; px <= maxX; px++) {
          const dx = px - ex;
          const idx = rowOffset + px;
          if (pixels[idx] !== COL_INK) continue;
          if (dx * dx * invRxSq + ny <= 1.0) {
            pixels[idx] = COL_WORM_WHITE;
          }
        }
      }

      if (openFactor > 0.45) {
        const px = Math.round(ex + creature.eyeLookX * 0.34);
        const py = Math.round(ey + creature.eyeLookY * 0.34);
        if (px >= 0 && px < HERO_BUF_SIZE && py >= 0 && py < HERO_BUF_SIZE) {
          pixels[py * HERO_BUF_SIZE + px] = COL_INK;
        }
      }
    } else {
      const iy = Math.round(ey);
      for (let px = Math.round(ex - 2); px <= Math.round(ex + 2); px++) {
        if (px >= 0 && px < HERO_BUF_SIZE && iy >= 0 && iy < HERO_BUF_SIZE) {
          if (pixels[iy * HERO_BUF_SIZE + px] === COL_INK) {
            pixels[iy * HERO_BUF_SIZE + px] = COL_BONE_GRAIN;
          }
        }
      }
    }

    if (creature.microEyeOpen > 0.35 && creature.blinkAmount < 0.6) {
      const perpX = -Math.sin(creature.heading);
      const perpY = Math.cos(creature.heading);
      const offDist = 3.8;
      const m1x = Math.round(ex + perpX * offDist - Math.cos(creature.heading) * 1.1);
      const m1y = Math.round(ey + perpY * offDist - Math.sin(creature.heading) * 1.1);
      const m2x = Math.round(ex - perpX * offDist - Math.cos(creature.heading) * 1.1);
      const m2y = Math.round(ey - perpY * offDist - Math.sin(creature.heading) * 1.1);

      if (m1x >= 0 && m1x < HERO_BUF_SIZE && m1y >= 0 && m1y < HERO_BUF_SIZE) {
        const idx1 = m1y * HERO_BUF_SIZE + m1x;
        if (pixels[idx1] === COL_INK) pixels[idx1] = COL_WORM_WHITE;
      }
      if (m2x >= 0 && m2x < HERO_BUF_SIZE && m2y >= 0 && m2y < HERO_BUF_SIZE) {
        const idx2 = m2y * HERO_BUF_SIZE + m2x;
        if (pixels[idx2] === COL_INK) pixels[idx2] = COL_WORM_WHITE;
      }
    }

    if (creature.isEnemyTongueReady && creature.activeGrabCount === 0) {
      const fangDist = 5.4;
      const fx = Math.round(cx + Math.cos(creature.heading) * fangDist);
      const fy = Math.round(cy + Math.sin(creature.heading) * fangDist);
      if (fx >= 0 && fx < HERO_BUF_SIZE && fy >= 0 && fy < HERO_BUF_SIZE) {
        if (pixels[fy * HERO_BUF_SIZE + fx] === COL_INK) {
          pixels[fy * HERO_BUF_SIZE + fx] =
            ((creature.time * 5) | 0) % 2 === 0 ? COL_WORM_WHITE : COL_BONE_GRAIN;
        }
      }
    }
  }

  destroy(): void {
    this.stainSprites.length = 0;
    this.enemySprites.length = 0;
    this.wormExtraSprites.length = 0;
    this.deathSprites.length = 0;
    this.projSprites.length = 0;
    this.projGlowSprites.length = 0;
    this.brightProjSprites.length = 0;
    this.brightProjGlowSprites.length = 0;
    if (this.app) {
      this.app.stage.filters = null;
      this.app.destroy(true, { children: true, texture: false });
      this.app = null;
    }
    this.postFilter?.destroy();
    this.postFilter = null;
    this.echoSprites.length = 0;
    this.echoTexture?.destroy(false);
    this.echoTexture = null;
    this.echoSource?.destroy();
    this.echoSource = null;
    this.echoWhiteTexture?.destroy(false);
    this.echoWhiteTexture = null;
    this.echoWhiteSource?.destroy();
    this.echoWhiteSource = null;
    if (this.heroSprite) {
      this.heroSprite.texture.destroy(false);
      this.heroSprite = null;
    }
    this.heroSource?.destroy();
    this.heroSource = null;
    this.glowTexture?.destroy(false);
    this.glowTexture = null;
    this.glowSource?.destroy();
    this.glowSource = null;
    this.ringShadeSprite = null;
    this.ringShadeTexture?.destroy(false);
    this.ringShadeTexture = null;
    this.ringShadeSource?.destroy();
    this.ringShadeSource = null;
    this.bossMeshGeom?.destroy();
    this.bossMeshGeom = null;
    this.bossBodyMesh = null;
    this.bossHeadSprite = null;
    this.bossEyeSprite = null;
    this.bossAtlas?.destroy();
    this.bossAtlas = null;
    this.atlas?.destroy();
    this.atlas = null;
    this.floorAtlas?.destroy();
    this.floorAtlas = null;
    this.voidEyesGfx = null;
    this.rimStippleGfx = null;
    this.lightMaskGfx = null;
    this.litWorldContainer = null;
    this.boneGrainTile = null;
    this.stainsLayer = null;
    this.fxGfx = null;
    this.bossFloorGfx = null;
    this.bossLayer = null;
    this.bossAttacksGfx = null;
    this.mutationFxGfx = null;
    this.projGlowLayer = null;
    this.brightProjGlowLayer = null;
    this.brightProjLayer = null;
    this.hordeLayer = null;
    this.preyGfx = null;
    this.flashGfx = null;
    this.touchAnchorGfx = null;
    this.touchThumbGfx = null;
  }
}
