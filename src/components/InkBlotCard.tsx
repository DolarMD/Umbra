// Tarjeta de mutación con forma de mancha de tinta pixelada irregular (canvas nearest-neighbor).

import { useEffect, useRef } from 'react';
import type { MutationDef, MutationId } from '../game/mutations';

interface InkBlotCardProps {
  mutation: MutationDef;
  currentLevel: number;
  seed: number;
  index: number;
  selected: boolean;
  dimmed: boolean;
  disabled: boolean;
  onSelect: (id: MutationId) => void;
}

const BLOT_W = 128;
const BLOT_H = 44;

function hash2i(x: number, y: number): number {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = ((h ^ (h >>> 13)) * 1274126177) | 0;
  return (h ^ (h >>> 16)) >>> 0;
}

function drawInkBlot(canvas: HTMLCanvasElement, seed: number, highlight: boolean): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const img = ctx.createImageData(BLOT_W, BLOT_H);
  const px = new Uint32Array(img.data.buffer);
  // ABGR little-endian
  const COL_INK = 0xff050404; // #040405
  const COL_BONE = 0xffc6d2d8; // #D8D2C6
  const COL_RIM = highlight ? COL_BONE : 0xffa8b2b8; // borde roto hueso

  const mask = new Uint8Array(BLOT_W * BLOT_H);

  // Parámetros orgánicos de la mancha a partir de la semilla
  const f1 = 3 + (hash2i(seed, 1) % 3);
  const f2 = 6 + (hash2i(seed, 2) % 4);
  const f3 = 11 + (hash2i(seed, 3) % 5);
  const p1 = ((hash2i(seed, 4) & 0xff) / 255) * Math.PI * 2;
  const p2 = ((hash2i(seed, 5) & 0xff) / 255) * Math.PI * 2;
  const p3 = ((hash2i(seed, 6) & 0xff) / 255) * Math.PI * 2;

  const cx = BLOT_W * 0.5;
  const cy = BLOT_H * 0.5;
  const baseRx = BLOT_W * 0.44;
  const baseRy = BLOT_H * 0.37;

  // Rellenar cuerpo de rectángulo redondeado muy deformado (aspecto de tinta derramada)
  for (let y = 2; y < BLOT_H - 2; y++) {
    for (let x = 3; x < BLOT_W - 3; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const ang = Math.atan2(dy, dx);

      // Forma base de cápsula ancha para que el texto siempre tenga aire cómodo
      const capDx = Math.max(0, Math.abs(dx) - (baseRx - baseRy));
      const d = Math.sqrt(capDx * capDx + dy * dy);

      const wave =
        Math.sin(ang * f1 + p1) * 1.9 +
        Math.cos(ang * f2 + p2) * 1.35 +
        Math.sin(ang * f3 + p3) * 0.85;

      // Escalonado extra en los bordes para que parezca tinta seca sobre papel
      const n = ((hash2i(seed + x * 3, y * 7) & 0xf) / 15 - 0.5) * 1.15;
      const edgeR = baseRy + wave + n;

      if (d <= edgeR) {
        mask[y * BLOT_W + x] = 1;
      }
    }
  }

  // Salpicaduras / gotitas sueltas alrededor del borde de la mancha
  const drops = 9 + (hash2i(seed, 17) % 6);
  for (let k = 0; k < drops; k++) {
    const h = hash2i(seed, k * 41 + 9);
    const a = ((h & 0xff) / 255) * Math.PI * 2;
    const tx = Math.round(cx + Math.cos(a) * (baseRx + 2.5));
    const ty = Math.round(cy + Math.sin(a) * (baseRy + 3.2));
    if (tx >= 1 && tx < BLOT_W - 1 && ty >= 1 && ty < BLOT_H - 1) {
      mask[ty * BLOT_W + tx] = 2;
      if ((h & 3) === 0 && tx + 1 < BLOT_W - 1) mask[ty * BLOT_W + tx + 1] = 2;
      if ((h & 7) === 0 && ty + 1 < BLOT_H - 1) mask[(ty + 1) * BLOT_W + tx] = 2;
    }
  }

  // Volcar píxeles: interior negro tinta + contorno roto de 1px en blanco hueso
  for (let y = 1; y < BLOT_H - 1; y++) {
    for (let x = 1; x < BLOT_W - 1; x++) {
      const idx = y * BLOT_W + x;
      const v = mask[idx];
      if (v === 1) {
        const isEdge =
          mask[idx - 1] !== 1 ||
          mask[idx + 1] !== 1 ||
          mask[idx - BLOT_W] !== 1 ||
          mask[idx + BLOT_W] !== 1;
        if (isEdge) {
          // Pequeñas muescas rotas en el borde salvo si está seleccionada
          const chip = !highlight && (hash2i(seed + x * 11, y * 13) & 7) === 0;
          px[idx] = chip ? COL_INK : COL_RIM;
        } else {
          px[idx] = COL_INK;
        }
      } else if (v === 2) {
        px[idx] = COL_RIM;
      }
    }
  }

  ctx.putImageData(img, 0, 0);
}

export function drawMutationIcon(canvas: HTMLCanvasElement, id: MutationId): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.clearRect(0, 0, 14, 14);
  ctx.fillStyle = '#D8D2C6';

  const px = (x: number, y: number, w = 1, h = 1) => {
    ctx.fillRect(x, y, w, h);
  };

  if (id === 'abyssal_tongues') {
    // Fauces abiertas lanzando múltiples lenguas abisales en abanico
    px(1, 4, 3, 6);
    px(2, 3, 2, 1);
    px(2, 10, 2, 1);
    px(4, 6, 8, 2);
    px(11, 5, 2, 4);
    px(4, 5, 2, 1);
    px(6, 3, 2, 2);
    px(8, 1, 3, 2);
    px(11, 1, 2, 2);
    px(4, 8, 2, 1);
    px(6, 9, 2, 2);
    px(8, 11, 3, 2);
    px(11, 11, 2, 2);
  } else if (id === 'spindle_legs') {
    // Cuerpo chico + patas largas puntiagudas
    px(5, 5, 4, 3);
    px(3, 3, 2, 1);
    px(1, 1, 2, 2);
    px(9, 3, 2, 1);
    px(11, 1, 2, 2);
    px(3, 8, 2, 1);
    px(1, 9, 2, 3);
    px(9, 8, 2, 1);
    px(11, 9, 2, 3);
  } else if (id === 'barbed_tendrils') {
    // Tres zarcillos ondulados con púas en la punta
    px(1, 3, 4, 1);
    px(5, 4, 3, 1);
    px(8, 3, 3, 2);
    px(11, 2, 2, 2);

    px(1, 6, 5, 2);
    px(6, 7, 3, 1);
    px(9, 6, 4, 2);

    px(1, 10, 4, 1);
    px(5, 9, 3, 1);
    px(8, 10, 3, 2);
    px(11, 11, 2, 2);
  } else if (id === 'frenzy_spasm') {
    // Anillo con púas defensivas y chispas
    px(4, 4, 6, 6);
    ctx.clearRect(5, 5, 4, 4);
    px(6, 6, 2, 2);
    px(6, 0, 2, 3);
    px(6, 11, 2, 3);
    px(0, 6, 3, 2);
    px(11, 6, 3, 2);
    px(1, 1, 2, 2);
    px(11, 1, 2, 2);
    px(1, 11, 2, 2);
    px(11, 11, 2, 2);
  } else if (id === 'chain_bolt') {
    // Rayo negro en quiebre saltando entre dos nodos
    px(1, 10, 2, 2);
    px(11, 2, 2, 2);
    px(2, 8, 2, 2);
    px(3, 6, 3, 2);
    px(5, 5, 3, 2);
    px(7, 6, 2, 2);
    px(8, 4, 2, 2);
    px(9, 2, 2, 3);
    px(6, 1, 2, 2);
    px(7, 9, 2, 2);
  } else if (id === 'neural_strike') {
    // Arco neural vertical bajando del vacío con ramas y cráter
    px(6, 0, 2, 3);
    px(5, 3, 2, 3);
    px(7, 5, 2, 3);
    px(6, 8, 2, 3);
    px(3, 4, 2, 1);
    px(9, 6, 2, 1);
    px(4, 11, 6, 2);
    px(2, 12, 2, 1);
    px(10, 12, 2, 1);
  } else if (id === 'shadow_pulse') {
    // Anillo rítmico grueso con núcleo interior
    px(5, 5, 4, 4);
    px(4, 1, 6, 2);
    px(4, 11, 6, 2);
    px(1, 4, 2, 6);
    px(11, 4, 2, 6);
    px(2, 2, 2, 2);
    px(10, 2, 2, 2);
    px(2, 10, 2, 2);
    px(10, 10, 2, 2);
  } else if (id === 'saw_orbit') {
    // Masas viscosas orbitando con estela de gotitas
    px(5, 5, 4, 4);
    px(9, 2, 3, 3);
    px(7, 2, 2, 1);
    px(6, 3, 1, 1);
    px(2, 9, 3, 3);
    px(5, 11, 2, 1);
    px(7, 10, 1, 1);
  } else if (id === 'rib_eruption') {
    // Tres costillas/púas óseas brotando del suelo
    px(1, 11, 12, 2);
    px(2, 6, 2, 5);
    px(3, 4, 1, 2);
    px(6, 2, 2, 9);
    px(7, 1, 1, 2);
    px(10, 5, 2, 6);
    px(10, 3, 1, 2);
  } else if (id === 'abyss_maw') {
    // Fauces sombrías desgarradas de humo/tinta con colmillos finos
    px(2, 2, 3, 2);
    px(5, 1, 4, 2);
    px(9, 2, 3, 2);
    px(4, 3, 1, 2);
    px(7, 3, 1, 3);
    px(10, 4, 1, 1);
    px(2, 10, 3, 2);
    px(5, 11, 4, 2);
    px(9, 10, 3, 2);
    px(3, 9, 1, 1);
    px(6, 8, 1, 3);
    px(9, 9, 1, 1);
    px(1, 4, 1, 1);
    px(12, 9, 1, 1);
  } else if (id === 'ink_vortex') {
    // Espiral de vórtice negro hacia un centro hueco
    px(3, 1, 7, 1);
    px(10, 2, 2, 3);
    px(11, 5, 1, 5);
    px(8, 10, 3, 2);
    px(3, 11, 5, 1);
    px(1, 7, 2, 4);
    px(2, 4, 1, 3);
    px(4, 3, 5, 1);
    px(8, 4, 1, 4);
    px(5, 7, 3, 2);
    px(4, 5, 1, 2);
  } else if (id === 'sentinel_eye') {
    // Ojo flotante vigilante con pupila vertical
    px(4, 3, 6, 1);
    px(2, 4, 10, 1);
    px(1, 5, 12, 4);
    px(2, 9, 10, 1);
    px(4, 10, 6, 1);
    ctx.clearRect(6, 5, 2, 4);
    px(6, 12, 2, 1);
  } else if (id === 'twin_echo') {
    // Dos siluetas gemelas desplazadas (una nítida y su eco)
    px(2, 5, 5, 5);
    px(3, 4, 3, 1);
    px(1, 10, 2, 2);
    px(6, 10, 2, 2);
    px(8, 3, 4, 4);
    px(7, 2, 2, 1);
    px(12, 7, 1, 2);
    px(8, 8, 1, 1);
    px(10, 8, 1, 1);
  } else if (id === 'seeker_larvae') {
    // Dos larvas buscadoras serpenteando hacia un punto
    px(2, 2, 3, 3);
    px(5, 4, 2, 2);
    px(7, 5, 2, 1);
    px(9, 4, 1, 1);
    px(4, 9, 3, 3);
    px(7, 10, 2, 2);
    px(9, 9, 2, 1);
    px(11, 8, 1, 1);
  }
}

export function InkBlotCard({
  mutation,
  currentLevel,
  seed,
  index,
  selected,
  dimmed,
  disabled,
  onSelect,
}: InkBlotCardProps) {
  const blotRef = useRef<HTMLCanvasElement | null>(null);
  const iconRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (blotRef.current) {
      drawInkBlot(blotRef.current, seed, selected);
    }
  }, [seed, selected]);

  useEffect(() => {
    if (iconRef.current) {
      drawMutationIcon(iconRef.current, mutation.id);
    }
  }, [mutation.id]);

  const pips = [];
  for (let p = 0; p < mutation.maxLevel; p++) {
    const filled = p < currentLevel;
    const next = p === currentLevel;
    pips.push(
      <span
        key={p}
        className={`inline-block h-[5px] w-[5px] ${
          filled
            ? 'bg-[#D8D2C6]'
            : next
              ? 'border border-[#D8D2C6]/85 bg-transparent'
              : 'bg-[#D8D2C6]/20'
        }`}
      />
    );
  }

  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => onSelect(mutation.id)}
      style={{ animationDelay: `${index * 55}ms` }}
      className={`ink-blot-enter relative flex w-full min-h-[106px] items-center px-6 py-4 text-left text-[#D8D2C6] transition-transform duration-150 focus:outline-none active:scale-[0.96] ${
        selected ? 'scale-[1.04]' : dimmed ? 'scale-90 opacity-0' : 'opacity-100'
      }`}
    >
      <canvas
        ref={blotRef}
        width={BLOT_W}
        height={BLOT_H}
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 h-full w-full [image-rendering:pixelated]"
      />

      <div className="relative z-10 flex w-full items-center gap-3.5 px-2">
        <canvas
          ref={iconRef}
          width={14}
          height={14}
          aria-hidden="true"
          className="h-9 w-9 shrink-0 [image-rendering:pixelated]"
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <h3 className="truncate text-base font-medium tracking-tight text-[#D8D2C6]">
              {mutation.name}
            </h3>
            <span className="flex shrink-0 items-center gap-1" aria-label={`Nivel ${currentLevel + 1}`}>
              {pips}
            </span>
          </div>
          <p className="mt-0.5 text-xs leading-snug text-[#D8D2C6]/75">
            {mutation.desc}
          </p>
        </div>
      </div>
    </button>
  );
}

interface MutationIconProps {
  id: MutationId;
  className?: string;
}

export function MutationIcon({ id, className = 'h-4 w-4' }: MutationIconProps) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    if (ref.current) {
      drawMutationIcon(ref.current, id);
    }
  }, [id]);
  return (
    <canvas
      ref={ref}
      width={14}
      height={14}
      aria-hidden="true"
      className={`block shrink-0 [image-rendering:pixelated] ${className}`}
    />
  );
}
