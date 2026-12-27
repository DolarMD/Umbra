// Atlas de suelo y manchas secas prehorneados para PixiJS v8 (scaleMode: 'nearest').
// - Textura continua 128x128 de suelo hueso con grano sutil bloqueado al mundo (TilingSprite en GPU).
// - Atlas de manchas (5 tipos x 3 variantes orgánicas) para renderizar hasta 160 manchas en 1 batch GPU.

import { CanvasSource, Rectangle, Texture } from 'pixi.js';
import {
  COL_BONE,
  COL_INK,
  COL_INK_RED,
  COL_INK_RED_DARK,
  COL_STAIN_DARK,
  COL_STAIN_DRY,
} from './constants';
import {
  STAIN_BLAST,
  STAIN_DRAG,
  STAIN_PUDDLE,
  STAIN_SMUDGE,
  STAIN_SPLATTER,
} from './entities';

const GRAIN_SIZE = 256;
const STAIN_CELL = 48;
const STAIN_VARIANTS = 3;
const STAIN_KINDS = 5;

export const STAIN_REF_RADIUS: readonly number[] = [
  6,  // STAIN_SPLATTER
  5,  // STAIN_DRAG
  8,  // STAIN_PUDDLE
  4,  // STAIN_SMUDGE
  15, // STAIN_BLAST
];

function hash2i(x: number, y: number): number {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = ((h ^ (h >>> 13)) * 1274126177) | 0;
  return (h ^ (h >>> 16)) >>> 0;
}

function packAbgr(r: number, g: number, b: number): number {
  const cr = r < 0 ? 0 : r > 255 ? 255 : r | 0;
  const cg = g < 0 ? 0 : g > 255 ? 255 : g | 0;
  const cb = b < 0 ? 0 : b > 255 ? 255 : b | 0;
  return (0xff000000 | (cb << 16) | (cg << 8) | cr) >>> 0;
}

export class FloorAtlas {
  readonly grainSource: CanvasSource;
  readonly grainTexture: Texture;
  readonly stainSource: CanvasSource;
  readonly stainTextures: Texture[]; // index = kind * STAIN_VARIANTS + variant

  constructor() {
    // 1. Tile continuo 256x256 de lajas grandes irregulares muy sutiles (cripta / santuario brutalista)
    // Diseñado con tonos suaves + juntas finas para que Umbra (#040405) y el Coloso (#FAF7F4) resalten al instante
    const gCanvas = document.createElement('canvas');
    gCanvas.width = GRAIN_SIZE;
    gCanvas.height = GRAIN_SIZE;
    const gCtx = gCanvas.getContext('2d', { alpha: false });
    if (!gCtx) {
      throw new Error('No se pudo crear la textura de grano de suelo.');
    }

    const baseR = COL_BONE & 0xff;
    const baseG = (COL_BONE >>> 8) & 0xff;
    const baseB = (COL_BONE >>> 16) & 0xff;

    // 4 hileras escalonadas con alturas ligeramente desiguales (suman exactamente 256px)
    const rowHeights = [60, 72, 56, 68];
    // Anchos irregulares grandes por hilera (suman exactamente 256px)
    const rowWidths = [
      [88, 64, 104],
      [56, 92, 60, 48],
      [100, 72, 84],
      [76, 80, 100],
    ];
    // Desfase horizontal inicial por hilera para romper repetición
    const rowOffsets = [0, 34, 62, 18];

    const rowY0 = new Int16Array(4);
    let accY = 0;
    for (let r = 0; r < 4; r++) {
      rowY0[r] = accY;
      accY += rowHeights[r];
    }

    const slabToneMap = new Int8Array(GRAIN_SIZE * GRAIN_SIZE);
    const edgeFlagMap = new Uint8Array(GRAIN_SIZE * GRAIN_SIZE); // bit1=top, bit2=bottom, bit4=left, bit8=right
    const chipMap = new Uint8Array(GRAIN_SIZE * GRAIN_SIZE);
    const crackMap = new Uint8Array(GRAIN_SIZE * GRAIN_SIZE);

    const tonePalette = [-5, -2, 0, 0, 2, 5];
    let nextId = 0;

    for (let r = 0; r < 4; r++) {
      const y0 = rowY0[r];
      const h = rowHeights[r];
      const y1 = y0 + h - 1;
      const widths = rowWidths[r];
      let xCursor = rowOffsets[r];

      for (let c = 0; c < widths.length; c++) {
        const w = widths[c];
        const id = nextId++;
        const hs = hash2i(id * 37 + r * 13, c * 71 + 29);
        const tone = tonePalette[hs % tonePalette.length];
        // Solo algunas losas llevan una grieta corta o una esquina desgastada
        const crackType = (hs & 7) === 0 ? 1 : (hs & 15) === 3 ? 2 : 0;
        const chipMask = (hs >>> 8) & 0x0f;

        for (let ly = 0; ly < h; ly++) {
          const py = y0 + ly;
          const rowOff = py * GRAIN_SIZE;
          for (let lx = 0; lx < w; lx++) {
            const px = (xCursor + lx) & (GRAIN_SIZE - 1);
            const idx = rowOff + px;
            slabToneMap[idx] = tone;

            let ef = 0;
            if (ly === 0) ef |= 1;
            else if (ly === h - 1) ef |= 2;
            if (lx === 0) ef |= 4;
            else if (lx === w - 1) ef |= 8;

            // Desgaste muy sutil en algunas esquinas (rebaje de 2-3px)
            if (chipMask !== 0) {
              if ((chipMask & 1) !== 0 && lx < 3 && ly < 3 && lx + ly < 3) chipMap[idx] = 1;
              if ((chipMask & 2) !== 0 && w - 1 - lx < 3 && ly < 3 && (w - 1 - lx) + ly < 3) chipMap[idx] = 1;
              if ((chipMask & 4) !== 0 && lx < 2 && h - 1 - ly < 2 && lx + (h - 1 - ly) < 2) chipMap[idx] = 1;
            }

            edgeFlagMap[idx] = ef;
          }
        }

        // Trazar fisuras muy discretas dentro de unas pocas lajas (1px, nunca cruzan todo)
        if (crackType > 0) {
          const startEdge = crackType === 1 ? 0 : 1;
          let cx = startEdge === 0 ? 12 + (hs & 31) : w - 14 - (hs & 15);
          let cy = startEdge === 0 ? 1 : h - 2;
          const len = 10 + ((hs >>> 12) % 14);
          const dirX = startEdge === 0 ? ((hs & 32) ? 1 : -1) : -1;
          const dirY = startEdge === 0 ? 1 : -1;
          for (let step = 0; step < len; step++) {
            const px = (xCursor + Math.max(2, Math.min(w - 3, cx))) & (GRAIN_SIZE - 1);
            const py = Math.max(y0 + 1, Math.min(y1 - 1, cy));
            crackMap[py * GRAIN_SIZE + px] = 1;
            const hs2 = hash2i(hs + step * 17, step * 43);
            if ((hs2 & 3) === 0) cx += dirX;
            else cy += dirY;
            if (cy <= y0 + 2 || cy >= y1 - 2 || cx <= 2 || cx >= w - 3) break;
          }
        }

        xCursor += w;
      }
    }

    const gImg = gCtx.createImageData(GRAIN_SIZE, GRAIN_SIZE);
    const gPx = new Uint32Array(gImg.data.buffer);

    for (let y = 0; y < GRAIN_SIZE; y++) {
      const row = y * GRAIN_SIZE;
      const yUp = (y - 1 + GRAIN_SIZE) & (GRAIN_SIZE - 1);
      const yUp2 = (y - 2 + GRAIN_SIZE) & (GRAIN_SIZE - 1);
      const yDn = (y + 1) & (GRAIN_SIZE - 1);
      for (let x = 0; x < GRAIN_SIZE; x++) {
        const xLt = (x - 1 + GRAIN_SIZE) & (GRAIN_SIZE - 1);
        const xLt2 = (x - 2 + GRAIN_SIZE) & (GRAIN_SIZE - 1);
        const xRt = (x + 1) & (GRAIN_SIZE - 1);
        const idx = row + x;
        const h = hash2i(x * 3 + 5, y * 5 + 13);
        const ef = edgeFlagMap[idx];
        const tone = slabToneMap[idx];

        // Base limpia de cada laja (solo ±5 niveles para un suelo sereno y de alto contraste)
        let shade = tone;

        const isMortarTop = (ef & 1) !== 0;
        const isMortarBot = (ef & 2) !== 0;
        const isMortarLeft = (ef & 4) !== 0;
        const isMortarRight = (ef & 8) !== 0;

        if (chipMap[idx] === 1) {
          // Esquina rebajada/rota suavemente
          shade = -13;
        } else if (isMortarTop || isMortarLeft) {
          // Junta fina principal arriba/izquierda, con micro-interrupciones naturales
          shade = (h & 7) === 0 ? -9 : -14;
        } else if (isMortarBot || isMortarRight) {
          // Sombra muy tenue del lado opuesto para que la junta no sea gruesa de más
          shade = (h & 3) === 0 ? -9 : tone - 3;
        } else {
          // Bisel sutil de 1px en borde superior e izquierdo de cada losa (pule el pixel art)
          const topIsMortar = (edgeFlagMap[yUp * GRAIN_SIZE + x] & 1) !== 0;
          const leftIsMortar = (edgeFlagMap[row + xLt] & 4) !== 0;
          if ((topIsMortar || leftIsMortar) && (h & 3) !== 0) {
            shade = tone + 6;
          } else if (crackMap[idx] === 1) {
            shade = -12;
          } else {
            // Dither de polvo muy ligero cerca de las juntas (a 2px del borde)
            const nearJoint =
              (edgeFlagMap[yUp2 * GRAIN_SIZE + x] & 1) !== 0 ||
              (edgeFlagMap[row + xLt2] & 4) !== 0 ||
              (edgeFlagMap[yDn * GRAIN_SIZE + x] & 2) !== 0 ||
              (edgeFlagMap[row + xRt] & 8) !== 0;
            if (nearJoint && ((x + y) & 1) === 0 && (h & 7) === 0) {
              shade -= 5;
            }
            // Grano mineral muy discreto dentro de la piedra
            if ((h & 0x7f) === 0) shade -= 5;
            else if ((h & 0xff) === 1) shade += 5;
          }
        }

        // Ligerísima calidez hueso en luces y gris neutro en juntas
        const r = baseR + shade;
        const g = baseG + shade;
        const b = baseB + shade * 0.94;
        gPx[idx] = packAbgr(r, g, b);
      }
    }

    gCtx.putImageData(gImg, 0, 0);
    this.grainSource = new CanvasSource({
      resource: gCanvas,
      scaleMode: 'nearest',
    });
    this.grainTexture = new Texture({ source: this.grainSource });

    // 2. Atlas de manchas secas (5 tipos x 3 variantes)
    const sW = STAIN_CELL * STAIN_VARIANTS;
    const sH = STAIN_CELL * STAIN_KINDS;
    const sCanvas = document.createElement('canvas');
    sCanvas.width = sW;
    sCanvas.height = sH;
    const sCtx = sCanvas.getContext('2d', { alpha: true });
    if (!sCtx) {
      throw new Error('No se pudo crear el atlas de manchas.');
    }
    const sImg = sCtx.createImageData(sW, sH);
    const sPx = new Uint32Array(sImg.data.buffer);

    const setCellPx = (
      x: number,
      y: number,
      col: number,
      minX: number,
      minY: number,
      maxX: number,
      maxY: number,
      forceInk = false
    ) => {
      if (x < minX || x > maxX || y < minY || y > maxY) return;
      const idx = y * sW + x;
      const curr = sPx[idx];
      if (curr === 0 || forceInk || (curr === COL_STAIN_DRY && col === COL_STAIN_DARK)) {
        sPx[idx] = col;
      }
    };

    for (let kind = 0; kind < STAIN_KINDS; kind++) {
      for (let v = 0; v < STAIN_VARIANTS; v++) {
        const minX = v * STAIN_CELL;
        const maxX = minX + STAIN_CELL - 1;
        const minY = kind * STAIN_CELL;
        const maxY = minY + STAIN_CELL - 1;
        const cx = minX + STAIN_CELL * 0.5;
        const cy = minY + STAIN_CELL * 0.5;
        const seed = (kind + 1) * 9173 + (v + 1) * 3511;
        const r = STAIN_REF_RADIUS[kind];

        if (kind === STAIN_SPLATTER) {
          // Salpicadura direccional apuntando hacia +X
          const count = 6 + (hash2i(seed, 11) % 4);
          for (let k = 0; k < count; k++) {
            const h1 = hash2i(seed, k * 31 + 3);
            const h2 = hash2i(seed, k * 17 + 9);
            const spread = ((h1 & 0xff) / 255 - 0.5) * 1.4;
            const dist = ((h2 & 0xff) / 255) * (r + 3.2);
            const px = Math.round(cx + Math.cos(spread) * dist);
            const py = Math.round(cy + Math.sin(spread) * dist);
            const col = (h1 & 3) === 0 ? COL_STAIN_DARK : COL_STAIN_DRY;
            setCellPx(px, py, col, minX, minY, maxX, maxY);
            if ((h2 & 3) === 0) {
              setCellPx(px + 1, py, COL_STAIN_DRY, minX, minY, maxX, maxY);
            }
          }
        } else if (kind === STAIN_DRAG) {
          // Rastro roto y punteado alineado en +X
          const halfLen = r + (hash2i(seed, 7) % 3) * 0.6;
          const steps = Math.max(3, Math.round(halfLen * 1.6));
          for (let k = -steps; k <= steps; k++) {
            const h = hash2i(seed, k * 19 + 5);
            if ((h & 3) === 0) continue;
            const offY = ((h & 7) / 7 - 0.5) * (r * 0.85);
            const px = Math.round(cx + k * 0.85);
            const py = Math.round(cy + offY);
            setCellPx(px, py, (h & 7) === 1 ? COL_STAIN_DARK : COL_STAIN_DRY, minX, minY, maxX, maxY);
          }
        } else if (kind === STAIN_PUDDLE) {
          // Charco orgánico asimétrico + gotas satélite + fragmentos de púa
          const maxR = Math.ceil(r + 2);
          const f1 = 2 + (hash2i(seed, 1) % 3);
          const f2 = 4 + (hash2i(seed, 2) % 3);
          const p1 = (hash2i(seed, 3) & 0xff) * 0.024;
          const p2 = (hash2i(seed, 4) & 0xff) * 0.024;
          for (let oy = -maxR; oy <= maxR; oy++) {
            for (let ox = -maxR; ox <= maxR; ox++) {
              const dist = Math.sqrt(ox * ox + oy * oy);
              if (dist > r + 1.2) continue;
              const ang = Math.atan2(oy, ox);
              const lobe = 1 + Math.sin(ang * f1 + p1) * 0.28 + Math.cos(ang * f2 + p2) * 0.18;
              const edgeR = r * 0.62 * lobe;
              if (dist <= edgeR) {
                const h = hash2i(seed + ox * 7, oy * 13);
                if (dist > edgeR - 1.1 && (h & 3) === 0) continue;
                const col = dist < edgeR * 0.52 && (h & 3) !== 0 ? COL_STAIN_DARK : COL_STAIN_DRY;
                setCellPx(Math.round(cx + ox), Math.round(cy + oy), col, minX, minY, maxX, maxY);
              }
            }
          }
          const drops = 6 + (hash2i(seed, 21) % 5);
          for (let k = 0; k < drops; k++) {
            const h1 = hash2i(seed, k * 41 + 11);
            const h2 = hash2i(seed, k * 23 + 13);
            const ang = ((h1 & 0xff) / 255) * Math.PI * 2;
            const dist = r * 0.65 + ((h2 & 0xff) / 255) * (r * 0.85);
            const px = Math.round(cx + Math.cos(ang) * dist);
            const py = Math.round(cy + Math.sin(ang) * dist);
            setCellPx(px, py, (h1 & 1) === 0 ? COL_STAIN_DARK : COL_STAIN_DRY, minX, minY, maxX, maxY);
            if ((h2 & 3) === 0) {
              setCellPx(px + 1, py, COL_STAIN_DRY, minX, minY, maxX, maxY);
              setCellPx(px, py + 1, COL_STAIN_DRY, minX, minY, maxX, maxY);
            }
          }
          for (let s = 0; s < 2; s++) {
            const hs = hash2i(seed, s * 59 + 91);
            const sa = ((hs & 0xff) / 255) * Math.PI * 2;
            const sd = r * 0.58 + ((hs >>> 8) & 5);
            const bx = Math.round(cx + Math.cos(sa) * sd);
            const by = Math.round(cy + Math.sin(sa) * sd);
            setCellPx(bx, by, COL_STAIN_DARK, minX, minY, maxX, maxY, true);
            setCellPx(bx + Math.round(Math.cos(sa + 0.6)), by + Math.round(Math.sin(sa + 0.6)), COL_STAIN_DARK, minX, minY, maxX, maxY, true);
          }
        } else if (kind === STAIN_SMUDGE) {
          // Mancha pequeña al tragar presa
          const count = 4 + (hash2i(seed, 5) % 4);
          for (let k = 0; k < count; k++) {
            const h = hash2i(seed, k * 29 + 2);
            const ox = Math.round((((h & 0xf) / 15) - 0.5) * r * 1.6);
            const oy = Math.round(((((h >>> 4) & 0xf) / 15) - 0.5) * r * 1.6);
            setCellPx(Math.round(cx + ox), Math.round(cy + oy), COL_STAIN_DRY, minX, minY, maxX, maxY);
          }
        } else if (kind === STAIN_BLAST) {
          // Explosión radial del núcleo rojo inestable
          const coreR = r * 0.44;
          const maxR = Math.ceil(coreR + 2);
          const f1 = 3 + (hash2i(seed, 1) % 3);
          const p1 = (hash2i(seed, 2) & 0xff) * 0.025;
          for (let oy = -maxR; oy <= maxR; oy++) {
            for (let ox = -maxR; ox <= maxR; ox++) {
              const dist = Math.sqrt(ox * ox + oy * oy);
              if (dist > coreR + 2.2) continue;
              const ang = Math.atan2(oy, ox);
              const lobe = 1 + Math.sin(ang * f1 + p1) * 0.28 + Math.cos(ang * (f1 + 2) - p1) * 0.16;
              const edgeR = coreR * lobe;
              if (dist <= edgeR) {
                const h = hash2i(seed + ox * 11, oy * 17);
                if (dist > edgeR - 1.2 && (h & 3) === 0) continue;
                let col = COL_STAIN_DARK;
                if (dist < edgeR * 0.34 && (h & 3) === 0) {
                  col = COL_INK_RED;
                } else if (dist < edgeR * 0.56 && (h & 3) === 1) {
                  col = COL_INK_RED_DARK;
                } else if (dist > edgeR - 1.8 && (h & 1) === 0) {
                  col = COL_INK;
                } else if ((h & 3) === 2) {
                  col = COL_STAIN_DRY;
                }
                setCellPx(Math.round(cx + ox), Math.round(cy + oy), col, minX, minY, maxX, maxY, true);
              }
            }
          }
          const rays = 14 + (hash2i(seed, 33) % 5);
          for (let k = 0; k < rays; k++) {
            const hk = hash2i(seed, k * 47 + 7);
            const ang = (k / rays) * Math.PI * 2 + (((hk & 0x1f) / 31) - 0.5) * 0.26;
            const dxR = Math.cos(ang);
            const dyR = Math.sin(ang);
            const perpX = -dyR;
            const perpY = dxR;
            const len = r * (0.58 + (((hk >>> 6) & 0x1f) / 31) * 0.72);
            const startR = coreR * 0.65;
            const steps = Math.max(4, Math.ceil(len - startR));
            for (let s = 0; s <= steps; s++) {
              const hs = hash2i(seed + k * 13, s * 29);
              if (s > steps * 0.45 && (hs & 3) === 0) continue;
              const d = startR + (s / steps) * (len - startR);
              const jitter = (((hs & 7) / 7) - 0.5) * (s < steps * 0.5 ? 1.0 : 1.6);
              const px = Math.round(cx + dxR * d + perpX * jitter);
              const py = Math.round(cy + dyR * d + perpY * jitter);
              const col = s < steps * 0.3 ? COL_INK : (hs & 3) === 0 ? COL_INK_RED_DARK : COL_STAIN_DARK;
              setCellPx(px, py, col, minX, minY, maxX, maxY, true);
            }
          }
          const drops = 12 + (hash2i(seed, 59) % 6);
          for (let k = 0; k < drops; k++) {
            const h1 = hash2i(seed, k * 61 + 19);
            const h2 = hash2i(seed, k * 23 + 31);
            const ang = ((h1 & 0xff) / 255) * Math.PI * 2;
            const dist = r * (0.85 + ((h2 & 0xff) / 255) * 0.62);
            const px = Math.round(cx + Math.cos(ang) * dist);
            const py = Math.round(cy + Math.sin(ang) * dist);
            const col = (h1 & 7) === 0 ? COL_INK_RED_DARK : (h1 & 1) === 0 ? COL_INK : COL_STAIN_DARK;
            setCellPx(px, py, col, minX, minY, maxX, maxY, true);
          }
        }
      }
    }

    sCtx.putImageData(sImg, 0, 0);
    this.stainSource = new CanvasSource({
      resource: sCanvas,
      scaleMode: 'nearest',
    });

    this.stainTextures = new Array<Texture>(STAIN_KINDS * STAIN_VARIANTS);
    for (let kind = 0; kind < STAIN_KINDS; kind++) {
      for (let v = 0; v < STAIN_VARIANTS; v++) {
        this.stainTextures[kind * STAIN_VARIANTS + v] = new Texture({
          source: this.stainSource,
          frame: new Rectangle(v * STAIN_CELL, kind * STAIN_CELL, STAIN_CELL, STAIN_CELL),
        });
      }
    }
  }

  getStainTexture(kind: number, seed: number): Texture {
    const k = kind >= 0 && kind < STAIN_KINDS ? kind : STAIN_SPLATTER;
    const v = Math.abs(seed | 0) % STAIN_VARIANTS;
    return this.stainTextures[k * STAIN_VARIANTS + v];
  }

  destroy(): void {
    this.grainTexture.destroy(false);
    this.grainSource.destroy();
    for (let i = 0; i < this.stainTextures.length; i++) {
      this.stainTextures[i].destroy(false);
    }
    this.stainSource.destroy();
  }
}
