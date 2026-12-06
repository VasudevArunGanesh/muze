import { useLayoutEffect, useMemo, useRef } from "react";
import { useLyricsStore } from "../../store/lyricsStore";
import { usePlayerStore } from "../../store/playerStore";

interface SyncedLine {
  time: number;
  text: string;
}

export function FullscreenLyricsOverlay({ hideUnavailable }: { hideUnavailable: boolean }) {
  const { currentTime, seek } = usePlayerStore();
  const { result, isLoading } = useLyricsStore();
  const activeLineRef = useRef<HTMLButtonElement | null>(null);
  const linesContainerRef = useRef<HTMLDivElement | null>(null);
  const lyrics = result?.success ? result.data : null;
  const lines = useMemo(() => parseSyncedLyrics(lyrics?.syncedLyrics), [lyrics?.syncedLyrics]);
  const activeIndex = useMemo(() => findActiveLine(lines, currentTime), [currentTime, lines]);
  const hasLyrics = lines.length > 0 || Boolean(lyrics?.plainLyrics?.trim());

  useLayoutEffect(() => {
    const container = linesContainerRef.current;
    const activeLine = activeLineRef.current;
    if (!container || !activeLine) return;

    // Do not use scrollIntoView() here: it may scroll the fullscreen player's
    // ancestor containers, taking the overlay switcher and exit control with it.
    // Rects account for padding and wrapped lines, keeping the lyric at the
    // real centre of the viewport rather than an offset container centre.
    const containerRect = container.getBoundingClientRect();
    const lineRect = activeLine.getBoundingClientRect();
    const targetTop = container.scrollTop +
      lineRect.top - containerRect.top - (container.clientHeight - lineRect.height) / 2;
    container.scrollTo({ top: Math.max(0, targetTop), behavior: "smooth" });
  }, [activeIndex]);

  const unavailableMessage = isLoading
    ? "Loading lyrics…"
    : !result?.success
      ? result?.status === 404 ? "Lyrics are not available for this track." : "Lyrics could not be loaded."
      : "No lyrics are available for this track.";

  return (
    <section
      style={{
        position: "absolute",
        inset: 0,
        zIndex: 3,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "0 32px",
        fontFamily: "var(--lyrics-font-family)",
        opacity: hasLyrics || !hideUnavailable ? 1 : 0,
        pointerEvents: hasLyrics || !hideUnavailable ? "auto" : "none",
        transition: "opacity 220ms ease",
      }}
    >
      {lines.length > 0 ? (
        <div ref={linesContainerRef} className="lyrics-scroll-area" style={{ width: "min(880px, 100%)", height: "100%", overflowY: "auto", padding: "50vh 24px" }}>
          {lines.map((line, index) => {
            const active = index === activeIndex;
            return (
              <button
                key={`${line.time}-${index}`}
                ref={active ? activeLineRef : undefined}
                onClick={() => seek(line.time)}
                title="Jump to this lyric"
                style={{
                  display: "block",
                  width: "100%",
                  minHeight: "clamp(64px, 7vw, 88px)",
                  padding: "8px 0",
                  textAlign: "center",
                  fontSize: "clamp(28px, 4vw, 46px)",
                  fontWeight: active ? 800 : 500,
                  lineHeight: 1.24,
                  color: active ? "var(--accent)" : "var(--text-tertiary)",
                  opacity: active ? 1 : 0,
                  transform: active ? "scale(1)" : "scale(0.96)",
                  pointerEvents: active ? "auto" : "none",
                  textShadow: "0 2px 12px rgba(0,0,0,0.8)",
                  transition: "color 180ms ease, opacity 280ms ease-in-out, transform 280ms ease-out",
                  willChange: "opacity, transform",
                }}
              >
                {line.text || "\u00a0"}
              </button>
            );
          })}
        </div>
      ) : hasLyrics ? (
        <div className="lyrics-scroll-area" style={{ width: "min(780px, 100%)", maxHeight: "100%", overflowY: "auto", whiteSpace: "pre-wrap", textAlign: "center", fontSize: "clamp(20px, 2.6vw, 30px)", lineHeight: 1.6, color: "var(--text-secondary)", textShadow: "0 2px 12px rgba(0,0,0,0.8)", userSelect: "text" }}>
          {lyrics?.plainLyrics}
        </div>
      ) : (
        <p style={{ color: "var(--text-secondary)", fontSize: 16, textShadow: "0 2px 10px rgba(0,0,0,0.8)" }}>{unavailableMessage}</p>
      )}
    </section>
  );
}

function findActiveLine(lines: SyncedLine[], currentTime: number) {
  let active = 0;
  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index].time > currentTime + 0.08) break;
    active = index;
  }
  return lines.length ? active : -1;
}

function parseSyncedLyrics(value?: string | null): SyncedLine[] {
  if (!value) return [];
  return value
    .split(/\r?\n/)
    .flatMap((line) => {
      const matches = [...line.matchAll(/\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g)];
      const text = line.replace(/\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g, "").trim();
      return matches.map((match) => ({
        time: Number(match[1]) * 60 + Number(match[2]) + (match[3] ? Number(match[3].padEnd(3, "0")) / 1000 : 0),
        text,
      }));
    })
    .sort((a, b) => a.time - b.time);
}
