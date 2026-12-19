import { useEffect, useRef, useState } from "react";
import { Howl, Howler } from "howler";
import { usePlayerStore } from "../../store/playerStore";
import { useLibraryStore } from "../../store/libraryStore";

type SpectrumMode = "mirrored" | "wave" | "radial";

const BAR_COUNT = 64;
const FFT_SIZE = 2048;
const STORAGE_KEY = "muze:spectrumMode";
const mediaAnalysers = new WeakMap<HTMLMediaElement, AnalyserNode>();

function parseHexRgb(color: string): [number, number, number] {
  const clean = color.trim().replace("#", "");
  if (clean.length === 3) {
    return [
      parseInt(clean[0] + clean[0], 16) || 200,
      parseInt(clean[1] + clean[1], 16) || 169,
      parseInt(clean[2] + clean[2], 16) || 110,
    ];
  }
  if (clean.length >= 6) {
    return [
      parseInt(clean.slice(0, 2), 16) || 200,
      parseInt(clean.slice(2, 4), 16) || 169,
      parseInt(clean.slice(4, 6), 16) || 110,
    ];
  }
  return [200, 169, 110];
}

function rgba([r, g, b]: [number, number, number], alpha: number): string {
  return `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${alpha})`;
}

/** Shifts RGB slightly to create a harmonious companion tint without clashing. */
function companionRgb([r, g, b]: [number, number, number]): [number, number, number] {
  return [
    Math.min(255, Math.round(b * 0.55 + r * 0.35 + 45)),
    Math.min(255, Math.round(r * 0.3 + g * 0.65 + 30)),
    Math.min(255, Math.round(g * 0.4 + b * 0.6 + 55)),
  ];
}

function getAnalyser(howl: Howl | null): AnalyserNode | null {
  const context = Howler.ctx;
  if (!context || !howl) return null;

  const configure = (node: AnalyserNode) => {
    node.fftSize = FFT_SIZE;
    node.smoothingTimeConstant = 0.78;
    node.minDecibels = -85;
    node.maxDecibels = -18;
    return node;
  };

  const sound = (howl as unknown as { _sounds?: Array<{ _node?: unknown }> })._sounds?.[0];
  const mediaNode = sound?._node;
  if (mediaNode instanceof HTMLMediaElement) {
    if (mediaNode.crossOrigin !== "anonymous") return null;
    const existing = mediaAnalysers.get(mediaNode);
    if (existing) return configure(existing);

    try {
      const source = context.createMediaElementSource(mediaNode);
      const analyser = configure(context.createAnalyser());
      source.connect(analyser);
      analyser.connect(context.destination);
      mediaAnalysers.set(mediaNode, analyser);
      return analyser;
    } catch (error) {
      console.warn("[AudioSpectrum] Could not attach to the player audio:", error);
      return null;
    }
  }

  const masterGain = Howler.masterGain;
  if (!masterGain) return null;
  const analyser = configure(context.createAnalyser());
  masterGain.connect(analyser);
  return analyser;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
) {
  const r = Math.min(radius, w / 2, h / 2);
  if (r <= 0) {
    ctx.fillRect(x, y, w, h);
    return;
  }
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
}

/** Draws only Muze's Howler audio graph; it never reads system audio. */
export function AudioSpectrum({
  hideControls = false,
  coverSrc,
}: {
  hideControls?: boolean;
  coverSrc?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const howl = usePlayerStore((state) => state._howl);
  const isPlaying = usePlayerStore((state) => state.isPlaying);
  const currentSong = usePlayerStore((state) => state.currentSong);
  const library = useLibraryStore((state) => state.library);

  const [mode, setMode] = useState<SpectrumMode>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved === "mirrored" || saved === "wave" || saved === "radial") return saved;
    } catch { /* ignore */ }
    return "mirrored";
  });

  const handleModeChange = (next: SpectrumMode) => {
    setMode(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch { /* ignore */ }
  };

  const artist = currentSong
    ? (library?.artists.find((a) => a.id === currentSong.artistId) ?? null)
    : null;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const accentHex =
      getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#c8a96e";
    const primary = parseHexRgb(accentHex);
    const secondary = companionRgb(primary);

    let frameId = 0;
    let analyser: AnalyserNode | null = null;
    let frequencies: Uint8Array<ArrayBuffer> | null = null;

    const smooth = new Float32Array(BAR_COUNT);
    const peaks = new Float32Array(BAR_COUNT);
    const peakHold = new Float32Array(BAR_COUNT);
    let phase = 0;

    const computeBands = (sampleRate: number, binCount: number) => {
      const fMin = 38;
      const fMax = Math.min(14500, sampleRate * 0.45);
      const ratio = fMax / fMin;

      for (let i = 0; i < BAR_COUNT; i++) {
        const t0 = i / BAR_COUNT;
        const t1 = (i + 1) / BAR_COUNT;
        const fLo = fMin * Math.pow(ratio, t0);
        const fHi = fMin * Math.pow(ratio, t1);

        const binLo = Math.max(1, Math.floor((fLo * FFT_SIZE) / sampleRate));
        const binHi = Math.max(binLo, Math.min(binCount - 1, Math.ceil((fHi * FFT_SIZE) / sampleRate)));

        let raw = 0;
        if (frequencies) {
          let sum = 0;
          let maxVal = 0;
          for (let b = binLo; b <= binHi; b++) {
            const v = frequencies[b] / 255;
            sum += v;
            if (v > maxVal) maxVal = v;
          }
          const avg = sum / (binHi - binLo + 1);
          // Blend peak and average so sharp transients pop while harmonic width stays full
          const combined = maxVal * 0.65 + avg * 0.35;
          // Mild tilt boosts mids/treble relative to sub-bass so every bar dances evenly
          const tilt = 0.74 + 0.56 * t0;
          raw = Math.min(1, Math.pow(combined * tilt, 1.12));
        }

        // Gentle idle breathing ripple when paused or silent
        const idle = Math.sin(phase * 1.4 + i * 0.24) * 0.015 + 0.02;
        const target = isPlaying ? Math.max(idle, raw) : idle;

        // Smooth attack & fluid decay
        const rate = target > smooth[i] ? 0.44 : 0.16;
        smooth[i] += (target - smooth[i]) * rate;

        // Peak-hold caps with gravity
        if (smooth[i] >= peaks[i]) {
          peaks[i] = smooth[i];
          peakHold[i] = 16;
        } else if (peakHold[i] > 0) {
          peakHold[i] -= 1;
        } else {
          peaks[i] = Math.max(smooth[i], peaks[i] - 0.008);
        }
      }
    };

    const draw = () => {
      phase += 0.025;
      const bounds = canvas.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const width = Math.max(1, Math.round(bounds.width * dpr));
      const height = Math.max(1, Math.round(bounds.height * dpr));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }

      if (!analyser) {
        analyser = getAnalyser(howl);
        frequencies = analyser ? new Uint8Array(analyser.frequencyBinCount) : null;
      }
      if (analyser && frequencies) analyser.getByteFrequencyData(frequencies);

      const sampleRate = analyser?.context.sampleRate ?? 44100;
      const binCount = frequencies?.length ?? FFT_SIZE / 2;
      computeBands(sampleRate, binCount);

      // Compute bass energy for ambient bloom
      let bassSum = 0;
      for (let i = 0; i < 10; i++) bassSum += smooth[i];
      const bass = bassSum / 10;

      ctx.clearRect(0, 0, width, height);

      // Full-viewport bass-reactive ambient bloom (no canvas box clipping)
      const cx = width / 2;
      const cy = height / 2;
      const glowRadius = Math.max(width, height) * (0.45 + bass * 0.15);
      const ambient = ctx.createRadialGradient(cx, cy, 0, cx, cy, glowRadius);
      ambient.addColorStop(0, rgba(primary, 0.09 + bass * 0.15));
      ambient.addColorStop(0.5, rgba(secondary, 0.03 + bass * 0.06));
      ambient.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = ambient;
      ctx.fillRect(0, 0, width, height);

      // Bounded stage inside the full-viewport canvas
      const stageW = Math.min(width * 0.86, 1280 * dpr);
      const stageX = (width - stageW) / 2;
      const stageH = Math.min(height * 0.56, 480 * dpr);
      const stageTop = (height - stageH) / 2;

      if (mode === "mirrored") {
        const horizonY = stageTop + stageH * 0.62;
        const maxUp = stageH * 0.58;
        const maxDown = stageH * 0.28;
        const gap = 4.5 * dpr;
        const barWidth = Math.max(2 * dpr, (stageW - gap * (BAR_COUNT - 1)) / BAR_COUNT);
        const radius = barWidth * 0.45;

        // Luminous horizon hairline
        const lineGrad = ctx.createLinearGradient(stageX, horizonY, stageX + stageW, horizonY);
        lineGrad.addColorStop(0, "rgba(255,255,255,0)");
        lineGrad.addColorStop(0.2, rgba(primary, 0.35 + bass * 0.3));
        lineGrad.addColorStop(0.5, rgba(secondary, 0.55 + bass * 0.3));
        lineGrad.addColorStop(0.8, rgba(primary, 0.35 + bass * 0.3));
        lineGrad.addColorStop(1, "rgba(255,255,255,0)");
        ctx.fillStyle = lineGrad;
        ctx.fillRect(stageX, horizonY - 0.75 * dpr, stageW, 1.5 * dpr);

        const upGrad = ctx.createLinearGradient(0, horizonY, 0, horizonY - maxUp);
        upGrad.addColorStop(0, rgba(secondary, 0.65));
        upGrad.addColorStop(0.5, rgba(primary, 0.92));
        upGrad.addColorStop(1, "rgba(255, 255, 255, 0.96)");

        const downGrad = ctx.createLinearGradient(0, horizonY, 0, horizonY + maxDown);
        downGrad.addColorStop(0, rgba(secondary, 0.34));
        downGrad.addColorStop(0.6, rgba(primary, 0.14));
        downGrad.addColorStop(1, rgba(primary, 0));

        for (let i = 0; i < BAR_COUNT; i++) {
          const val = smooth[i];
          const barH = Math.max(3 * dpr, val * maxUp);
          const x = stageX + i * (barWidth + gap);

          // Upper glowing bar
          ctx.save();
          ctx.shadowColor = rgba(primary, 0.35 + val * 0.45);
          ctx.shadowBlur = (6 + val * 14) * dpr;
          ctx.fillStyle = upGrad;
          drawRoundedRect(ctx, x, horizonY - barH, barWidth, barH, radius);
          ctx.restore();

          // Floating peak-hold cap
          const peakH = Math.max(barH + 4 * dpr, peaks[i] * maxUp);
          const capY = horizonY - peakH - 3 * dpr;
          ctx.fillStyle = rgba([255, 255, 255], 0.45 + val * 0.45);
          drawRoundedRect(ctx, x, capY, barWidth, 2.2 * dpr, 1.1 * dpr);

          // Subtle glass reflection below horizon
          const reflectH = Math.max(2 * dpr, val * maxDown);
          ctx.fillStyle = downGrad;
          drawRoundedRect(ctx, x, horizonY + 2 * dpr, barWidth, reflectH, radius);
        }
      } else if (mode === "wave") {
        const midY = height * 0.5;
        const maxAmp = stageH * 0.42;

        const drawRibbon = (
          offsetScale: number,
          phaseShift: number,
          fillAlpha: number,
          strokeColor: string,
          lineWidth: number,
          blur: number,
        ) => {
          const ptsTop: Array<[number, number]> = [];
          const ptsBot: Array<[number, number]> = [];

          for (let i = 0; i < BAR_COUNT; i++) {
            const x = stageX + (i / (BAR_COUNT - 1)) * stageW;
            // Fade edges gently to 0 at left/right margins
            const env = Math.sin((i / (BAR_COUNT - 1)) * Math.PI);
            const ripple = Math.sin(phase * 1.8 + i * 0.28 + phaseShift) * 0.04;
            const amp = Math.max(2 * dpr, (smooth[i] * offsetScale + ripple) * maxAmp * (0.25 + 0.75 * env));
            ptsTop.push([x, midY - amp]);
            ptsBot.push([x, midY + amp * 0.72]);
          }

          const traceSpline = (pts: Array<[number, number]>, reverse = false) => {
            const ordered = reverse ? [...pts].reverse() : pts;
            if (!reverse) ctx.moveTo(ordered[0][0], ordered[0][1]);
            else ctx.lineTo(ordered[0][0], ordered[0][1]);
            for (let i = 0; i < ordered.length - 1; i++) {
              const xc = (ordered[i][0] + ordered[i + 1][0]) / 2;
              const yc = (ordered[i][1] + ordered[i + 1][1]) / 2;
              ctx.quadraticCurveTo(ordered[i][0], ordered[i][1], xc, yc);
            }
            const last = ordered[ordered.length - 1];
            ctx.lineTo(last[0], last[1]);
          };

          const grad = ctx.createLinearGradient(0, midY - maxAmp, 0, midY + maxAmp);
          grad.addColorStop(0, rgba(primary, fillAlpha));
          grad.addColorStop(0.5, rgba(secondary, fillAlpha * 1.25));
          grad.addColorStop(1, rgba(primary, fillAlpha * 0.45));

          ctx.save();
          ctx.beginPath();
          traceSpline(ptsTop, false);
          traceSpline(ptsBot, true);
          ctx.closePath();
          ctx.fillStyle = grad;
          ctx.fill();

          ctx.beginPath();
          traceSpline(ptsTop, false);
          ctx.strokeStyle = strokeColor;
          ctx.lineWidth = lineWidth * dpr;
          ctx.shadowColor = strokeColor;
          ctx.shadowBlur = blur * dpr;
          ctx.stroke();

          ctx.beginPath();
          traceSpline(ptsBot, false);
          ctx.strokeStyle = rgba(secondary, 0.45);
          ctx.lineWidth = Math.max(1, lineWidth * 0.6) * dpr;
          ctx.stroke();
          ctx.restore();
        };

        drawRibbon(1.05, 0, 0.16, rgba(secondary, 0.7), 1.6, 10);
        drawRibbon(0.84, 1.3, 0.24, rgba(primary, 0.92), 2.2, 16);
        drawRibbon(0.56, 2.7, 0.18, "rgba(255,255,255,0.88)", 1.3, 8);
      } else {
        // Radial Pulse Ring
        const centerX = width / 2;
        const centerY = height / 2;
        const minDim = Math.min(stageW, stageH);
        const baseRadius = minDim * (0.26 + bass * 0.035);
        const maxBarLen = minDim * 0.22;

        // Inner pulsing halo ring
        ctx.save();
        ctx.beginPath();
        ctx.arc(centerX, centerY, baseRadius - 4 * dpr, 0, Math.PI * 2);
        ctx.strokeStyle = rgba(primary, 0.35 + bass * 0.4);
        ctx.lineWidth = 1.6 * dpr;
        ctx.shadowColor = rgba(primary, 0.6);
        ctx.shadowBlur = 12 * dpr;
        ctx.stroke();
        ctx.restore();

        // Symmetrical radial bars around the ring
        const count = BAR_COUNT;
        const barW = Math.max(2.2 * dpr, ((2 * Math.PI * baseRadius) / count) * 0.56);

        for (let i = 0; i < count; i++) {
          // Mirror low->high across left & right semicircles for balanced visual symmetry
          const bandIdx = i < count / 2 ? i * 2 : (count - 1 - i) * 2 + 1;
          const val = smooth[Math.min(BAR_COUNT - 1, bandIdx)];
          const len = Math.max(4 * dpr, val * maxBarLen);
          const angle = (i / count) * Math.PI * 2 - Math.PI / 2 + phase * 0.12;

          ctx.save();
          ctx.translate(centerX, centerY);
          ctx.rotate(angle);

          const barGrad = ctx.createLinearGradient(0, -baseRadius, 0, -(baseRadius + len));
          barGrad.addColorStop(0, rgba(secondary, 0.72));
          barGrad.addColorStop(0.55, rgba(primary, 0.94));
          barGrad.addColorStop(1, "rgba(255,255,255,0.96)");

          ctx.shadowColor = rgba(primary, 0.35 + val * 0.4);
          ctx.shadowBlur = (6 + val * 10) * dpr;
          ctx.fillStyle = barGrad;
          drawRoundedRect(ctx, -barW / 2, -(baseRadius + len), barW, len, barW * 0.45);
          ctx.restore();
        }
      }

      frameId = requestAnimationFrame(draw);
    };

    draw();
    return () => {
      cancelAnimationFrame(frameId);
    };
  }, [howl, isPlaying, mode]);

  return (
    <div
      aria-label="Audio spectrum"
      style={{
        position: "absolute",
        inset: 0,
        zIndex: 3,
        pointerEvents: "none",
      }}
    >
      {/* Full-viewport spectrum & ambient glow canvas */}
      <canvas
        ref={canvasRef}
        style={{
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
          display: "block",
        }}
      />

      {/* Top-center Visualizer Mode Pill (auto-fades with fullscreen idle controls) */}
      <div
        style={{
          position: "absolute",
          top: 12,
          left: "50%",
          transform: "translateX(-50%)",
          zIndex: 7,
          display: "flex",
          gap: 4,
          padding: 4,
          borderRadius: 999,
          background: "rgba(0,0,0,0.28)",
          border: "1px solid rgba(255,255,255,0.12)",
          backdropFilter: "blur(12px)",
          opacity: hideControls ? 0 : 1,
          pointerEvents: hideControls ? "none" : "auto",
          transition: "opacity 220ms ease",
        }}
      >
        {(
          [
            { id: "mirrored", label: "Prism" },
            { id: "wave", label: "Aura" },
            { id: "radial", label: "Pulse" },
          ] as const
        ).map((item) => {
          const active = mode === item.id;
          return (
            <button
              key={item.id}
              onClick={() => handleModeChange(item.id)}
              style={{
                padding: "5px 11px",
                borderRadius: 999,
                fontSize: 11,
                fontWeight: 700,
                background: active ? "var(--accent)" : "transparent",
                color: active ? "#000" : "rgba(255,255,255,0.72)",
                cursor: "pointer",
                transition: "background var(--transition), color var(--transition)",
              }}
            >
              {item.label}
            </button>
          );
        })}
      </div>

      {/* Subtle circular album medallion nestled inside Pulse Ring mode */}
      {mode === "radial" && coverSrc && (
        <div
          style={{
            position: "absolute",
            top: "50%",
            left: "50%",
            transform: "translate(-50%, -50%)",
            width: "min(16vh, 130px)",
            height: "min(16vh, 130px)",
            borderRadius: "50%",
            overflow: "hidden",
            border: "1px solid rgba(255,255,255,0.2)",
            boxShadow: "0 0 32px rgba(0,0,0,0.75)",
            opacity: 0.9,
          }}
        >
          <img
            src={coverSrc}
            alt=""
            style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
          />
        </div>
      )}

      {/* Clean Now-Playing Track Caption below Visualizer (auto-fades on idle) */}
      {currentSong && (
        <div
          style={{
            position: "absolute",
            bottom: 44,
            left: "50%",
            transform: "translateX(-50%)",
            textAlign: "center",
            maxWidth: "min(640px, 84vw)",
            textShadow: "0 2px 12px rgba(0,0,0,0.85)",
            opacity: hideControls ? 0 : 1,
            transition: "opacity 220ms ease",
          }}
        >
          <div
            style={{
              fontSize: "clamp(16px, 2.2vh, 22px)",
              fontWeight: 700,
              color: "rgba(255,255,255,0.88)",
              letterSpacing: "-0.01em",
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            {currentSong.title}
          </div>
          {artist && (
            <div
              style={{
                marginTop: 4,
                fontSize: "clamp(12px, 1.6vh, 15px)",
                color: "rgba(255,255,255,0.5)",
              }}
            >
              {artist.name}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
