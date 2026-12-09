import { FFmpeg } from "@ffmpeg/ffmpeg";
import { toBlobURL } from "@ffmpeg/util";
import type { DubSegment, VoiceClip } from "../types";
import { calculatePlaybackRate, validateDubTimeline } from "./timeline";

type ProgressHandler = (fraction: number) => void;

const ffmpeg = new FFmpeg();
const coreBaseUrl =
  import.meta.env.VITE_FFMPEG_CORE_CDN ||
  "https://cdn.jsdelivr.net/npm/@ffmpeg/core-mt@0.12.10/dist/esm";
let loadPromise: Promise<void> | null = null;

async function getFFmpeg(): Promise<FFmpeg> {
  if (ffmpeg.loaded) return ffmpeg;
  if (!loadPromise) {
    loadPromise = (async () => {
      try {
        await ffmpeg.load({
          coreURL: await toBlobURL(`${coreBaseUrl}/ffmpeg-core.js`, "text/javascript"),
          wasmURL: await toBlobURL(`${coreBaseUrl}/ffmpeg-core.wasm`, "application/wasm"),
          workerURL: await toBlobURL(`${coreBaseUrl}/ffmpeg-core.worker.js`, "text/javascript"),
        });
      } catch (error) {
        loadPromise = null;
        throw new Error(
          `Unable to load FFmpeg.wasm. Check the network and COOP/COEP headers. ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    })();
  }
  await loadPromise;
  return ffmpeg;
}

function safeExtension(fileName: string): string {
  const extension = fileName.split(".").pop()?.toLowerCase();
  return extension && /^[a-z0-9]{1,8}$/.test(extension) ? extension : "mp4";
}

function blobFromBytes(bytes: Uint8Array, type: string): Blob {
  const copy = Uint8Array.from(bytes);
  return new Blob([copy.buffer], { type });
}

function readProgress(ff: FFmpeg, handler?: ProgressHandler): () => void {
  if (!handler) return () => undefined;
  const listener = ({ progress }: { progress: number }) => {
    handler(Math.max(0, Math.min(1, progress)));
  };
  ff.on("progress", listener);
  return () => ff.off("progress", listener);
}

async function removeVirtualFile(ff: FFmpeg, path: string): Promise<void> {
  try {
    await ff.deleteFile(path);
  } catch (error) {
    console.debug(`FFmpeg temporary file cleanup skipped for ${path}.`, error);
  }
}

export async function extractAudio(
  video: File,
  onProgress?: ProgressHandler,
): Promise<Blob> {
  const ff = await getFFmpeg();
  const token = crypto.randomUUID();
  const inputPath = `source-${token}.${safeExtension(video.name)}`;
  const outputPath = `speech-${token}.mp3`;
  const removeProgressListener = readProgress(ff, onProgress);

  try {
    await ff.writeFile(inputPath, new Uint8Array(await video.arrayBuffer()));
    const exitCode = await ff.exec([
      "-i",
      inputPath,
      "-map",
      "0:a:0",
      "-vn",
      "-ac",
      "1",
      "-ar",
      "16000",
      "-b:a",
      "64k",
      "-f",
      "mp3",
      outputPath,
    ]);
    if (exitCode !== 0) {
      throw new Error(
        "Could not extract an audio track. Confirm the selected video has audible audio.",
      );
    }
    const result = await ff.readFile(outputPath);
    if (typeof result === "string" || result.length === 0) {
      throw new Error("FFmpeg produced an empty audio file.");
    }
    return blobFromBytes(result, "audio/mpeg");
  } finally {
    removeProgressListener();
    await Promise.all([inputPath, outputPath].map((path) => removeVirtualFile(ff, path)));
  }
}

export async function splitAudioIntoChunks(
  audio: Blob,
  durationSeconds: number,
  onProgress?: ProgressHandler,
): Promise<Array<{ blob: Blob; offset: number }>> {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    throw new Error("Could not read the video duration.");
  }
  const ff = await getFFmpeg();
  const token = crypto.randomUUID();
  const inputPath = `audio-${token}.mp3`;
  const chunkLength = 90;
  const overlap = 1.5;
  const step = chunkLength - overlap;
  const chunkCount = Math.max(1, Math.ceil(Math.max(0, durationSeconds - overlap) / step));
  const chunks: Array<{ blob: Blob; offset: number }> = [];
  await ff.writeFile(inputPath, new Uint8Array(await audio.arrayBuffer()));

  try {
    for (let index = 0, offset = 0; offset < durationSeconds; index += 1, offset += step) {
      const length = Math.min(chunkLength, durationSeconds - offset);
      const outputPath = `audio-${token}-${index}.mp3`;
      const exitCode = await ff.exec([
        "-ss",
        offset.toFixed(3),
        "-i",
        inputPath,
        "-t",
        length.toFixed(3),
        "-ac",
        "1",
        "-ar",
        "16000",
        "-b:a",
        "64k",
        "-f",
        "mp3",
        outputPath,
      ]);
      if (exitCode !== 0) {
        throw new Error(`Could not prepare audio transcription chunk ${index + 1}.`);
      }
      const bytes = await ff.readFile(outputPath);
      if (typeof bytes === "string" || bytes.length === 0) {
        throw new Error(`Audio transcription chunk ${index + 1} is empty.`);
      }
      chunks.push({ blob: blobFromBytes(bytes, "audio/mpeg"), offset });
      onProgress?.((index + 1) / chunkCount);
      await removeVirtualFile(ff, outputPath);
    }
    return chunks;
  } finally {
    await removeVirtualFile(ff, inputPath);
  }
}

export async function exportDubbedVideo(
  video: File,
  videoDuration: number,
  segments: DubSegment[],
  clips: Array<VoiceClip | null>,
  originalVolume: number,
  onProgress?: ProgressHandler,
): Promise<Blob> {
  validateDubTimeline(segments, clips, videoDuration);
  const ff = await getFFmpeg();
  const token = crypto.randomUUID();
  const inputPath = `video-${token}.${safeExtension(video.name)}`;
  const outputPath = `khmer-dub-${token}.mp4`;
  const clipPaths: string[] = [];
  const removeProgressListener = readProgress(ff, onProgress);

  try {
    await ff.writeFile(inputPath, new Uint8Array(await video.arrayBuffer()));
    const args = ["-i", inputPath];
    segments.forEach((_, index) => {
      const clipPath = `voice-${token}-${index}.mp3`;
      clipPaths.push(clipPath);
      args.push("-i", clipPath);
    });
    for (let index = 0; index < segments.length; index += 1) {
      const clip = clips[index];
      if (!clip) throw new Error(`Audio for line ${segments[index].id} is missing.`);
      await ff.writeFile(clipPaths[index], new Uint8Array(await clip.blob.arrayBuffer()));
    }

    const filterParts = [
      `[0:a:0]volume=${Math.max(0, Math.min(1, originalVolume)).toFixed(2)},aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[original]`,
    ];
    const mixInputs = ["[original]"];
    for (let index = 0; index < segments.length; index += 1) {
      const segment = segments[index];
      const clip = clips[index];
      if (!clip) throw new Error(`Audio for line ${segment.id} is missing.`);
      const slotDuration = segment.end - segment.start;
      const speed = calculatePlaybackRate(clip.duration, slotDuration);
      const delay = Math.round(segment.start * 1000);
      const label = `voice${index}`;
      filterParts.push(
        `[${index + 1}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,atempo=${speed.toFixed(5)},adelay=${delay}|${delay}[${label}]`,
      );
      mixInputs.push(`[${label}]`);
    }
    filterParts.push(
      `${mixInputs.join("")}amix=inputs=${mixInputs.length}:duration=longest:dropout_transition=0:normalize=0,alimiter=limit=0.95,apad[mixed]`,
    );
    args.push(
      "-filter_complex",
      filterParts.join(";"),
      "-map",
      "0:v:0",
      "-map",
      "[mixed]",
      "-c:v",
      "copy",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-movflags",
      "+faststart",
      "-shortest",
      outputPath,
    );

    const exitCode = await ff.exec(args);
    if (exitCode !== 0) {
      throw new Error(
        "MP4 export failed. This source video codec may not support stream-copy into MP4.",
      );
    }
    const output = await ff.readFile(outputPath);
    if (typeof output === "string" || output.length === 0) {
      throw new Error("FFmpeg produced an empty MP4 file.");
    }
    return blobFromBytes(output, "video/mp4");
  } finally {
    removeProgressListener();
    await Promise.all(
      [inputPath, outputPath, ...clipPaths].map((path) => removeVirtualFile(ff, path)),
    );
  }
}
