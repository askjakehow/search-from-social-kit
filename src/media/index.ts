import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync, openSync, readSync, closeSync, readdirSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { sha256 } from "../util/index.js";
import { env } from "../config/index.js";
import { CostLedger, minuteCost } from "../costs/index.js";

export interface MediaProbe { durationSec: number | null; hasAudio: boolean; width?: number; height?: number }

export function hasFfmpeg() { return spawnSync("ffprobe", ["-version"]).status === 0; }

export function probe(path: string): MediaProbe {
  if (!hasFfmpeg()) return { durationSec: null, hasAudio: true };
  const out = execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration:stream=codec_type,width,height", "-of", "json", path], { encoding: "utf8" });
  const j = JSON.parse(out);
  const v = (j.streams ?? []).find((s: any) => s.codec_type === "video");
  return { durationSec: j.format?.duration ? Number(j.format.duration) : null, hasAudio: (j.streams ?? []).some((s: any) => s.codec_type === "audio"), width: v?.width, height: v?.height };
}

/** Cheap, stable fingerprint: size + first/last MiB. Avoids hashing large videos fully. */
export function mediaFingerprint(path: string): string {
  const size = statSync(path).size;
  const fd = openSync(path, "r");
  const chunk = Math.min(1 << 20, size);
  const a = Buffer.alloc(chunk), b = Buffer.alloc(chunk);
  readSync(fd, a, 0, chunk, 0);
  readSync(fd, b, 0, chunk, Math.max(0, size - chunk));
  closeSync(fd);
  return sha256(Buffer.concat([Buffer.from(String(size)), a, b]));
}

/**
 * Selective frame sampling: a handful of evenly spaced, downscaled JPEGs per
 * video for on-screen-text OCR or an optional vision pass. Whole videos are
 * never sent to a multimodal model.
 */
export function sampleFrames(path: string, outDir: string, count = 4): string[] {
  if (!hasFfmpeg()) return [];
  const p = probe(path);
  if (!p.durationSec) return [];
  mkdirSync(outDir, { recursive: true });
  const frames: string[] = [];
  for (let i = 1; i <= count; i++) {
    const t = (p.durationSec * i) / (count + 1);
    const f = join(outDir, `${basename(path, extname(path))}-${i}.jpg`);
    if (!existsSync(f)) spawnSync("ffmpeg", ["-v", "error", "-y", "-ss", t.toFixed(2), "-i", path, "-frames:v", "1", "-vf", "scale=480:-2", "-q:v", "5", f]);
    if (existsSync(f)) frames.push(f);
  }
  return frames;
}

/** Reads a sidecar transcript next to a media file: name.txt | name.vtt | name.srt */
export function readSidecarTranscript(mediaPath: string): string | null {
  const base = mediaPath.slice(0, -extname(mediaPath).length);
  for (const ext of [".transcript.txt", ".vtt", ".srt", ".txt"]) {
    const p = base + ext;
    if (existsSync(p)) return ext.endsWith(".txt") ? readFileSync(p, "utf8").trim() : parseCaptions(readFileSync(p, "utf8"));
  }
  return null;
}

export function parseCaptions(s: string): string {
  return s.split(/\r?\n/).filter((l) => l.trim() && !/^WEBVTT|^\d+$|-->|^NOTE /.test(l.trim())).map((l) => l.replace(/<[^>]+>/g, "").trim())
    .filter((l, i, arr) => l !== arr[i - 1]).join(" ").replace(/\s+/g, " ").trim();
}

export interface TranscriptionResult { text: string; source: "sidecar" | "whisper_api" | "none"; minutes: number; costUsd: number }

/**
 * Transcription chain: sidecar file (free) -> OpenAI Whisper API (only when
 * OPENAI_API_KEY is set; budget-checked; audio-only, mono, low bitrate) -> none.
 * Results are cached by media fingerprint so a video is transcribed once.
 */
export async function transcribe(mediaPath: string, opts: { ledger: CostLedger; cacheDir: string; subjectId?: string }): Promise<TranscriptionResult> {
  const side = readSidecarTranscript(mediaPath);
  if (side) return { text: side, source: "sidecar", minutes: 0, costUsd: 0 };
  let p: MediaProbe;
  try { p = probe(mediaPath); } catch { return { text: "", source: "none", minutes: 0, costUsd: 0 }; } // unreadable or not a video
  if (!p.hasAudio) return { text: "", source: "none", minutes: 0, costUsd: 0 };
  const key = env("OPENAI_API_KEY");
  if (!key || !hasFfmpeg()) return { text: "", source: "none", minutes: 0, costUsd: 0 };
  mkdirSync(opts.cacheDir, { recursive: true });
  const fp = mediaFingerprint(mediaPath);
  const cached = join(opts.cacheDir, `${fp}.txt`);
  if (existsSync(cached)) return { text: readFileSync(cached, "utf8"), source: "whisper_api", minutes: 0, costUsd: 0 };
  const minutes = Math.max(0.1, (p.durationSec ?? 60) / 60);
  opts.ledger.assertCanSpend(minuteCost("whisper-1", minutes), opts.subjectId);
  const audio = join(opts.cacheDir, `${fp}.mp3`);
  spawnSync("ffmpeg", ["-v", "error", "-y", "-i", mediaPath, "-vn", "-ac", "1", "-ar", "16000", "-b:a", "24k", audio]);
  const form = new FormData();
  form.append("model", "whisper-1");
  form.append("file", new Blob([readFileSync(audio)], { type: "audio/mpeg" }), "audio.mp3");
  const res = await fetch(`${(env("OPENAI_BASE_URL") ?? "https://api.openai.com/v1").replace(/\/+$/, "")}/audio/transcriptions`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: form, signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`whisper ${res.status}: request failed`);
  const text = ((await res.json()) as { text: string }).text.trim();
  const costUsd = minuteCost("whisper-1", minutes);
  opts.ledger.record({ task: "transcribe", provider: "openai", model: "whisper-1", subjectId: opts.subjectId, units: minutes, costUsd, mode: "live" });
  writeFileSync(cached, text);
  return { text, source: "whisper_api", minutes, costUsd };
}

/**
 * Timed captions (SRT) for burning into a clip: OpenAI Whisper with segment timings, same price as a plain
 * transcript. Cached by media fingerprint. Null when there's no key, no audio or no speech.
 */
export async function timedCaptions(mediaPath: string, opts: { ledger: CostLedger; cacheDir: string; subjectId?: string; fetcher?: typeof fetch }): Promise<string | null> {
  const key = env("OPENAI_API_KEY");
  if (!key || !hasFfmpeg()) return null;
  let p: MediaProbe;
  try { p = probe(mediaPath); } catch { return null; }
  if (!p.hasAudio) return null;
  mkdirSync(opts.cacheDir, { recursive: true });
  const fp = mediaFingerprint(mediaPath);
  const cached = join(opts.cacheDir, `${fp}.srt`);
  if (existsSync(cached)) return readFileSync(cached, "utf8") || null;
  const minutes = Math.max(0.1, (p.durationSec ?? 60) / 60);
  opts.ledger.assertCanSpend(minuteCost("whisper-1", minutes), opts.subjectId);
  const audio = join(opts.cacheDir, `${fp}.mp3`);
  if (!existsSync(audio)) spawnSync("ffmpeg", ["-v", "error", "-y", "-i", mediaPath, "-vn", "-ac", "1", "-ar", "16000", "-b:a", "24k", audio]);
  const form = new FormData();
  form.append("model", "whisper-1");
  form.append("response_format", "srt");
  form.append("file", new Blob([readFileSync(audio)], { type: "audio/mpeg" }), "audio.mp3");
  const res = await (opts.fetcher ?? fetch)(`${(env("OPENAI_BASE_URL") ?? "https://api.openai.com/v1").replace(/\/+$/, "")}/audio/transcriptions`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: form, signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`whisper ${res.status}: request failed`);
  const srt = (await res.text()).trim();
  opts.ledger.record({ task: "captions", provider: "openai", model: "whisper-1", subjectId: opts.subjectId, units: minutes, costUsd: minuteCost("whisper-1", minutes), mode: "live" });
  writeFileSync(cached, srt);
  return srt.includes("-->") ? srt : null;
}

/**
 * Downloads a remote video (e.g. an Instagram media_url, which is a short-lived
 * signed CDN link, so this must run in the same scheduled pass that listed it).
 * Returns the local path; skips the download if the file is already cached.
 */
export async function downloadMedia(url: string, dir: string, name: string, maxBytes = 300 * 1024 * 1024): Promise<string> {
  mkdirSync(dir, { recursive: true });
  const ext = (extname(new URL(url).pathname) || ".mp4").toLowerCase();
  const path = join(dir, `${name}${MEDIA_EXT.has(ext) ? ext : ".mp4"}`);
  if (existsSync(path) && statSync(path).size > 0) return path;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`media download ${res.status}`);
  const len = Number(res.headers.get("content-length") ?? 0);
  if (len > maxBytes) throw new Error(`media is ${Math.round(len / 1e6)} MB, over the ${Math.round(maxBytes / 1e6)} MB limit`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > maxBytes) throw new Error("media over size limit");
  writeFileSync(path, buf);
  return path;
}

export const MEDIA_EXT = new Set([".mp4", ".mov", ".m4v", ".webm"]);
export const listFiles = (dir: string) => (existsSync(dir) ? readdirSync(dir).map((f) => join(dir, f)) : []);
