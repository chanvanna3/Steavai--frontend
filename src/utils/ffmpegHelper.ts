import { FFmpeg } from "@ffmpeg/ffmpeg";
import { toBlobURL } from "@ffmpeg/util";
import type { DubSegment, NormalizedRegion, SubtitleOverlay, VoiceClip } from "../types";
import { buildAtempoFilterChain } from "./audioSpeed.js";
import { validateDubTimeline } from "./timeline";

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

export async function createSubtitleOverlays(
  segments: DubSegment[],
  videoWidth: number,
  videoHeight: number,
): Promise<SubtitleOverlay[]> {
  if (videoWidth <= 0 || videoHeight <= 0) {
    throw new Error("Wait for the video preview dimensions to load before exporting subtitles.");
  }
  await document.fonts.ready;

  const longestSide = Math.max(videoWidth, videoHeight);
  const scale = Math.min(1, 1280 / longestSide);
  const width = Math.max(2, Math.round(videoWidth * scale));
  const height = Math.max(2, Math.round(videoHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Could not create the subtitle rendering canvas.");

  const overlays: SubtitleOverlay[] = [];
  for (const segment of segments) {
    const text = segment.khmer_text.trim().replace(/\s+/g, " ");
    if (!text) continue;

    context.clearRect(0, 0, width, height);
    context.textAlign = "center";
    context.textBaseline = "middle";
    const maxTextWidth = width * 0.9;
    let fontSize = Math.max(18, Math.round(height * 0.055));
    context.font = `600 ${fontSize}px "Noto Sans Khmer", "Khmer OS", sans-serif`;
    while (fontSize > 18 && context.measureText(text).width > maxTextWidth) {
      fontSize -= 2;
      context.font = `600 ${fontSize}px "Noto Sans Khmer", "Khmer OS", sans-serif`;
    }

    const textWidth = Math.min(maxTextWidth, context.measureText(text).width);
    const boxHeight = fontSize * 1.65;
    const centerX = width / 2;
    const centerY = height * 0.88;
    context.fillStyle = "rgba(0, 0, 0, 0.7)";
    context.fillRect(
      centerX - textWidth / 2 - fontSize * 0.35,
      centerY - boxHeight / 2,
      textWidth + fontSize * 0.7,
      boxHeight,
    );
    context.fillStyle = "#ffffff";
    context.shadowColor = "rgba(0, 0, 0, 0.9)";
    context.shadowBlur = Math.max(2, fontSize * 0.08);
    context.fillText(text, centerX, centerY, maxTextWidth);
    context.shadowBlur = 0;

    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((result) => {
        if (result) resolve(result);
        else reject(new Error(`Could not render subtitle for line ${segment.id}.`));
      }, "image/png");
    });
    overlays.push({ blob, start: segment.start, end: segment.end });
  }
  return overlays;
}

export async function exportDubbedVideo(
  video: File,
  videoDuration: number,
  segments: DubSegment[],
  clips: Array<VoiceClip | null>,
  originalVolume: number,
  videoDimensions: { width: number; height: number },
  blurRegion: NormalizedRegion | null,
  subtitleOverlays: SubtitleOverlay[],
  onProgress?: ProgressHandler,
): Promise<Blob> {
  const exportSegments = validateDubTimeline(segments, clips, videoDuration);
  const ff = await getFFmpeg();
  const token = crypto.randomUUID();
  const inputPath = `video-${token}.${safeExtension(video.name)}`;
  const outputPath = `khmer-dub-${token}.mp4`;
  const clipPaths: string[] = [];
  const overlayPaths: string[] = [];
  const removeProgressListener = readProgress(ff, onProgress);

  try {
    await ff.writeFile(inputPath, new Uint8Array(await video.arrayBuffer()));
    const args = ["-i", inputPath];
    exportSegments.forEach((_, index) => {
      const clipPath = `voice-${token}-${index}.mp3`;
      clipPaths.push(clipPath);
      args.push("-i", clipPath);
    });
    for (let index = 0; index < exportSegments.length; index += 1) {
      const clip = clips[index];
      if (!clip) throw new Error(`Audio for line ${exportSegments[index].id} is missing.`);
      await ff.writeFile(clipPaths[index], new Uint8Array(await clip.blob.arrayBuffer()));
    }

    for (let index = 0; index < subtitleOverlays.length; index += 1) {
      const path = `subtitle-${token}-${index}.png`;
      overlayPaths.push(path);
      await ff.writeFile(path, new Uint8Array(await subtitleOverlays[index].blob.arrayBuffer()));
      args.push("-loop", "1", "-framerate", "1", "-t", videoDuration.toFixed(3), "-i", path);
    }

    const normalizedOriginalVolume = Math.max(0, Math.min(1, originalVolume));
    const filterParts: string[] = [];
    const mixInputs: string[] = [];
    if (normalizedOriginalVolume > 0) {
      filterParts.push(
        `[0:a:0]volume=${normalizedOriginalVolume.toFixed(2)},aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[original]`,
      );
      mixInputs.push("[original]");
    }
    for (let index = 0; index < exportSegments.length; index += 1) {
      const segment = exportSegments[index];
      const clip = clips[index];
      if (!clip) throw new Error(`Audio for line ${segment.id} is missing.`);
      const slotDuration = segment.end - segment.start;
      const atempo = buildAtempoFilterChain(clip.duration, slotDuration);
      const delay = Math.round(segment.start * 1000);
      const label = `voice${index}`;
      filterParts.push(
        `[${index + 1}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,${atempo},atrim=duration=${slotDuration.toFixed(5)},adelay=${delay}|${delay}[${label}]`,
      );
      mixInputs.push(`[${label}]`);
    }
    filterParts.push(
      `${mixInputs.join("")}amix=inputs=${mixInputs.length}:duration=longest:dropout_transition=0:normalize=0,alimiter=limit=0.95,apad=whole_dur=${videoDuration.toFixed(3)}[mixed]`,
    );

    let videoLabel = "0:v:0";
    const effectsEnabled = blurRegion !== null || subtitleOverlays.length > 0;
    if (blurRegion) {
      const { width, height } = videoDimensions;
      const even = (value: number) => Math.max(2, Math.floor(value / 2) * 2);
      const x = Math.min(even(blurRegion.x * width), even(width - 2));
      const y = Math.min(even(blurRegion.y * height), even(height - 2));
      const cropWidth = Math.max(2, Math.min(even(blurRegion.width * width), even(width - x)));
      const cropHeight = Math.max(2, Math.min(even(blurRegion.height * height), even(height - y)));
      const blurRadius = Math.max(1, Math.min(18, Math.floor(Math.min(cropWidth, cropHeight) / 4) - 1));
      const chromaBlurRadius = Math.max(1, Math.floor(blurRadius / 2));
      filterParts.push(
        `[0:v:0]split[blurbase][blursource]`,
        `[blursource]crop=${cropWidth}:${cropHeight}:${x}:${y},boxblur=${blurRadius}:2:${chromaBlurRadius}:2[blurredregion]`,
        `[blurbase][blurredregion]overlay=${x}:${y}[vblurred]`,
      );
      videoLabel = "vblurred";
    }

    for (let index = 0; index < subtitleOverlays.length; index += 1) {
      const overlay = subtitleOverlays[index];
      const imageInput = segments.length + 1 + index;
      const imageLabel = `captionimage${index}`;
      const nextVideoLabel = `vcaption${index}`;
      filterParts.push(
        `[${imageInput}:v]scale=${videoDimensions.width}:${videoDimensions.height}:flags=lanczos,format=rgba[${imageLabel}]`,
        `[${videoLabel}][${imageLabel}]overlay=0:0:format=auto:enable='between(t,${overlay.start.toFixed(3)},${overlay.end.toFixed(3)})'[${nextVideoLabel}]`,
      );
      videoLabel = nextVideoLabel;
    }

    args.push(
      "-filter_complex_threads",
      "1",
      "-filter_complex",
      filterParts.join(";"),
      "-map",
      effectsEnabled ? `[${videoLabel}]` : "0:v:0",
      "-map",
      "[mixed]",
      "-c:v",
      effectsEnabled ? "libx264" : "copy",
      ...(effectsEnabled ? ["-preset", "ultrafast", "-crf", "23", "-pix_fmt", "yuv420p"] : []),
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-movflags",
      "+faststart",
      "-t",
      videoDuration.toFixed(3),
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
      [inputPath, outputPath, ...clipPaths, ...overlayPaths].map((path) => removeVirtualFile(ff, path)),
    );
  }
}
