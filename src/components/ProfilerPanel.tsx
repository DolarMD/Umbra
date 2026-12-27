// Panel plegable del profiler móvil con métricas WebGL reales, historial sostenido y toggles A/B.

import { useEffect, useState } from 'react';
import type { ProfilerSnapshot } from '../game/profiler';

interface ProfilerPanelProps {
  getSnapshot: () => ProfilerSnapshot | null;
  onResetPeaks: () => void;
}

async function copyTextSafe(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Continúa al respaldo con textarea temporal (útil dentro de iframes restringidos)
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    area.style.left = '-9999px';
    document.body.appendChild(area);
    area.select();
    area.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

function fmtShortClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r < 10 ? '0' : ''}${r}`;
}

export function ProfilerPanel({ getSnapshot, onResetPeaks }: ProfilerPanelProps) {
  const [open, setOpen] = useState(false);
  const [snap, setSnap] = useState<ProfilerSnapshot | null>(null);
  const [copied, setCopied] = useState<'idle' | 'ok' | 'err'>('idle');

  useEffect(() => {
    if (!open) return;
    setSnap(getSnapshot());
    const id = window.setInterval(() => {
      setSnap(getSnapshot());
    }, 350);
    return () => window.clearInterval(id);
  }, [open, getSnapshot]);

  const handleCopy = async () => {
    const latest = getSnapshot();
    if (!latest) return;
    setSnap(latest);
    const ok = await copyTextSafe(latest.reportText);
    setCopied(ok ? 'ok' : 'err');
    window.setTimeout(() => setCopied('idle'), 1600);
  };

  const handleReset = () => {
    onResetPeaks();
    setSnap(getSnapshot());
  };

  return (
    <div
      onPointerDown={(e) => e.stopPropagation()}
      onPointerMove={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      className="fixed right-4 top-[max(3.15rem,calc(env(safe-area-inset-top)+2.4rem))] z-30 flex flex-col items-end gap-1.5 font-mono text-[11px] text-[#D8D2C6]"
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="border border-[#D8D2C6]/45 bg-[#060607]/88 px-2.5 py-1 tracking-wider uppercase active:bg-[#D8D2C6] active:text-[#060607]"
      >
        {open ? 'Cerrar' : 'Profiler'}
      </button>

      {open && snap && (
        <section className="w-[276px] max-w-[calc(100vw-2rem)] border border-[#D8D2C6]/45 bg-[#060607]/94 p-2.5 leading-snug tabular-nums">
          <div className="flex items-baseline justify-between border-b border-[#D8D2C6]/20 pb-1.5">
            <span className="text-sm font-semibold">{snap.fpsAvg.toFixed(0)} FPS</span>
            <span className="text-[10px] text-[#D8D2C6]/65">
              mín {snap.fpsMin.toFixed(0)} · {snap.frameAvgMs.toFixed(1)}ms
            </span>
          </div>

          <div className="mt-1.5 space-y-0.5 text-[10px]">
            <div className="flex justify-between">
              <span className="text-[#D8D2C6]/65">Frame p95 / max</span>
              <span>
                {snap.frameP95Ms.toFixed(1)} / {snap.frameMaxMs.toFixed(1)} ms
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#D8D2C6]/65">Upd / JS / GL</span>
              <span>
                {snap.updateAvgMs.toFixed(1)} / {Math.max(0, snap.renderAvgMs - snap.glAvgMs).toFixed(1)} / {snap.glAvgMs.toFixed(1)} ms
              </span>
            </div>
            <div className="flex justify-between text-[#D8D2C6]/80">
              <span>Espera GPU/VSync</span>
              <span>{snap.gapAvgMs.toFixed(1)} ms</span>
            </div>
            <div className="flex justify-between text-[#D8D2C6]/80">
              <span>luz · ent · cria · upl</span>
              <span>
                {snap.lightAvgMs.toFixed(1)} · {snap.entitiesAvgMs.toFixed(1)} ·{' '}
                {snap.creatureAvgMs.toFixed(1)} · {snap.uploadAvgMs.toFixed(1)}
              </span>
            </div>
            <div className="flex justify-between border-t border-[#D8D2C6]/15 pt-1">
              <span className="text-[#D8D2C6]/65">DC · Tri · Aros</span>
              <span>
                {snap.drawCallsAvg} · {snap.trianglesAvg} · {snap.tempRingsActive}
              </span>
            </div>
            <div className="flex justify-between text-[#D8D2C6]/80">
              <span>Mut · Piso · Rim · Msk</span>
              <span>
                {snap.triMutAvg} · {snap.triFxAvg} · {snap.triRimAvg} · {snap.triMaskAvg}
              </span>
            </div>
            <div className="flex justify-between text-[#D8D2C6]/80">
              <span>Pr · Ojo · Bos · Spr</span>
              <span>
                {snap.triPreyAvg} · {snap.triEyesAvg} · {snap.triBossAvg} · {snap.triSprAvg}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#D8D2C6]/65">Picos (f/gl/r/u)</span>
              <span>
                {snap.peakFrameMs.toFixed(0)} / {snap.peakGlMs.toFixed(1)} / {snap.peakRenderMs.toFixed(1)} / {snap.peakUploadMs.toFixed(1)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#D8D2C6]/65">Tirones &gt;34 / &gt;50</span>
              <span>
                {snap.slowFrames30} / {snap.slowFrames20} ({snap.totalFrames}f)
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#D8D2C6]/65">GPU real</span>
              <span>
                {snap.gpuBufW}×{snap.gpuBufH} (dpr {snap.dpr.toFixed(2)})
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#D8D2C6]/65">Mundo visible</span>
              <span>
                {snap.bufW}×{snap.bufH} (×{snap.scale.toFixed(2)})
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#D8D2C6]/65">Garabatos a/d/x</span>
              <span>
                {snap.enemiesActive} / {snap.enemiesDrawn} / {snap.enemiesCulled}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#D8D2C6]/65">Manchas d/x · Ojos</span>
              <span>
                {snap.stainsDrawn}/{snap.stainsCulled} · {snap.voidEyesActive}
              </span>
            </div>
            <div className="flex justify-between border-t border-[#D8D2C6]/15 pt-1">
              <span className="text-[#D8D2C6]/65">Ritmo</span>
              <span>
                {fmtShortClock(snap.directorElapsed)} · {snap.directorPhase} C{snap.directorCycle}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#D8D2C6]/65">Jefe</span>
              <span>
                {snap.bossState}
                {snap.bossVisibleOnScreen ? ' [VIS]' : ''}
                {snap.bossState === 'PATRULLA' || snap.bossState === 'CAZANDO'
                  ? ` ${Math.max(0, Math.round(snap.bossHp))}/${snap.bossMaxHp}`
                  : ''}
              </span>
            </div>
            {snap.worstBucket && (
              <div className="flex justify-between border-t border-[#D8D2C6]/15 pt-1 text-[#D8D2C6]/85">
                <span className="text-[#D8D2C6]/65">Peor 2s [{fmtShortClock(snap.worstBucket.elapsed)}]</span>
                <span>
                  {snap.worstBucket.fps.toFixed(0)}fps · gl{snap.worstBucket.glMs.toFixed(1)} · en{snap.worstBucket.enemies}
                </span>
              </div>
            )}
          </div>

          <div className="mt-2.5 flex gap-1.5">
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="flex-1 bg-[#D8D2C6] py-1.5 text-[10px] font-semibold tracking-wider uppercase text-[#060607] active:opacity-80"
            >
              {copied === 'ok' ? 'Copiado' : copied === 'err' ? 'Error al copiar' : 'Copiar'}
            </button>
            <button
              type="button"
              onClick={handleReset}
              className="border border-[#D8D2C6]/45 px-2.5 py-1.5 text-[10px] tracking-wider uppercase text-[#D8D2C6] active:bg-[#D8D2C6]/20"
            >
              Picos 0
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
