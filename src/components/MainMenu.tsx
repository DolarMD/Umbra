import { useEffect, useRef, useState } from 'react';
import menuBg from '../assets/images/menu-bg.jpg';
import { gameAudio } from '../game/audio';
import { gameMusic } from '../game/music';

interface MainMenuProps {
  muted: boolean;
  musicMuted: boolean;
  onToggleMuted: () => void;
  onToggleMusicMuted: () => void;
  onPlay: () => void;
}

type MenuView = 'main' | 'settings';

const PARTICLE_COUNT = 46;
const PARTICLE_COLORS = ['#D8D2C6', '#C1BBB0', '#A9A297'] as const;

/**
 * Estrella gótica de 4 puntas (rombo afilado) usada en la espina y divisores.
 */
function FourPointStar({
  className = '',
  hollow = false,
}: {
  className?: string;
  hollow?: boolean;
}) {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden="true"
      className={className}
      fill={hollow ? 'none' : 'currentColor'}
      stroke={hollow ? 'currentColor' : 'none'}
      strokeWidth={hollow ? '1.1' : undefined}
    >
      <path d="M8 0.5 L9.7 6.3 L15.5 8 L9.7 9.7 L8 15.5 L6.3 9.7 L0.5 8 L6.3 6.3 Z" />
    </svg>
  );
}

/**
 * Partículas monocromáticas flotantes (ceniza / motas de luz) sobre el bosque oscuro.
 * Usa arreglos tipados planos (sin asignaciones por frame) y se pausa al ocultar la pestaña.
 */
function MenuParticles() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const reduceMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let width = 1;
    let height = 1;
    let dpr = 1;

    // Arreglos planos preasignados: cero GC en el tick
    const px = new Float32Array(PARTICLE_COUNT);
    const py = new Float32Array(PARTICLE_COUNT);
    const vx = new Float32Array(PARTICLE_COUNT);
    const vy = new Float32Array(PARTICLE_COUNT);
    const size = new Float32Array(PARTICLE_COUNT);
    const baseAlpha = new Float32Array(PARTICLE_COUNT);
    const phase = new Float32Array(PARTICLE_COUNT);
    const freq = new Float32Array(PARTICLE_COUNT);
    const driftAmp = new Float32Array(PARTICLE_COUNT);
    const colorIdx = new Uint8Array(PARTICLE_COUNT);

    let seed = 0x9e3779b9;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x100000000;
    };

    const initParticles = () => {
      for (let i = 0; i < PARTICLE_COUNT; i++) {
        px[i] = rand() * width;
        py[i] = rand() * height;
        // Movimiento variado "de aquí para allá": unas suben, otras flotan en diagonal
        const dir = rand() < 0.72 ? -1 : 1;
        vy[i] = dir * (4 + rand() * 14);
        vx[i] = (rand() - 0.5) * 14;
        const r = rand();
        size[i] = r > 0.88 ? 2.4 : r > 0.52 ? 1.6 : 1.05;
        baseAlpha[i] = 0.18 + rand() * 0.42;
        phase[i] = rand() * Math.PI * 2;
        freq[i] = 0.45 + rand() * 1.15;
        driftAmp[i] = 6 + rand() * 16;
        colorIdx[i] = Math.floor(rand() * PARTICLE_COLORS.length);
      }
    };

    const resize = () => {
      const prevW = width;
      const prevH = height;
      width = Math.max(1, canvas.clientWidth || window.innerWidth);
      height = Math.max(1, canvas.clientHeight || window.innerHeight);
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      if (prevW > 1 && prevH > 1) {
        const sx = width / prevW;
        const sy = height / prevH;
        for (let i = 0; i < PARTICLE_COUNT; i++) {
          px[i] *= sx;
          py[i] *= sy;
        }
      }
    };

    resize();
    initParticles();

    const drawStatic = () => {
      ctx.clearRect(0, 0, width, height);
      for (let i = 0; i < PARTICLE_COUNT; i++) {
        const s = size[i];
        ctx.globalAlpha = baseAlpha[i] * 0.8;
        ctx.fillStyle = PARTICLE_COLORS[colorIdx[i]];
        ctx.fillRect(px[i], py[i], s, s);
      }
      ctx.globalAlpha = 1;
    };

    if (reduceMotion) {
      drawStatic();
      const onResize = () => {
        resize();
        drawStatic();
      };
      window.addEventListener('resize', onResize);
      return () => window.removeEventListener('resize', onResize);
    }

    let rafId = 0;
    let lastTime = performance.now();
    let elapsed = 0;
    let paused = document.hidden;

    const frame = (now: number) => {
      rafId = requestAnimationFrame(frame);
      if (paused) return;

      let dt = (now - lastTime) * 0.001;
      lastTime = now;
      if (dt < 0) dt = 0;
      if (dt > 0.05) dt = 0.05;
      elapsed += dt;

      ctx.clearRect(0, 0, width, height);

      for (let i = 0; i < PARTICLE_COUNT; i++) {
        const sway = Math.sin(elapsed * freq[i] + phase[i]) * driftAmp[i];
        const lift = Math.cos(elapsed * (freq[i] * 0.6) + phase[i] * 1.3) * 4;

        px[i] += (vx[i] + sway) * dt;
        py[i] += (vy[i] + lift) * dt;

        // Reentrada suave por bordes opuestos
        if (py[i] < -8) {
          py[i] = height + 6;
          px[i] = rand() * width;
        } else if (py[i] > height + 8) {
          py[i] = -6;
          px[i] = rand() * width;
        }
        if (px[i] < -8) px[i] = width + 6;
        else if (px[i] > width + 8) px[i] = -6;

        const twinkle = 0.55 + 0.45 * Math.sin(elapsed * (freq[i] * 1.55) + phase[i] * 2.1);
        const alpha = baseAlpha[i] * twinkle;
        const s = size[i];

        ctx.fillStyle = PARTICLE_COLORS[colorIdx[i]];
        ctx.globalAlpha = alpha;
        // Las motas más grandes ganan un leve destello en cruz monocromática
        if (s >= 2.2) {
          const cx = px[i];
          const cy = py[i];
          ctx.fillRect(cx - 0.5, cy - 0.5, 2, 2);
          ctx.globalAlpha = alpha * 0.45;
          ctx.fillRect(cx - 1.5, cy, 4, 1);
          ctx.fillRect(cx, cy - 1.5, 1, 4);
        } else {
          ctx.fillRect(px[i], py[i], s, s);
        }
      }
      ctx.globalAlpha = 1;
    };

    const handleVisibility = () => {
      paused = document.hidden;
      if (!paused) lastTime = performance.now();
    };

    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', handleVisibility);
    rafId = requestAnimationFrame(frame);

    return () => {
      if (rafId !== 0) cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 h-full w-full"
    />
  );
}

export function MainMenu({
  muted,
  musicMuted,
  onToggleMuted,
  onToggleMusicMuted,
  onPlay,
}: MainMenuProps) {
  const [view, setView] = useState<MenuView>('main');
  const [exiting, setExiting] = useState(false);
  const exitTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (exitTimerRef.current !== null) {
        window.clearTimeout(exitTimerRef.current);
      }
    };
  }, []);

  const handlePlay = () => {
    if (exiting) return;
    gameAudio.unlock();
    gameMusic.unlock();
    setExiting(true);
    exitTimerRef.current = window.setTimeout(() => {
      exitTimerRef.current = null;
      onPlay();
    }, 220);
  };

  return (
    <section
      aria-label="Menú principal de Umbra"
      className={`fixed inset-0 z-30 h-dvh w-full overflow-hidden bg-[#060607] touch-none select-none transition-opacity duration-200 ${
        exiting ? 'opacity-0' : 'opacity-100'
      }`}
    >
      {/* Fondo ilustrado gótico monocromático oscurecido */}
      <img
        src={menuBg}
        alt=""
        aria-hidden="true"
        draggable={false}
        className="pointer-events-none absolute inset-0 h-full w-full object-cover object-center brightness-[0.44] contrast-[1.08]"
      />

      {/* Viñetas oscuras para reforzar profundidad, espina izquierda y contraste del texto */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[linear-gradient(180deg,rgba(6,6,7,0.72)_0%,rgba(6,6,7,0.22)_34%,rgba(6,6,7,0.28)_64%,rgba(6,6,7,0.88)_92%,#060607_100%)]"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[linear-gradient(90deg,rgba(6,6,7,0.88)_0%,rgba(6,6,7,0.52)_22%,rgba(6,6,7,0.08)_55%,rgba(6,6,7,0.36)_100%)]"
      />

      {/* Partículas flotantes monocromáticas */}
      <MenuParticles />

      {/* Espina ornamental izquierda (inspirada en la 2.ª referencia, adaptada a celular) */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-y-0 left-[max(1.5rem,env(safe-area-inset-left))] flex w-4 flex-col items-center py-[max(2.75rem,env(safe-area-inset-top))]"
        style={{ paddingBottom: 'max(2.75rem, env(safe-area-inset-bottom))' }}
      >
        {/* Tramo superior afilado */}
        <div className="w-px flex-1 bg-[linear-gradient(180deg,transparent_0%,rgba(216,210,198,0.45)_22%,rgba(216,210,198,0.82)_100%)]" />

        {/* Tres estrellas de 4 puntas alineadas con el tercio inferior del menú */}
        <div className="my-2 flex flex-col items-center gap-[18px] text-[#D8D2C6]">
          <FourPointStar className="h-[9px] w-[9px] opacity-85" />
          <FourPointStar className="h-[15px] w-[15px]" />
          <FourPointStar className="h-[9px] w-[9px] opacity-85" />
        </div>

        {/* Tramo inferior afilado */}
        <div className="h-[14vh] max-h-[120px] min-h-[56px] w-px bg-[linear-gradient(180deg,rgba(216,210,198,0.82)_0%,rgba(216,210,198,0.35)_55%,transparent_100%)]" />
      </div>

      {/* Contenido principal: zona derecha junto a la espina */}
      <div
        className="relative flex h-full w-full flex-col justify-between pr-[max(1.75rem,env(safe-area-inset-right))] pl-[calc(max(1.5rem,env(safe-area-inset-left))+2.35rem)] pt-[max(5.5rem,calc(env(safe-area-inset-top)+4rem))] pb-[max(4.5rem,calc(env(safe-area-inset-bottom)+3rem))]"
      >
        {/* Tercio superior: título gótico + subtítulo + divisor horizontal */}
        <header className="menu-rise-in mt-[5vh] flex flex-col items-center text-center">
          <div className="relative inline-flex items-center justify-center">
            <FourPointStar className="absolute -left-5 bottom-4 h-[10px] w-[10px] text-[#D8D2C6]/80" />
            <h1 className="font-gothic text-[clamp(4.1rem,18vw,5.4rem)] leading-[0.92] tracking-[0.01em] text-[#D8D2C6] drop-shadow-[0_2px_10px_rgba(6,6,7,0.85)]">
              Umbra
            </h1>
            <FourPointStar className="absolute -right-5 top-5 h-[9px] w-[9px] text-[#D8D2C6]/75" />
          </div>

          <p className="font-serif-gothic mt-2 text-[12px] font-medium uppercase tracking-[0.28em] text-[#A9A297]">
            En la penumbra
          </p>

          {/* Divisor horizontal ornamental afilado */}
          <div
            aria-hidden="true"
            className="mt-4 flex w-full max-w-[230px] items-center gap-2 text-[#D8D2C6]"
          >
            <div className="h-px flex-1 bg-[linear-gradient(90deg,transparent_0%,rgba(216,210,198,0.85)_100%)]" />
            <FourPointStar className="h-[10px] w-[10px] shrink-0" />
            <div className="h-px flex-1 bg-[linear-gradient(270deg,transparent_0%,rgba(216,210,198,0.85)_100%)]" />
          </div>
        </header>

        {/* Tercio inferior (alcance del pulgar): opciones alineadas a la espina */}
        <nav
          aria-label={view === 'main' ? 'Opciones del menú' : 'Configuración'}
          className="mb-[5vh] flex min-h-[168px] flex-col justify-start"
        >
          {view === 'main' ? (
            <div key="main" className="menu-rise-in flex flex-col items-start gap-1">
              <button
                type="button"
                onClick={handlePlay}
                className="font-serif-gothic flex min-h-[52px] items-center gap-3 pr-6 text-left text-[29px] font-medium leading-none tracking-[0.04em] text-[#D8D2C6] transition-transform duration-100 active:scale-[0.97] active:opacity-80"
              >
                <span>Jugar</span>
                <FourPointStar className="mt-0.5 h-[9px] w-[9px] text-[#D8D2C6]/85" />
              </button>

              <button
                type="button"
                onClick={() => setView('settings')}
                className="font-serif-gothic flex min-h-[52px] items-center pr-6 text-left text-[25px] font-normal leading-none tracking-[0.04em] text-[#A9A297] transition-transform duration-100 active:scale-[0.97] active:text-[#D8D2C6]"
              >
                Configuración
              </button>
            </div>
          ) : (
            <div key="settings" className="menu-rise-in flex w-full max-w-[260px] flex-col items-start">
              <h2 className="font-serif-gothic text-[12px] font-medium uppercase tracking-[0.26em] text-[#A9A297]">
                Configuración
              </h2>
              <div
                aria-hidden="true"
                className="mt-2 mb-3 h-px w-full bg-[linear-gradient(90deg,rgba(216,210,198,0.55)_0%,transparent_100%)]"
              />

              <button
                type="button"
                aria-pressed={!musicMuted}
                onClick={onToggleMusicMuted}
                className="font-serif-gothic flex min-h-[52px] w-full items-center justify-between gap-4 border-b border-[#D8D2C6]/12 text-left transition-opacity duration-100 active:opacity-70"
              >
                <span className="text-[22px] tracking-[0.03em] text-[#D8D2C6]">Música</span>
                <span className="flex items-center gap-2 text-[14px] uppercase tracking-[0.14em] text-[#A9A297]">
                  <span>{musicMuted ? 'No' : 'Sí'}</span>
                  <FourPointStar
                    hollow={musicMuted}
                    className={`h-[10px] w-[10px] ${
                      musicMuted ? 'text-[#A9A297]/60' : 'text-[#D8D2C6]'
                    }`}
                  />
                </span>
              </button>

              <button
                type="button"
                aria-pressed={!muted}
                onClick={onToggleMuted}
                className="font-serif-gothic flex min-h-[52px] w-full items-center justify-between gap-4 border-b border-[#D8D2C6]/12 text-left transition-opacity duration-100 active:opacity-70"
              >
                <span className="text-[22px] tracking-[0.03em] text-[#D8D2C6]">Efectos</span>
                <span className="flex items-center gap-2 text-[14px] uppercase tracking-[0.14em] text-[#A9A297]">
                  <span>{muted ? 'No' : 'Sí'}</span>
                  <FourPointStar
                    hollow={muted}
                    className={`h-[10px] w-[10px] ${
                      muted ? 'text-[#A9A297]/60' : 'text-[#D8D2C6]'
                    }`}
                  />
                </span>
              </button>

              <button
                type="button"
                onClick={() => setView('main')}
                className="font-serif-gothic mt-3 flex min-h-[48px] items-center gap-2.5 pr-6 text-left text-[20px] tracking-[0.04em] text-[#A9A297] transition-transform duration-100 active:scale-[0.97] active:text-[#D8D2C6]"
              >
                <span aria-hidden="true" className="text-[16px] leading-none">
                  ‹
                </span>
                <span>Volver</span>
              </button>
            </div>
          )}
        </nav>
      </div>
    </section>
  );
}
