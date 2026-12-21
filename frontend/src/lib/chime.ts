import { z } from 'zod';
import { readStored } from './remember';

/** Per browser: how loud the notification sounds are, 0 to 100. Full by default. */
export const VOLUME_KEY = 'notify.volume';
export const volumeSchema = z.number().min(0).max(100);
export const DEFAULT_VOLUME = 100;

/** t3code's two sounds: one for a turn that completed, one for a Session that needs the operator. */
export type ChimeKind = 'completion' | 'input';

/** Each sound's notes, in hertz: a rising pair when a turn completed, a repeated high note when a Session needs you. */
export const CHIME_NOTES: Record<ChimeKind, number[]> = { completion: [784, 1046.5], input: [987.8, 987.8] };
const NOTE_GAP_S = 0.13;
const NOTE_LENGTH_S = 0.5;

/** The loudest point of each note: half of full scale at volume 100, in proportion below. */
const peakGain = (volume: number): number => 0.5 * (Math.min(Math.max(volume, 0), 100) / 100);

let context: AudioContext | null = null;
/** When each sound's current playback ends, on the audio context's clock. */
const playingUntil = new Map<ChimeKind, number>();

/**
 * Browsers start audio only after the operator touched the page, so a click or key press opens it; the desktop app
 * needs no touch. The sounds are made here, so there is no audio file to load.
 */
export function unlockChime(): void {
  if (typeof AudioContext === 'undefined') return;
  try {
    context ??= new AudioContext();
    if (context.state === 'suspended') void context.resume().catch(() => undefined);
  } catch {
    // No Web Audio: the page stays silent.
  }
}

/**
 * Plays `kind` if audio is open. A burst of the same sound plays once: a second one while the first still sounds is
 * dropped, and the other sound keeps its own slot. `always` is the Play button's: it opens audio itself.
 */
export function playChime(kind: ChimeKind, always = false): void {
  const audio = context;
  if (audio === null) return;
  const peak = peakGain(readStored(VOLUME_KEY, volumeSchema, DEFAULT_VOLUME));
  if (peak === 0) return;
  const play = () => {
    const start = audio.currentTime;
    if (!always && start < (playingUntil.get(kind) ?? 0)) return;
    const notes = CHIME_NOTES[kind];
    for (const [index, frequency] of notes.entries()) note(audio, frequency, start + index * NOTE_GAP_S, peak);
    playingUntil.set(kind, start + (notes.length - 1) * NOTE_GAP_S + NOTE_LENGTH_S);
  };
  if (audio.state === 'running') play();
  // Play is a click, so audio may start; an event before any click stays silent, not queued for later.
  else if (always) void audio.resume().then(play);
}

function note(audio: AudioContext, frequency: number, at: number, peak: number): void {
  const oscillator = audio.createOscillator();
  const gain = audio.createGain();
  oscillator.type = 'sine';
  oscillator.frequency.value = frequency;
  gain.gain.setValueAtTime(0, at);
  gain.gain.linearRampToValueAtTime(peak, at + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.45);
  oscillator.connect(gain).connect(audio.destination);
  oscillator.start(at);
  oscillator.stop(at + NOTE_LENGTH_S);
}
