/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { Music, Volume2, VolumeX } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { InkBlotCard, MutationIcon } from './components/InkBlotCard';
import { MainMenu } from './components/MainMenu';
import { ProfilerPanel } from './components/ProfilerPanel';
import { gameAudio } from './game/audio';
import { gameMusic } from './game/music';
import { BOSS_MAX_HP, FIRST_MUTATION_COST, MUTATION_RANGE_BONUS } from './game/constants';
import { GameEngine } from './game/engine';
import type { HudSnapshot } from './game/gameState';
import {
  createEmptyMutationLevels,
  MAX_ACTIVE_SLOTS,
  MAX_PASSIVE_SLOTS,
  MUTATION_BY_ID,
  type MutationId,
} from './game/mutations';

const INITIAL_HUD: HudSnapshot = {
  phase: 'PLAYING',
  eaten: 0,
  totalEaten: 0,
  nextThreshold: FIRST_MUTATION_COST,
  mutationRank: 0,
  grabRangeBonus: MUTATION_RANGE_BONUS,
  choices: [],
  mutationLevels: createEmptyMutationLevels(),
  activeSlots: [],
  passiveSlots: [],
  blotSeed: 101,
  bossVisible: false,
  bossHp: BOSS_MAX_HP,
  bossMaxHp: BOSS_MAX_HP,
  bossHurt: false,
};

export default function App() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<GameEngine | null>(null);
  const pickTimerRef = useRef<number | null>(null);
  const [screen, setScreen] = useState<'menu' | 'playing'>('menu');
  const [touched, setTouched] = useState(false);
  const [hud, setHud] = useState<HudSnapshot>(INITIAL_HUD);
  const [pickingId, setPickingId] = useState<MutationId | null>(null);
  const [inspectedId, setInspectedId] = useState<MutationId | null>(null);
  const [muted, setMuted] = useState(() => gameAudio.isMuted());
  const [musicMuted, setMusicMuted] = useState(() => gameMusic.isMuted());

  useEffect(() => {
    if (screen !== 'playing') return;
    const container = containerRef.current;
    if (!container) return;

    setTouched(false);
    setHud(INITIAL_HUD);
    setPickingId(null);
    setInspectedId(null);

    const engine = new GameEngine(
      container,
      () => setTouched(true),
      (snapshot) => {
        setPickingId(null);
        if (snapshot.phase === 'GAME_OVER') {
          setInspectedId(null);
        }
        setHud(snapshot);
      }
    );
    engineRef.current = engine;
    void engine.start();

    return () => {
      if (pickTimerRef.current !== null) {
        window.clearTimeout(pickTimerRef.current);
      }
      engineRef.current = null;
      engine.destroy();
    };
  }, [screen]);

  const handleToggleMuted = useCallback(() => {
    setMuted(gameAudio.toggleMute());
  }, []);

  const handleToggleMusicMuted = useCallback(() => {
    setMusicMuted(gameMusic.toggleMute());
  }, []);

  const handleStartGame = useCallback(() => {
    setScreen('playing');
  }, []);

  const handleReturnToMenu = useCallback(() => {
    setScreen('menu');
  }, []);

  const handlePickMutation = (id: MutationId) => {
    if (pickingId !== null) return;
    setPickingId(id);
    pickTimerRef.current = window.setTimeout(() => {
      pickTimerRef.current = null;
      engineRef.current?.applyMutation(id);
    }, 150);
  };

  const getProfilerSnapshot = useCallback(
    () => engineRef.current?.getProfilerSnapshot() ?? null,
    []
  );
  const handleResetProfilerPeaks = useCallback(() => {
    engineRef.current?.resetProfilerPeaks();
  }, []);

  const progress = Math.min(1, hud.nextThreshold > 0 ? hud.eaten / hud.nextThreshold : 0);
  const bossRatio = Math.max(0, Math.min(1, hud.bossMaxHp > 0 ? hud.bossHp / hud.bossMaxHp : 0));

  if (screen === 'menu') {
    return (
      <main className="fixed inset-0 w-full h-dvh overflow-hidden bg-[#060607] touch-none select-none">
        <MainMenu
          muted={muted}
          musicMuted={musicMuted}
          onToggleMuted={handleToggleMuted}
          onToggleMusicMuted={handleToggleMusicMuted}
          onPlay={handleStartGame}
        />
      </main>
    );
  }

  return (
    <main className="fixed inset-0 w-full h-dvh overflow-hidden bg-[#060607] touch-none select-none">
      <div
        ref={containerRef}
        className="w-full h-full touch-none select-none"
        aria-label="Área de juego"
      />

      {/* Barra mínima superior de mutación + 2 filas de 6 casillas (activas y pasivas) */}
      <div className="pointer-events-none fixed inset-x-0 top-0 z-10 flex flex-col gap-1.5 px-5 pt-[max(1rem,env(safe-area-inset-top))]">
        <div className="flex items-center justify-between gap-3">
          <div className="h-[3px] flex-1 bg-[#D8D2C6]/15 overflow-hidden">
            <div
              className="h-full bg-[#D8D2C6] transition-transform duration-150 origin-left"
              style={{ transform: `scaleX(${progress})` }}
            />
          </div>
          <span className="text-xs tabular-nums text-[#D8D2C6]/65 whitespace-nowrap shrink-0">
            {hud.eaten}/{hud.nextThreshold}
            {hud.mutationRank > 0 ? ` · Nv. ${hud.mutationRank + 1}` : ''}
          </span>
          <div className="pointer-events-auto flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={handleToggleMusicMuted}
              aria-label={musicMuted ? 'Activar música' : 'Silenciar música'}
              aria-pressed={!musicMuted}
              className={`relative flex h-7 w-7 shrink-0 items-center justify-center border bg-[#060607]/70 active:scale-95 ${
                musicMuted
                  ? 'border-[#D8D2C6]/20 text-[#D8D2C6]/40'
                  : 'border-[#D8D2C6]/30 text-[#D8D2C6]/80'
              }`}
            >
              <Music className="h-3.5 w-3.5" />
              {musicMuted && (
                <span
                  aria-hidden="true"
                  className="absolute h-[1.5px] w-4 rotate-45 bg-[#D8D2C6]/70"
                />
              )}
            </button>
            <button
              type="button"
              onClick={handleToggleMuted}
              aria-label={muted ? 'Activar efectos' : 'Silenciar efectos'}
              aria-pressed={!muted}
              className={`flex h-7 w-7 shrink-0 items-center justify-center border bg-[#060607]/70 active:scale-95 ${
                muted
                  ? 'border-[#D8D2C6]/20 text-[#D8D2C6]/40'
                  : 'border-[#D8D2C6]/30 text-[#D8D2C6]/80'
              }`}
            >
              {muted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
            </button>
          </div>
        </div>

        {(hud.phase === 'PLAYING' || hud.phase === 'MUTATION') && (
          <div className="flex flex-col items-start gap-1" aria-label="Casillas de mutación">
            {/* Fila 1: 6 poderes activos */}
            <div className="flex items-center gap-1" aria-label="Activas">
              {Array.from({ length: MAX_ACTIVE_SLOTS }).map((_, idx) => {
                const id = hud.activeSlots[idx];
                const lv = id ? hud.mutationLevels[id] : 0;
                const isSelected = Boolean(id && inspectedId === id);
                if (!id) {
                  return (
                    <div
                      key={`a-${idx}`}
                      className="relative flex h-6 w-6 items-center justify-center border border-[#D8D2C6]/16 bg-[#060607]/72"
                    />
                  );
                }
                return (
                  <button
                    key={`a-${idx}`}
                    type="button"
                    aria-label={`${MUTATION_BY_ID[id].name}, nivel ${lv}`}
                    aria-pressed={isSelected}
                    onPointerDown={(e) => e.stopPropagation()}
                    onPointerMove={(e) => e.stopPropagation()}
                    onPointerUp={(e) => e.stopPropagation()}
                    onClick={() => setInspectedId((prev) => (prev === id ? null : id))}
                    className={`pointer-events-auto relative flex h-6 w-6 items-center justify-center border bg-[#060607]/82 transition-colors active:scale-95 ${
                      isSelected ? 'border-[#FAF7F4]' : 'border-[#D8D2C6]/50'
                    }`}
                  >
                    <MutationIcon id={id} className="h-[15px] w-[15px]" />
                    {lv > 0 && (
                      <span className="absolute -bottom-[1px] right-[1px] font-mono text-[7px] leading-none tabular-nums text-[#FAF7F4]/90">
                        {lv}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {/* Fila 2: 6 pasivas */}
            <div className="flex items-center gap-1" aria-label="Pasivas">
              {Array.from({ length: MAX_PASSIVE_SLOTS }).map((_, idx) => {
                const id = hud.passiveSlots[idx];
                const lv = id ? hud.mutationLevels[id] : 0;
                const isSelected = Boolean(id && inspectedId === id);
                if (!id) {
                  return (
                    <div
                      key={`p-${idx}`}
                      className="relative flex h-6 w-6 items-center justify-center rounded-[4px] border border-dashed border-[#D8D2C6]/14 bg-[#060607]/62"
                    />
                  );
                }
                return (
                  <button
                    key={`p-${idx}`}
                    type="button"
                    aria-label={`${MUTATION_BY_ID[id].name}, nivel ${lv}`}
                    aria-pressed={isSelected}
                    onPointerDown={(e) => e.stopPropagation()}
                    onPointerMove={(e) => e.stopPropagation()}
                    onPointerUp={(e) => e.stopPropagation()}
                    onClick={() => setInspectedId((prev) => (prev === id ? null : id))}
                    className={`pointer-events-auto relative flex h-6 w-6 items-center justify-center rounded-[4px] border bg-[#060607]/76 transition-colors active:scale-95 ${
                      isSelected ? 'border-[#FAF7F4]' : 'border-[#D8D2C6]/42'
                    }`}
                  >
                    <MutationIcon id={id} className="h-[15px] w-[15px]" />
                    {lv > 0 && (
                      <span className="absolute -bottom-[1px] right-[1px] font-mono text-[7px] leading-none tabular-nums text-[#D8D2C6]/90">
                        {lv}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {/* Ventanita flotante no bloqueante con info de la casilla elegida */}
            {inspectedId && hud.mutationLevels[inspectedId] > 0 && (() => {
              const def = MUTATION_BY_ID[inspectedId];
              const lv = hud.mutationLevels[inspectedId];
              return (
                <div
                  role="dialog"
                  aria-label={def.name}
                  onPointerDown={(e) => e.stopPropagation()}
                  onPointerMove={(e) => e.stopPropagation()}
                  onPointerUp={(e) => e.stopPropagation()}
                  onDoubleClick={() => setInspectedId(null)}
                  className="pointer-events-auto mt-0.5 flex w-[224px] max-w-[calc(100vw-2.5rem)] items-start gap-2 border border-[#D8D2C6]/45 bg-[#060607]/90 px-2.5 py-1.5 text-[#D8D2C6]"
                >
                  <MutationIcon id={inspectedId} className="mt-0.5 h-4 w-4" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="truncate text-[11px] font-medium leading-tight text-[#FAF7F4]">
                        {def.name}
                      </span>
                      <span className="shrink-0 font-mono text-[9px] tabular-nums text-[#D8D2C6]/70">
                        Nv. {lv}/{def.maxLevel}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[10px] leading-snug text-[#D8D2C6]/72">
                      {def.desc}
                    </p>
                  </div>
                </div>
              );
            })()}
          </div>
        )}
      </div>

      {/* Profiler móvil plegable con reporte copiable */}
      <ProfilerPanel
        getSnapshot={getProfilerSnapshot}
        onResetPeaks={handleResetProfilerPeaks}
      />

      {/* Barra de vida vertical del jefe colosal (borde derecho, lejos del pulgar) */}
      {hud.phase === 'PLAYING' && hud.bossVisible && (
        <div
          className="pointer-events-none fixed inset-y-0 right-0 flex items-center pr-[max(0.9rem,env(safe-area-inset-right))]"
          aria-label="Vida del jefe"
        >
          <div className="flex flex-col items-center gap-1.5">
            <span className="font-mono text-[9px] tabular-nums leading-none text-[#FAF7F4]/85">
              {hud.bossHp}
            </span>
            <div
              className={`relative h-[168px] w-[8px] border bg-[#060607]/90 overflow-hidden transition-colors duration-75 ${
                hud.bossHurt ? 'border-[#FAF7F4]' : 'border-[#D8D2C6]/50'
              }`}
            >
              <div
                className={`absolute inset-x-0 bottom-0 h-full origin-bottom transition-transform duration-100 ${
                  hud.bossHurt ? 'bg-[#FAF7F4]' : 'bg-[#D8D2C6]'
                }`}
                style={{ transform: `scaleY(${bossRatio})` }}
              />
              {/* Marca del 50% (cambio de fase) */}
              <div className="absolute inset-x-0 top-1/2 h-[1px] -translate-y-1/2 bg-[#060607]/85" />
            </div>
            <span className="font-mono text-[9px] tracking-[0.16em] uppercase text-[#D8D2C6]/70 [writing-mode:vertical-rl]">
              Coloso
            </span>
          </div>
        </div>
      )}

      {/* Indicación efímera del primer toque */}
      {hud.phase === 'PLAYING' && (
        <p
          aria-hidden={touched}
          className={`pointer-events-none fixed inset-x-0 bottom-0 flex justify-center pb-[max(2.25rem,env(safe-area-inset-bottom))] text-xs tracking-wide text-[#D8D2C6]/45 transition-opacity duration-300 ${
            touched ? 'opacity-0' : 'opacity-100'
          }`}
        >
          Toca y arrastra para moverte
        </p>
      )}

      {/* Selección de mutación: 3 manchas de tinta pixeladas flotantes */}
      {hud.phase === 'MUTATION' && (
        <div className="fixed inset-0 z-20 flex flex-col items-center justify-center bg-[#060607]/62 px-5 py-[max(1.5rem,env(safe-area-inset-top))]">
          <p className="mb-4 text-xs tracking-[0.18em] uppercase text-[#D8D2C6]/75">
            Elige una mutación
          </p>
          <div className="flex w-full max-w-[340px] flex-col gap-3.5">
            {hud.choices.map((id, idx) => (
              <InkBlotCard
                key={`${hud.blotSeed}-${id}`}
                mutation={MUTATION_BY_ID[id]}
                currentLevel={hud.mutationLevels[id]}
                seed={hud.blotSeed + idx * 97 + id.length * 31}
                index={idx}
                selected={pickingId === id}
                dimmed={pickingId !== null && pickingId !== id}
                disabled={pickingId !== null}
                onSelect={handlePickMutation}
              />
            ))}
          </div>
        </div>
      )}

      {/* Pantalla final simple */}
      {hud.phase === 'GAME_OVER' && (
        <div className="fixed inset-0 z-20 flex items-center justify-center bg-[#060607]/82 px-6">
          <section className="w-full max-w-xs border border-[#D8D2C6]/35 bg-[#060607] p-6 text-center text-[#D8D2C6]">
            <h2 className="text-xl font-medium tracking-tight">La luz se apagó</h2>
            <p className="mt-2 text-sm tabular-nums text-[#D8D2C6]/70">
              {hud.totalEaten} {hud.totalEaten === 1 ? 'presa devorada' : 'presas devoradas'}
              {hud.mutationRank > 0 ? ` · Nv. ${hud.mutationRank + 1}` : ''}
            </p>
            <button
              type="button"
              onClick={() => engineRef.current?.restart()}
              className="mt-6 flex h-12 w-full items-center justify-center bg-[#D8D2C6] text-sm font-medium text-[#060607] transition-transform active:scale-[0.98]"
            >
              Reintentar
            </button>
            <button
              type="button"
              onClick={handleReturnToMenu}
              className="mt-2.5 flex h-11 w-full items-center justify-center border border-[#D8D2C6]/25 text-xs uppercase tracking-[0.14em] text-[#A9A297] transition-transform active:scale-[0.98] active:text-[#D8D2C6]"
            >
              Menú principal
            </button>
          </section>
        </div>
      )}
    </main>
  );
}
