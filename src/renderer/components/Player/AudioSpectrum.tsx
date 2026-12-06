import { useEffect, useRef } from "react";
import { Howl, Howler } from "howler";
import { usePlayerStore } from "../../store/playerStore";

const BAR_COUNT = 56;
const mediaAnalysers = new WeakMap<HTMLMediaElement, AnalyserNode>();

function getAnalyser(howl: Howl | null): AnalyserNode | null {
  const context = Howler.ctx;
  if (!context || !howl) return null;

  const sound = (howl as unknown as { _sounds?: Array<{ _node?: unknown }> })._sounds?.[0];
  const mediaNode = sound?._node;
  if (mediaNode instanceof HTMLMediaElement) {
    // Never attach to legacy nodes created before the CORS-safe player setup:
    // doing so could silence their direct audio output.
    if (mediaNode.crossOrigin !== "anonymous") return null;
    const existing = mediaAnalysers.get(mediaNode);
    if (existing) return existing;

    // HTML5 Howls bypass Howler.masterGain. Routing this element through an
    // analyser keeps playback local to Muze while exposing its frequencies.
    try {
      const source = context.createMediaElementSource(mediaNode);
      const analyser = context.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.78;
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
  const analyser = context.createAnalyser();
  analyser.fftSize = 512;
  analyser.smoothingTimeConstant = 0.78;
  masterGain.connect(analyser);
  return analyser;
}

/** Draws only Muze's Howler audio graph; it never reads system audio. */
export function AudioSpectrum() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const howl = usePlayerStore((state) => state._howl);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const drawingContext = canvas.getContext("2d");
    if (!drawingContext) return;
    const accent = getComputedStyle(document.documentElement)
      .getPropertyValue("--accent")
      .trim() || "#c8a96e";

    let frameId = 0;
    let analyser: AnalyserNode | null = null;
    let frequencies: Uint8Array<ArrayBuffer> | null = null;
    const draw = () => {
      const bounds = canvas.getBoundingClientRect();
      const pixelRatio = window.devicePixelRatio || 1;
      const width = Math.max(1, Math.round(bounds.width * pixelRatio));
      const height = Math.max(1, Math.round(bounds.height * pixelRatio));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }

      if (!analyser) {
        analyser = getAnalyser(howl);
        frequencies = analyser ? new Uint8Array(analyser.frequencyBinCount) : null;
      }
      if (analyser && frequencies) analyser.getByteFrequencyData(frequencies);
      drawingContext.clearRect(0, 0, width, height);
      const gap = 4 * pixelRatio;
      const barWidth = (width - gap * (BAR_COUNT - 1)) / BAR_COUNT;
      const gradient = drawingContext.createLinearGradient(0, height, 0, 0);
      gradient.addColorStop(0, "rgba(255,255,255,0.2)");
      gradient.addColorStop(0.45, accent);
      gradient.addColorStop(1, "rgba(255,255,255,0.92)");
      drawingContext.fillStyle = gradient;

      for (let index = 0; index < BAR_COUNT; index += 1) {
        const sampleIndex = Math.min(
          (frequencies?.length ?? 1) - 1,
          Math.floor(Math.pow(index / BAR_COUNT, 1.7) * (frequencies?.length ?? 1)),
        );
        const level = frequencies ? frequencies[sampleIndex] / 255 : 0;
        const barHeight = Math.max(6 * pixelRatio, level * height * 0.92);
        const x = index * (barWidth + gap);
        drawingContext.fillRect(x, height - barHeight, barWidth, barHeight);
      }

      frameId = requestAnimationFrame(draw);
    };

    draw();
    return () => {
      cancelAnimationFrame(frameId);
    };
  }, [howl]);

  return (
    <div
      aria-label="Audio spectrum"
      style={{
        position: "absolute",
        inset: 0,
        zIndex: 3,
        display: "flex",
        alignItems: "center",
        padding: "72px 8vw 48px",
        pointerEvents: "none",
      }}
    >
      <canvas ref={canvasRef} style={{ width: "100%", height: "min(44vh, 380px)" }} />
    </div>
  );
}
