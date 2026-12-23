"use client";

let sharedAudioCtx: AudioContext | null = null;
let audioUnlocked = false;
let audioPrimeRegistered = false;

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!Ctx) return null;
  if (!sharedAudioCtx) {
    sharedAudioCtx = new Ctx();
  }
  return sharedAudioCtx;
}

/**
 * Unlocks Web Audio on first user gesture so future scheduled reminders can ring cleanly.
 */
export function primeReminderAudio(): void {
  if (audioUnlocked || audioPrimeRegistered || typeof window === "undefined") {
    return;
  }
  audioPrimeRegistered = true;
  const unlock = () => {
    const ctx = getAudioContext();
    if (!ctx) return;
    if (ctx.state === "suspended") {
      ctx.resume().catch(() => {});
    }
    audioUnlocked = true;
    audioPrimeRegistered = false;
    window.removeEventListener("pointerdown", unlock, true);
    window.removeEventListener("keydown", unlock, true);
  };
  window.addEventListener("pointerdown", unlock, { passive: true, capture: true });
  window.addEventListener("keydown", unlock, { passive: true, capture: true });
}

/**
 * Plays a crisp iOS-style harmonic chime purely via Web Audio API (zero external audio files).
 * - `"advance"`: gentle 2-note ascending chime
 * - `"due"`: bright 3-note iOS tri-tone bell repeated once
 */
export async function playReminderChime(
  kind: "due" | "advance" = "due"
): Promise<boolean> {
  const ctx = getAudioContext();
  if (!ctx) return false;

  try {
    if (ctx.state === "suspended") {
      await ctx.resume();
    }
    const now = ctx.currentTime + 0.02;

    const scheduleNote = (
      freq: number,
      startOffset: number,
      duration: number,
      peakGain: number
    ) => {
      const osc = ctx.createOscillator();
      const harmonic = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + startOffset);
      harmonic.type = "triangle";
      harmonic.frequency.setValueAtTime(freq * 2, now + startOffset);

      gain.gain.setValueAtTime(0.0001, now + startOffset);
      gain.gain.exponentialRampToValueAtTime(peakGain, now + startOffset + 0.015);
      gain.gain.exponentialRampToValueAtTime(
        0.0001,
        now + startOffset + duration
      );

      const harmonicGain = ctx.createGain();
      harmonicGain.gain.setValueAtTime(0.18, now + startOffset);

      osc.connect(gain);
      harmonic.connect(harmonicGain);
      harmonicGain.connect(gain);
      gain.connect(ctx.destination);

      osc.start(now + startOffset);
      harmonic.start(now + startOffset);
      osc.stop(now + startOffset + duration + 0.03);
      harmonic.stop(now + startOffset + duration + 0.03);
    };

    if (kind === "advance") {
      // Gentle two-note chime: G5 -> C6
      scheduleNote(783.99, 0.0, 0.38, 0.24);
      scheduleNote(1046.5, 0.16, 0.55, 0.26);
    } else {
      // Crisp iOS-style tri-tone bell repeated cleanly: G5 -> B5 -> D6, then G5 -> B5 -> G6
      scheduleNote(783.99, 0.0, 0.28, 0.28);
      scheduleNote(987.77, 0.14, 0.28, 0.28);
      scheduleNote(1174.66, 0.28, 0.48, 0.3);

      scheduleNote(783.99, 0.78, 0.28, 0.26);
      scheduleNote(987.77, 0.92, 0.28, 0.26);
      scheduleNote(1567.98, 1.06, 0.65, 0.3);
    }
    return true;
  } catch {
    return false;
  }
}
