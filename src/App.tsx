import {
  Activity,
  AudioLines,
  Check,
  CircleAlert,
  CircleDot,
  Clock3,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileAudio,
  FileVideo2,
  KeyRound,
  LoaderCircle,
  LockKeyhole,
  Mic2,
  Plus,
  Radio,
  RefreshCw,
  ShieldCheck,
  Send,
  Sparkles,
  Trash2,
  Upload,
  Volume2,
  Waves,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ChangeEvent, DragEvent, PointerEvent as ReactPointerEvent } from "react";
import type { DubSegment, LogEntry, NormalizedRegion, ServiceState, VoiceClip, VoiceName } from "./types";
import { shortenKhmerLine, transcribeAndTranslate } from "./utils/geminiService";
import { createSubtitleOverlays, extractAudio, exportDubbedVideo, splitAudioIntoChunks } from "./utils/ffmpegHelper";
import {
  loadApiKeys,
  loadAutoSubtitles,
  loadBlurSubtitles,
  loadTtsUrls,
  loadVoice,
  saveApiKeys,
  saveAutoSubtitles,
  saveBlurSubtitles,
  saveTtsUrls,
  saveVoice,
  builtInTtsUrl,
} from "./utils/settings";
import {
  clampOverlappingTimestamps,
  fitVoiceClipsIntoGaps,
  maxPlaybackRate,
} from "./utils/timeline";
import { calculateAtempoSpeedFactor } from "./utils/audioSpeed.js";
import { synthesizeKhmerLine, wakeTtsServices } from "./utils/ttsService";

type PipelineStage = "idle" | "extract" | "transcribe" | "voice" | "export" | "done" | "error";

const voiceNames: Record<VoiceName, string> = {
  "km-KH-PisethNeural": "Piseth · ប្រុស",
  "km-KH-SreymomNeural": "Sreymom · ស្រី",
};

const stepTitles = ["ទាញសំឡេង & ស្គាល់អត្ថបទ", "បកប្រែ & បង្កើតសំឡេង", "លាយសំឡេង & Export"];
const maxShortenAttempts = 4;

function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/AIza[0-9A-Za-z_-]{20,}/g, "[API key hidden]");
}

function hideServerUrls(message: string): string {
  return message.replace(/https?:\/\/[^\s"'<>]+/gi, "Steav server");
}

function formatClock(seconds: number): string {
  const minutes = Math.floor(Math.max(0, seconds) / 60);
  const rest = Math.floor(Math.max(0, seconds) % 60);
  return `${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
}

function srtTime(seconds: number): string {
  const milliseconds = Math.max(0, Math.round(seconds * 1000));
  const hours = Math.floor(milliseconds / 3_600_000);
  const minutes = Math.floor(milliseconds / 60_000) % 60;
  const wholeSeconds = Math.floor(milliseconds / 1000) % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(wholeSeconds).padStart(2, "0")},${String(milliseconds % 1000).padStart(3, "0")}`;
}

function App() {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const blurStartRef = useRef<{ x: number; y: number } | null>(null);
  const segmentTabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const selectionToken = useRef(0);
  const wakePromise = useRef<Promise<ServiceState[]> | null>(null);
  const extractionBusy = useRef(false);
  const [file, setFile] = useState<File | null>(null);
  const [videoUrl, setVideoUrl] = useState("");
  const [duration, setDuration] = useState(0);
  const [audio, setAudio] = useState<Blob | null>(null);
  const [keys, setKeys] = useState(loadApiKeys);
  const keysRef = useRef(keys);
  const [keyStorageError, setKeyStorageError] = useState(false);
  const [ttsUrls, setTtsUrls] = useState(loadTtsUrls);
  const [urlDraft, setUrlDraft] = useState("");
  const [addingServer, setAddingServer] = useState(false);
  const [showServerDetails, setShowServerDetails] = useState(false);
  const [voice, setVoice] = useState<VoiceName>(loadVoice);
  const [autoSubtitles, setAutoSubtitles] = useState(loadAutoSubtitles);
  const [blurOriginalSubtitles, setBlurOriginalSubtitles] = useState(loadBlurSubtitles);
  const [blurRegion, setBlurRegion] = useState<NormalizedRegion | null>(null);
  const [blurDraft, setBlurDraft] = useState<NormalizedRegion | null>(null);
  const [selectingBlurRegion, setSelectingBlurRegion] = useState(false);
  const [previewTime, setPreviewTime] = useState(0);
  const [originalVolume, setOriginalVolume] = useState(0);
  const [segments, setSegments] = useState<DubSegment[]>([]);
  const [selectedSegmentIndex, setSelectedSegmentIndex] = useState(0);
  const [clips, setClips] = useState<Array<VoiceClip | null>>([]);
  const [services, setServices] = useState<ServiceState[]>([]);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [outputUrl, setOutputUrl] = useState("");
  const [stage, setStage] = useState<PipelineStage>("idle");
  const [progress, setProgress] = useState(0);
  const [preparing, setPreparing] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [regenerating, setRegenerating] = useState<number | null>(null);

  const addLog = useCallback((message: string, level: LogEntry["level"] = "info") => {
    setLogs((current) => [
      ...current.slice(-79),
      {
        id: Date.now() + Math.random(),
        time: new Date().toLocaleTimeString(),
        level,
        message: hideServerUrls(message),
      },
    ]);
  }, []);

  useEffect(() => saveTtsUrls(ttsUrls), [ttsUrls]);
  useEffect(() => saveVoice(voice), [voice]);
  useEffect(() => saveAutoSubtitles(autoSubtitles), [autoSubtitles]);
  useEffect(() => saveBlurSubtitles(blurOriginalSubtitles), [blurOriginalSubtitles]);
  useEffect(() => () => {
    if (videoUrl) URL.revokeObjectURL(videoUrl);
  }, [videoUrl]);
  useEffect(() => () => {
    if (outputUrl) URL.revokeObjectURL(outputUrl);
  }, [outputUrl]);

  const pingServices = useCallback(async (urls: string[]) => {
    const waiting = urls
      .filter(Boolean)
      .map((url) => ({ url, status: "checking" as const, message: "Waking service…" }));
    setServices(waiting);
    if (!urls.some((url) => url.trim())) {
      addLog("បន្ថែម Steav TTS server ក្នុង Settings ដើម្បីប្រើ Khmer voice។", "warning");
      return [];
    }
    const promise = wakeTtsServices(urls);
    wakePromise.current = promise;
    const results = await promise;
    setServices(results);
    results.forEach((service) => {
      addLog(
        `${service.url === builtInTtsUrl ? "Free1" : "Custom server"} · ${service.status === "ready" ? "TTS ready" : "TTS unavailable"} · ${service.message}`,
        service.status === "ready" ? "success" : "warning",
      );
    });
    return results;
  }, [addLog]);

  const prepareVideo = useCallback(async (selected: File) => {
    if (extractionBusy.current) {
      addLog("កំពុងរៀបចំវីដេអូមួយរួចហើយ។ សូមរង់ចាំមុនជ្រើសរើសឯកសារថ្មី។", "warning");
      return;
    }
    const supported = /\.(mp4|mov|webm|m4v)$/i.test(selected.name) ||
      ["video/mp4", "video/quicktime", "video/webm"].includes(selected.type);
    if (!supported) {
      addLog("ជ្រើសរើសឯកសារ MP4, MOV ឬ WebM ប៉ុណ្ណោះ។", "error");
      return;
    }
    if (selected.size > 300 * 1024 * 1024) {
      addLog("វីដេអូធំពេក។ សូមប្រើឯកសារតូចជាង 300 MB ដើម្បីកុំឲ្យ browser អស់ memory។", "error");
      return;
    }

    const token = ++selectionToken.current;
    extractionBusy.current = true;
    const nextUrl = URL.createObjectURL(selected);
    setFile(selected);
    setVideoUrl(nextUrl);
    setDuration(0);
    setPreviewTime(0);
    setBlurRegion(null);
    setBlurDraft(null);
    setSelectingBlurRegion(blurOriginalSubtitles);
    setAudio(null);
    setSegments([]);
    setSelectedSegmentIndex(0);
    setClips([]);
    setOutputUrl("");
    setStage("extract");
    setProgress(0);
    setPreparing(true);
    addLog(`បានជ្រើសរើស ${selected.name} · ${(selected.size / (1024 * 1024)).toFixed(1)} MB`, "info");
    void pingServices(ttsUrls);

    try {
      const extracted = await extractAudio(selected, (fraction) => {
        if (selectionToken.current === token) setProgress(Math.round(fraction * 18));
      });
      if (selectionToken.current !== token) return;
      setAudio(extracted);
      setStage("idle");
      setProgress(18);
      addLog("ដកសំឡេង mono MP3 16 kHz បានរួចរាល់។ វីដេអូនៅក្នុង browser ប៉ុណ្ណោះ។", "success");
    } catch (error) {
      if (selectionToken.current !== token) return;
      setStage("error");
      addLog(errorText(error), "error");
    } finally {
      if (selectionToken.current === token) setPreparing(false);
      extractionBusy.current = false;
    }
  }, [addLog, blurOriginalSubtitles, pingServices, ttsUrls]);

  const onFileInput = (event: ChangeEvent<HTMLInputElement>) => {
    const selected = event.currentTarget.files?.[0];
    if (selected) void prepareVideo(selected);
    event.currentTarget.value = "";
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    const dropped = event.dataTransfer.files[0];
    if (dropped) void prepareVideo(dropped);
  };

  const updateApiKeys = (update: (current: string[]) => string[]) => {
    const nextKeys = update(keysRef.current);
    keysRef.current = nextKeys;
    setKeys(nextKeys);
    setKeyStorageError(!saveApiKeys(nextKeys));
  };

  const setKeyAt = (index: number, value: string) => {
    updateApiKeys((current) =>
      current.map((key, keyIndex) => keyIndex === index ? value : key),
    );
  };

  const addTtsServer = () => {
    const value = urlDraft.trim().replace(/\/+$/, "");
    if (!value) {
      addLog("បញ្ចូល Render server URL ជាមុនសិន។", "warning");
      return;
    }
    let parsed: URL;
    try {
      parsed = new URL(value);
    } catch {
      addLog("Render server URL មិនត្រឹមត្រូវទេ។", "error");
      return;
    }
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
    if (parsed.protocol !== "https:" && !(local && parsed.protocol === "http:")) {
      addLog("TTS server ត្រូវប្រើ HTTPS (HTTP អនុញ្ញាតតែ localhost)។", "error");
      return;
    }
    const normalized = parsed.href.replace(/\/+$/, "");
    if (ttsUrls.some((url) => url.replace(/\/+$/, "") === normalized)) {
      addLog("Server URL នេះមានក្នុងបញ្ជីរួចហើយ។", "warning");
      return;
    }
    setTtsUrls((current) => [...current, normalized]);
    setUrlDraft("");
    setAddingServer(false);
    addLog("បានបន្ថែម Render voice server។ ចុច Check servers ដើម្បីពិនិត្យ។", "success");
  };

  const updateSegment = (
    index: number,
    field: "khmer_text" | "start" | "end",
    value: string,
  ) => {
    setSegments((current) => current.map((segment, segmentIndex) => {
      if (segmentIndex !== index) return segment;
      return {
        ...segment,
        [field]: field === "khmer_text" ? value : Number(value),
      };
    }));
    setClips((current) => current.map((clip, clipIndex) => clipIndex === index ? null : clip));
    setOutputUrl("");
  };

  const seekPreviewTo = (segment: DubSegment) => {
    const preview = videoRef.current;
    if (!preview) return;
    preview.pause();
    preview.currentTime = Math.max(0, Math.min(segment.start, duration));
  };

  const selectSegment = (index: number) => {
    setSelectedSegmentIndex(index);
    const segment = segments[index];
    if (segment) seekPreviewTo(segment);
  };

  const updateBlurRegionFromPointer = (
    event: ReactPointerEvent<HTMLDivElement>,
  ): NormalizedRegion | null => {
    const start = blurStartRef.current;
    if (!start) return null;
    const bounds = event.currentTarget.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return null;
    const x = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width));
    const y = Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height));
    const region = {
      x: Math.min(start.x, x),
      y: Math.min(start.y, y),
      width: Math.abs(x - start.x),
      height: Math.abs(y - start.y),
    };
    setBlurDraft(region);
    return region;
  };

  const handleBlurPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!selectingBlurRegion) return;
    event.preventDefault();
    const bounds = event.currentTarget.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const point = {
      x: Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)),
      y: Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height)),
    };
    blurStartRef.current = point;
    setBlurDraft({ ...point, width: 0, height: 0 });
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handleBlurPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (selectingBlurRegion) updateBlurRegionFromPointer(event);
  };

  const handleBlurPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!selectingBlurRegion || !blurStartRef.current) return;
    const region = updateBlurRegionFromPointer(event);
    blurStartRef.current = null;
    setBlurDraft(null);
    const preview = videoRef.current;
    if (
      !region ||
      region.width * (preview?.videoWidth ?? 0) < 8 ||
      region.height * (preview?.videoHeight ?? 0) < 8
    ) {
      addLog("អូសជ្រើសតំបន់ subtitle ឲ្យធំជាងនេះសិន (យ៉ាងតិច 8 pixels)។", "warning");
      return;
    }
    setBlurRegion(region);
    setSelectingBlurRegion(false);
    setOutputUrl("");
    addLog("បានកំណត់តំបន់ blur។ វានឹងអនុវត្តក្នុង preview និង MP4 export។", "success");
  };

  const toggleAutoSubtitles = (enabled: boolean) => {
    setAutoSubtitles(enabled);
    setOutputUrl("");
  };

  const toggleBlurOriginalSubtitles = (enabled: boolean) => {
    setBlurOriginalSubtitles(enabled);
    setOutputUrl("");
    if (enabled && file && !blurRegion) {
      videoRef.current?.pause();
      setSelectingBlurRegion(true);
      addLog("អូសលើ preview ដើម្បីជ្រើសតំបន់ subtitle ដើមដែលត្រូវ blur។", "info");
    } else {
      setSelectingBlurRegion(false);
    }
  };

  const regenerateLine = async (index: number) => {
    const segment = segments[index];
    if (!segment) return;
    setRegenerating(index);
    try {
      const clip = await synthesizeKhmerLine(segment, ttsUrls, voice, (_url, message) => {
        if (message !== "Voice generated") addLog(`Steav server: ${message}`, "warning");
      });
      seekPreviewTo(segment);
      setClips((current) => current.map((item, clipIndex) => clipIndex === index ? clip : item));
      setOutputUrl("");
      addLog(`បានបង្កើតសំឡេងបន្ទាត់ ${segment.id} ឡើងវិញ។`, "success");
    } catch (error) {
      addLog(`បង្កើតសំឡេងបន្ទាត់ ${segment.id} មិនបាន៖ ${errorText(error)}`, "error");
    } finally {
      setRegenerating(null);
    }
  };

  const playLine = async (clip: VoiceClip | null) => {
    if (!clip) return;
    const url = URL.createObjectURL(clip.blob);
    const player = new Audio(url);
    player.onended = () => URL.revokeObjectURL(url);
    player.onerror = () => {
      URL.revokeObjectURL(url);
      addLog("កម្មវិធីរុករកមិនអាចចាក់សំឡេងបន្ទាត់នេះបានទេ។", "error");
    };
    try {
      await player.play();
    } catch (error) {
      URL.revokeObjectURL(url);
      addLog(`ចាក់សំឡេងមិនបាន៖ ${errorText(error)}`, "error");
    }
  };

  const synthesizeAll = async (
    translated: DubSegment[],
  ): Promise<Array<VoiceClip | null>> => {
    const result: Array<VoiceClip | null> = new Array(translated.length).fill(null);
    let cursor = 0;
    let done = 0;
    let firstError: Error | null = null;
    const worker = async () => {
      while (true) {
        const index = cursor++;
        if (index >= translated.length || firstError) return;
        try {
          result[index] = await synthesizeKhmerLine(translated[index], ttsUrls, voice, (_url, message) => {
            if (message !== "Voice generated") {
              addLog(`Fallback ${translated[index].id} → Steav server: ${message}`, "warning");
            }
          });
          done += 1;
          setProgress(54 + Math.round((done / translated.length) * 28));
          addLog(`បានបង្កើតសំឡេង ${done}/${translated.length} បន្ទាត់។`, "success");
          setClips([...result]);
        } catch (error) {
          firstError = error instanceof Error ? error : new Error(String(error));
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(2, translated.length) }, worker));
    if (firstError) throw firstError;
    return result;
  };

  const exportVideo = async (
    selectedFile: File,
    translated: DubSegment[],
    generatedClips: Array<VoiceClip | null>,
  ) => {
    const logOverlapAdjustments = (
      adjustments: ReturnType<typeof clampOverlappingTimestamps>["adjustments"],
    ) => {
      for (const adjustment of adjustments) {
        addLog(
          adjustment.action === "clamped"
            ? `Adjusted Line ${adjustment.lineId} end time to prevent overlap with Line ${adjustment.nextLineId}.`
            : `Shifted Line ${adjustment.nextLineId} start time to preserve Line ${adjustment.lineId}'s minimum duration.`,
          "warning",
        );
      }
    };
    let fittedSegments = translated.map((segment) => ({ ...segment }));
    const fittedClips = [...generatedClips];
    const initialTimeline = clampOverlappingTimestamps(fittedSegments, duration);
    fittedSegments = initialTimeline.segments;
    logOverlapAdjustments(initialTimeline.adjustments);
    let fit = fitVoiceClipsIntoGaps(fittedSegments, fittedClips, duration);
    const unshortenableIndexes = new Set<number>();

    for (let attempt = 0; attempt <= maxShortenAttempts; attempt += 1) {
      const tooLongIndexes = fit.segments.flatMap((segment, index) => {
        const clip = fittedClips[index];
        const availableDuration = segment.end - segment.start;
        return clip && clip.duration / availableDuration > maxPlaybackRate + 0.01
          ? [index]
          : [];
      });
      if (!tooLongIndexes.length) break;
      const shorteningIndexes = tooLongIndexes.filter(
        (index) => !unshortenableIndexes.has(index),
      );
      if (attempt === maxShortenAttempts || !shorteningIndexes.length) {
        fit = fitVoiceClipsIntoGaps(fit.segments, fittedClips, duration, 1);
        fittedSegments = fit.segments;
        if (fit.adjustedLineIds.length) {
          addLog(
            `បានខ្ចីចន្លោះស្ងាត់សម្រាប់បន្ទាត់ ${fit.adjustedLineIds.join(", ")} ដោយមិនជាន់សំឡេងបន្ទាប់។`,
            "info",
          );
        }
        break;
      }

      let nextIndex = 0;
      const shortenWorker = async () => {
        while (true) {
          const next = nextIndex++;
          if (next >= shorteningIndexes.length) return;
          const index = shorteningIndexes[next];
          const segment = fit.segments[index];
          const clip = fittedClips[index];
          if (!clip) continue;
          const slotDuration = segment.end - segment.start;
          try {
            addLog(
              `បន្ទាត់ ${segment.id} វែងជាងពេលទំនេរ។ កំពុងកាត់ឃ្លាខ្មែរ (${attempt + 1}/${maxShortenAttempts}) និងបង្កើតសំឡេងឡើងវិញ…`,
              "info",
            );
            const shortenedText = await shortenKhmerLine(
              segment,
              clip.duration,
              slotDuration,
              slotDuration * Math.max(0.55, 0.9 - attempt * 0.08),
              keys,
              (message) => addLog(message, "warning"),
            );
            if (shortenedText === segment.khmer_text) {
              throw new Error(
                `Gemini did not shorten Khmer line ${segment.id}. Edit the text manually and export again.`,
              );
            }
            const shortenedSegment = { ...fittedSegments[index], khmer_text: shortenedText };
            const shortenedClip = await synthesizeKhmerLine(
              shortenedSegment,
              ttsUrls,
              voice,
              (_url, message) => {
                if (message !== "Voice generated") addLog(`Steav server: ${message}`, "warning");
              },
            );
            fittedSegments[index] = shortenedSegment;
            fittedClips[index] = shortenedClip;
          } catch (error) {
            unshortenableIndexes.add(index);
            addLog(
              `មិនអាចកាត់បន្ទាត់ ${segment.id} បន្ថែមបានទេ (${hideServerUrls(errorText(error))})។ នឹងរក្សាសំឡេងបច្ចុប្បន្ន ហើយកែពេលវេលា/ល្បឿនដោយស្វ័យប្រវត្តិ។`,
              "warning",
            );
          }
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(2, shorteningIndexes.length) }, shortenWorker),
      );
      setSegments([...fittedSegments]);
      setClips([...fittedClips]);
      fit = fitVoiceClipsIntoGaps(fittedSegments, fittedClips, duration);
    }

    fit = fitVoiceClipsIntoGaps(fittedSegments, fittedClips, duration);
    const finalTimeline = clampOverlappingTimestamps(fit.segments, duration);
    fit = { ...fit, segments: finalTimeline.segments };
    logOverlapAdjustments(finalTimeline.adjustments);
    for (let index = 0; index < fit.segments.length; index += 1) {
      const clip = fittedClips[index];
      if (!clip) continue;
      const segment = fit.segments[index];
      const slotDuration = segment.end - segment.start;
      const speedFactor = calculateAtempoSpeedFactor(clip.duration, slotDuration);
      if (speedFactor > 1.01) {
        addLog(
          `Line ${segment.id} auto-sped up by ${speedFactor.toFixed(2)}x to fit ${slotDuration.toFixed(1)}s slot.`,
          speedFactor > maxPlaybackRate + 0.01 ? "warning" : "info",
        );
      }
    }
    if (fit.adjustedLineIds.length) {
      setSegments(fit.segments);
      addLog(
        `បានកែពេលវេលា subtitle ${fit.adjustedLineIds.join(", ")} ដោយប្រើចន្លោះស្ងាត់ជុំវិញ ដើម្បីឲ្យសំឡេងសមនឹងពេលវេលា។`,
        "info",
      );
    }
    setSegments(fit.segments);
    setClips(fittedClips);
    setStage("export");
    setProgress(84);
    if (blurOriginalSubtitles && !blurRegion) {
      throw new Error("Select the original subtitle area in the video preview before exporting with blur enabled.");
    }
    const preview = videoRef.current;
    const videoDimensions = {
      width: preview?.videoWidth ?? 0,
      height: preview?.videoHeight ?? 0,
    };
    const subtitleOverlays = autoSubtitles
      ? await createSubtitleOverlays(fit.segments, videoDimensions.width, videoDimensions.height)
      : [];
    addLog(
      blurOriginalSubtitles || autoSubtitles
        ? "កំពុងលាយសំឡេង បន្ថែម blur/subtitle និង encode វីដេអូ…"
        : "កំពុងលាយសំឡេងតាម timestamp និង copy video stream ដោយមិន re-encode frame។",
      "info",
    );
    const result = await exportDubbedVideo(
      selectedFile,
      duration,
      fit.segments,
      fittedClips,
      originalVolume / 100,
      videoDimensions,
      blurOriginalSubtitles ? blurRegion : null,
      subtitleOverlays,
      (fraction) => setProgress(84 + Math.round(fraction * 15)),
    );
    const nextUrl = URL.createObjectURL(result);
    setOutputUrl(nextUrl);
    setStage("done");
    setProgress(100);
    addLog(`Export MP4 បានរួចរាល់ · ${(result.size / (1024 * 1024)).toFixed(1)} MB។`, "success");
  };

  const runDub = async () => {
    if (!file || !audio) {
      addLog("សូមជ្រើសរើសវីដេអូ ហើយរង់ចាំការដកសំឡេងឲ្យរួចរាល់។", "warning");
      return;
    }
    if (!keys.some((key) => key.trim())) {
      addLog("សូមបញ្ចូល Gemini API key ក្នុង Settings ជាមុនសិន។", "error");
      return;
    }
    setProcessing(true);
    setStage("transcribe");
    setProgress(20);
    setOutputUrl("");
    try {
      if (!Number.isFinite(duration) || duration <= 0) {
        throw new Error("Wait for the video preview duration to load, then start dubbing again.");
      }
      if (wakePromise.current) await wakePromise.current;
      addLog("កំពុងបែងសំឡេងជា chunk និងផ្ញើទៅ Gemini ពី browser ផ្ទាល់។", "info");
      const chunks = await splitAudioIntoChunks(audio, duration, (fraction) => {
        setProgress(20 + Math.round(fraction * 5));
      });
      const translated = await transcribeAndTranslate(
        chunks,
        keys,
        duration,
        (done, total) => {
          setProgress(25 + Math.round((done / total) * 29));
          addLog(`Gemini ស្គាល់ និងបកប្រែសំឡេង ${done}/${total} chunk។`);
        },
        (message) => addLog(message, "warning"),
      );
      setSegments(translated);
      setClips(new Array(translated.length).fill(null));
      addLog(`បានបកប្រែ ${translated.length} បន្ទាត់ទៅជាភាសាខ្មែរ។`, "success");
      setStage("voice");
      const generatedClips = await synthesizeAll(translated);
      setClips(generatedClips);
      await exportVideo(file, translated, generatedClips);
    } catch (error) {
      setStage("error");
      addLog(errorText(error), "error");
    } finally {
      setProcessing(false);
    }
  };

  const exportEditedVideo = async () => {
    if (!file) return;
    setProcessing(true);
    try {
      await exportVideo(file, segments, clips);
    } catch (error) {
      setStage("error");
      addLog(errorText(error), "error");
    } finally {
      setProcessing(false);
    }
  };

  const downloadSrt = () => {
    if (!segments.length) return;
    const content = segments
      .map((segment, index) =>
        `${index + 1}\n${srtTime(segment.start)} --> ${srtTime(segment.end)}\n${segment.khmer_text}`,
      )
      .join("\n\n");
    const url = URL.createObjectURL(new Blob([content], { type: "text/plain;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "khmer-subtitles.srt";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const activeStep = stage === "extract" || stage === "transcribe"
    ? 0
    : stage === "voice"
      ? 1
      : stage === "export" || stage === "done"
        ? 2
        : -1;
  const latestLog = logs[logs.length - 1];
  const activeSubtitle = autoSubtitles
    ? segments.find((segment) => previewTime >= segment.start && previewTime <= segment.end)
    : undefined;
  const activeSegmentIndex = Math.min(selectedSegmentIndex, Math.max(segments.length - 1, 0));

  return (
    <div
      className="studio-shell"
      onContextMenu={(event) => {
        const target = event.target;
        if (target instanceof HTMLElement && target.closest("input, textarea, select, [contenteditable='true']")) {
          return;
        }
        event.preventDefault();
      }}
    >
      <header className="topbar">
        <div className="hero-kicker"><span /> $TEAV AI · KHMER VIDEO STUDIO</div>
        <div className="brand-lockup">
          <img className="brand-logo" src="/steav-dubbing-logo.png" alt="Steav Dubbing logo" />
          <div>
            <p className="eyebrow">STUDIO / KHMER</p>
            <h1>បកប្រែសំឡេងវីដេអូជាភាសាខ្មែរ</h1>
          </div>
        </div>
        <p className="hero-description">ស្គាល់សំឡេង បកប្រែជាខ្មែរ និងបង្កើត voice ដោយ Gemini និង $teav TTS នៅក្នុង browser</p>
        <div className="hero-tools">
          <span className="topbar-status"><ShieldCheck size={15} /> VIDEO LOCAL · API DIRECT</span>
        </div>
        <div className="hero-features">
          <span><Sparkles size={12} /> AI បកប្រែ</span>
          <span><AudioLines size={12} /> សំឡេងខ្មែរ</span>
          <span><KeyRound size={12} /> Gemini browser</span>
          <span><FileVideo2 size={12} /> MP4 / WebM</span>
        </div>
      </header>

      <main className="studio-grid">
        <section className="workspace">
          <div className="workspace-heading">
            <div>
              <p className="eyebrow">WORKSPACE / 01</p>
              <h2>ស្ទូឌីយោបញ្ចូលសំឡេង</h2>
            </div>
            <div className={`pipeline-badge ${stage === "error" ? "has-error" : stage === "done" ? "is-done" : ""}`}>
              <CircleDot size={11} /> {stage === "error" ? "NEEDS ATTENTION" : stage === "done" ? "EXPORT READY" : processing || preparing ? "PROCESSING" : "LOCAL READY"}
            </div>
          </div>

          <div
            className={`drop-zone ${dragging ? "dragging" : ""} ${file ? "has-file" : ""}`}
            onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
            onClick={() => fileInputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") fileInputRef.current?.click();
            }}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".mp4,.mov,.webm,.m4v,video/mp4,video/quicktime,video/webm"
              hidden
              onChange={onFileInput}
            />
            <div className="drop-icon"><Upload size={23} /></div>
            <div className="drop-copy">
              <strong>{file ? file.name : "ទម្លាក់វីដេអូនៅទីនេះ ឬចុចដើម្បីជ្រើសរើស"}</strong>
              <span>{file ? `${(file.size / (1024 * 1024)).toFixed(1)} MB · ${duration ? formatClock(duration) : "កំពុងអានព័ត៌មាន…"}` : "MP4 · MOV · WebM · រហូតដល់ 300 MB"}</span>
            </div>
            {preparing ? <LoaderCircle className="spin" size={20} /> : <FileVideo2 className="drop-file-icon" size={22} />}
          </div>

          {file && (
            <div className="preview-card">
              <div className="preview-heading">
                <span><FileVideo2 size={15} /> VIDEO PREVIEW</span>
                <button className="icon-button" onClick={(event) => { event.stopPropagation(); fileInputRef.current?.click(); }} title="ជ្រើសរើសវីដេអូផ្សេង">
                  <RefreshCw size={15} />
                </button>
              </div>
              <div
                className={`preview-stage ${selectingBlurRegion ? "is-selecting-blur" : ""}`}
                onPointerDown={handleBlurPointerDown}
                onPointerMove={handleBlurPointerMove}
                onPointerUp={handleBlurPointerUp}
                onPointerCancel={() => {
                  blurStartRef.current = null;
                  setBlurDraft(null);
                }}
              >
                <video
                  ref={videoRef}
                  src={videoUrl}
                  controls={!selectingBlurRegion}
                  playsInline
                  onLoadedMetadata={(event) => setDuration(event.currentTarget.duration)}
                  onTimeUpdate={(event) => setPreviewTime(event.currentTarget.currentTime)}
                />
                {blurOriginalSubtitles && blurRegion && (
                  <div
                    className="subtitle-blur-mask"
                    style={{
                      left: `${blurRegion.x * 100}%`,
                      top: `${blurRegion.y * 100}%`,
                      width: `${blurRegion.width * 100}%`,
                      height: `${blurRegion.height * 100}%`,
                    }}
                  />
                )}
                {selectingBlurRegion && (
                  <div className="blur-select-hint">អូសលើ subtitle ដើម ដើម្បីជ្រើសតំបន់ blur</div>
                )}
                {selectingBlurRegion && blurDraft && blurDraft.width > 0 && blurDraft.height > 0 && (
                  <div
                    className="subtitle-blur-mask blur-selection-preview"
                    style={{
                      left: `${blurDraft.x * 100}%`,
                      top: `${blurDraft.y * 100}%`,
                      width: `${blurDraft.width * 100}%`,
                      height: `${blurDraft.height * 100}%`,
                    }}
                  />
                )}
                {activeSubtitle && (
                  <div className="preview-subtitle" aria-live="polite">
                    {activeSubtitle.khmer_text}
                  </div>
                )}
              </div>
            </div>
          )}

            <div className="audio-control">
              <label htmlFor="volume"><Volume2 size={16} /> សំឡេងដើម</label>
              <input
                id="volume"
                type="range"
                min="0"
                max="100"
                value={originalVolume}
                onChange={(event) => setOriginalVolume(Number(event.currentTarget.value))}
              />
              <output>{originalVolume}%</output>
            </div>

          <section className="pipeline-card">
            <div className="pipeline-title">
              <div><Sparkles size={17} /> DUBBING PIPELINE</div>
              <span>{progress}%</span>
            </div>
            <div className="progress-track"><span style={{ width: `${progress}%` }} /></div>
            <ol className="step-list">
              {stepTitles.map((title, index) => (
                <li className={index === activeStep ? "active" : index < activeStep || stage === "done" ? "complete" : ""} key={title}>
                  <span className="step-number">{index < activeStep || stage === "done" ? <Check size={13} /> : `0${index + 1}`}</span>
                  {title}
                </li>
              ))}
            </ol>
            <div className="pipeline-actions">
              <button className="primary-button" onClick={() => void runDub()} disabled={!file || !audio || preparing || processing}>
                {processing ? <LoaderCircle className="spin" size={17} /> : <Waves size={17} />}
                {processing ? `កំពុងដំណើរការ… ${progress}%` : "បញ្ចូលសំឡេងជាខ្មែរ"}
              </button>
              <label className="voice-select">
                <Mic2 size={16} />
                <select value={voice} onChange={(event) => setVoice(event.currentTarget.value as VoiceName)}>
                  {Object.entries(voiceNames).map(([id, label]) => (
                    <option value={id} key={id}>{label}</option>
                  ))}
                </select>
              </label>
              {outputUrl && (
                <a className="download-button" href={outputUrl} download="khmer-dubbed.mp4">
                  <Download size={16} /> ទាញយក MP4
                </a>
              )}
            </div>
            {preparing && <p className="inline-hint"><LoaderCircle className="spin" size={13} /> កំពុងទាញយកសំឡេង និង wake Steav TTS server ក្នុងពេលតែមួយ…</p>}
          </section>

          <div className="studio-stats">
            <div><span>បន្ទាត់ស្គ្រីប</span><strong>{segments.length}</strong></div>
            <div><span>ប្រវែងវីដេអូ</span><strong>{duration ? formatClock(duration) : "--:--"}</strong></div>
            <div><span>សំឡេងរួចរាល់</span><strong>{clips.filter(Boolean).length}/{segments.length}</strong></div>
          </div>

          <section className="editor-card">
            <details className="activity-mini">
              <summary>
                <span className="activity-mini-label"><Activity size={13} /> Activity & Logs</span>
                <p
                  className={`activity-mini-message ${latestLog ? `log-${latestLog.level}` : ""}`}
                  title={latestLog ? hideServerUrls(latestLog.message) : undefined}
                >
                  {(latestLog ? hideServerUrls(latestLog.message) : "") || "Ready. Video and API keys stay in your browser."}
                </p>
                <span className="activity-mini-count">{logs.length}</span>
              </summary>
              <div className="activity-mini-list" aria-live="polite">
                {logs.length ? logs.slice(-8).reverse().map((entry) => (
                  <div className={`log-entry log-${entry.level}`} key={entry.id}>
                    <time>{entry.time}</time>
                    <p>{hideServerUrls(entry.message)}</p>
                  </div>
                )) : (
                  <div className="log-empty"><span className="prompt-mark">studio@local:~$</span><p>Ready. Video and API keys stay in your browser.</p></div>
                )}
              </div>
            </details>
            <div className="section-heading">
              <div>
                <p className="eyebrow">EDIT / 02</p>
                <h3>ស្គ្រីប និងសំឡេងខ្មែរ</h3>
              </div>
              <div className="editor-actions">
                <span className="line-count">{segments.length} LINES</span>
                <button className="secondary-button" onClick={downloadSrt} disabled={!segments.length}><Download size={14} /> SRT</button>
                <button className="secondary-button" onClick={() => void exportEditedVideo()} disabled={!segments.length || processing}>
                  {processing && stage === "export" ? <LoaderCircle className="spin" size={14} /> : <FileAudio size={14} />}
                  Export
                </button>
              </div>
            </div>
            {segments.length ? (
              <div className="segment-list">
                <div className="segment-tabs" role="tablist" aria-label="Subtitle lines">
                  {segments.map((segment, index) => {
                    const selected = index === activeSegmentIndex;
                    const tabId = `segment-tab-${segment.id}-${index}`;
                    const panelId = `segment-panel-${segment.id}-${index}`;
                    return (
                      <button
                        key={tabId}
                        ref={(element) => { segmentTabRefs.current[index] = element; }}
                        id={tabId}
                        className={`segment-tab ${selected ? "is-selected" : ""}`}
                        type="button"
                        role="tab"
                        aria-label={`Line ${index + 1}`}
                        aria-selected={selected}
                        aria-controls={panelId}
                        tabIndex={selected ? 0 : -1}
                        onClick={() => selectSegment(index)}
                        onKeyDown={(event) => {
                          let nextIndex: number | null = null;
                          if (event.key === "ArrowRight" || event.key === "ArrowDown") {
                            nextIndex = (index + 1) % segments.length;
                          } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
                            nextIndex = (index - 1 + segments.length) % segments.length;
                          } else if (event.key === "Home") {
                            nextIndex = 0;
                          } else if (event.key === "End") {
                            nextIndex = segments.length - 1;
                          }
                          if (nextIndex !== null) {
                            event.preventDefault();
                            selectSegment(nextIndex);
                            segmentTabRefs.current[nextIndex]?.focus();
                          }
                        }}
                      >
                        {String(index + 1).padStart(2, "0")}
                      </button>
                    );
                  })}
                </div>
                {segments.map((segment, index) => {
                  if (index !== activeSegmentIndex) return null;
                  return (
                    <article
                      className="segment-row"
                      key={`${segment.id}-${index}`}
                      id={`segment-panel-${segment.id}-${index}`}
                      role="tabpanel"
                      aria-labelledby={`segment-tab-${segment.id}-${index}`}
                      tabIndex={0}
                    >
                      <div className="segment-meta">
                        <span className="segment-index">{String(index + 1).padStart(2, "0")}</span>
                        <span className="time-fields">
                          <label><Clock3 size={12} /><input type="number" min="0" step="0.1" value={segment.start.toFixed(1)} onChange={(event) => updateSegment(index, "start", event.currentTarget.value)} aria-label={`Line ${index + 1} start time`} /></label>
                          <span>→</span>
                          <label><input type="number" min="0" step="0.1" value={segment.end.toFixed(1)} onChange={(event) => updateSegment(index, "end", event.currentTarget.value)} aria-label={`Line ${index + 1} end time`} /></label>
                        </span>
                        <span className="speaker-name">{voiceNames[voice]}</span>
                      </div>
                      <p className="original-line">{segment.original_text}</p>
                      <textarea
                        className="khmer-edit"
                        value={segment.khmer_text}
                        rows={2}
                        onChange={(event) => updateSegment(index, "khmer_text", event.currentTarget.value)}
                        aria-label={`Khmer translation for line ${index + 1}`}
                      />
                      <div className="segment-actions">
                        <span className={clips[index] ? "clip-ready" : "clip-missing"}>
                          {clips[index] ? <Check size={12} /> : <CircleAlert size={12} />}
                          {clips[index] ? `${clips[index]?.duration.toFixed(1)}s voice` : "No voice clip"}
                        </span>
                        <button className="secondary-button" onClick={() => void playLine(clips[index] || null)} disabled={!clips[index]}><AudioLines size={14} /> ស្តាប់</button>
                        <button className="secondary-button regen-button" onClick={() => void regenerateLine(index)} disabled={processing || regenerating !== null || !segment.khmer_text.trim()}>
                          {regenerating === index ? <LoaderCircle className="spin" size={14} /> : <RefreshCw size={14} />}
                          បង្កើតបន្ទាត់នេះឡើងវិញ
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            ) : (
              <div className="editor-empty">
                <div className="empty-wave"><Waves size={25} /></div>
                <strong>ស្គ្រីបនឹងបង្ហាញនៅទីនេះ</strong>
                <span>ជ្រើសវីដេអូ បញ្ចូល Gemini API key រួចចាប់ផ្ដើម dubbing។</span>
              </div>
            )}
          </section>
          <div className="privacy-note"><ShieldCheck size={15} /><span>វីដេអូដំណើរការនៅ browser។ Gemini ទទួលតែ audio chunk; TTS server ទទួលតែ Khmer text។</span></div>
        </section>

        <aside className="side-panel">
          <section className="side-card service-card">
            <div className="settings-tabs" aria-label="Service configuration sections">
              <span className="active">ការកំណត់</span>
            </div>
            <div className="side-heading">
              <div><p className="eyebrow">CONNECTIONS / 03</p><h3>Services & Keys</h3></div>
              <div className="secure-tag"><ShieldCheck size={13} /> LOCAL</div>
            </div>

            <section className="output-settings" aria-label="Video output settings">
              <div className="output-settings-title">VIDEO OUTPUT</div>
              <label className="output-toggle">
                <span className="output-toggle-copy">
                  <strong>Auto Subtitle from Transcribe video</strong>
                  <small>ដុត subtitle ខ្មែរ ជាប់លើ MP4 ពេល export</small>
                </span>
                <input
                  type="checkbox"
                  checked={autoSubtitles}
                  onChange={(event) => toggleAutoSubtitles(event.currentTarget.checked)}
                />
                <span className="toggle-track" aria-hidden="true"><span /></span>
              </label>
              <label className="output-toggle">
                <span className="output-toggle-copy">
                  <strong>Auto blur original subtitles</strong>
                  <small>{blurRegion ? "តំបន់ blur បានជ្រើសរួច" : "បើកហើយអូសជ្រើសតំបន់ក្នុង preview"}</small>
                </span>
                <input
                  type="checkbox"
                  checked={blurOriginalSubtitles}
                  onChange={(event) => toggleBlurOriginalSubtitles(event.currentTarget.checked)}
                />
                <span className="toggle-track" aria-hidden="true"><span /></span>
              </label>
              {blurOriginalSubtitles && (
                <div className="blur-region-actions">
                  <button
                    className="setting-action"
                    onClick={() => {
                      if (!file) return;
                      videoRef.current?.pause();
                      setBlurRegion(null);
                      setOutputUrl("");
                      setSelectingBlurRegion(true);
                    }}
                    disabled={!file}
                  >
                    {blurRegion ? "ជ្រើសតំបន់ឡើងវិញ" : "ជ្រើសតំបន់ blur"}
                  </button>
                  {blurRegion && (
                    <button
                      className="setting-action"
                      onClick={() => {
                        setBlurRegion(null);
                        setOutputUrl("");
                      }}
                    >
                      លុបតំបន់
                    </button>
                  )}
                </div>
              )}
            </section>

            <div className="service-block">
              <div className="service-label">
                <KeyRound size={15} />
                <strong>Gemini API Keys</strong>
                <a
                  className="service-external-link"
                  href="https://aistudio.google.com/"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Get API key <ExternalLink size={11} />
                </a>
                <span>TRANSCRIBE · TRANSLATE</span>
              </div>
              <p className="service-description">API key រក្សាទុកដោយស្វ័យប្រវត្តិក្នុង browser ពេលវាយ និងផ្ញើទៅ Google ផ្ទាល់។ កុំប្រើ Incognito ឬលុប browser data។</p>
              {keyStorageError && (
                <p className="key-storage-error" role="alert">
                  Browser មិនអាចរក្សា API key បានទេ។ សូមបើក browser storage ឬបិទ private mode; key នេះអាចបាត់ពេល refresh។
                </p>
              )}
              <div className="key-list">
                {keys.map((key, index) => (
                  <div className="key-row" key={`key-${index}`}>
                    <span>{index + 1}</span>
                    <input
                      type="password"
                      value={key}
                      onChange={(event) => setKeyAt(index, event.currentTarget.value)}
                      placeholder="AIzaSy…"
                      autoComplete="off"
                      aria-label={`Gemini API key ${index + 1}`}
                    />
                    <button className="tiny-icon" onClick={() => updateApiKeys((current) => current.length > 1 ? current.filter((_, item) => item !== index) : [""])} aria-label="Remove key"><X size={14} /></button>
                  </div>
                ))}
              </div>
              <button className="add-button" onClick={() => updateApiKeys((current) => [...current, ""])}><Plus size={14} /> បន្ថែម API key</button>
              <div className="key-footnote"><CircleDot size={11} /> {keys.filter((key) => key.trim()).length} keys · rotate on 429</div>
              <div className="model-picker">
                <span>ម៉ូដែល AI</span>
                <div className="model-list" aria-label="Supported Gemini models">
                  <span>gemini-3-flash-preview</span>
                  <span className={(import.meta.env.VITE_GEMINI_MODEL || "gemini-3.1-flash-lite") === "gemini-3.1-flash-lite" ? "selected" : undefined}>gemini-3.1-flash-lite</span>
                  <span>gemini-3.5-flash-lite</span>
                  <span>gemini-3.6-flash</span>
                </div>
              </div>
            </div>

            <div className="service-divider" />

            <div className="service-block">
              <div className="service-label"><Radio size={15} /><strong>Steav ai Server</strong><span>Steav Voice TTS</span></div>
              <p className="service-description">Free Built-in $teav Service #1 (Free1) ត្រូវបាន lock។ Check servers នឹង ping `/health`; server ទទួលតែ Khmer text និង voice settings មិនទទួល video/API key ទេ។</p>
              <div className="tts-url-list">
                {(() => {
                  const service = services.find((item) => item.url === builtInTtsUrl);
                  const stateClass = service?.status === "ready"
                    ? "server-active"
                    : service?.status === "checking"
                      ? "server-checking"
                      : service
                        ? "server-offline"
                        : "server-not-checked";
                  const stateText = service?.status === "ready"
                    ? "Active"
                    : service?.status === "checking"
                      ? "Checking"
                      : service
                        ? "Unavailable"
                        : "Not checked";
                  return (
                    <div className="tts-server-card built-in-server" key={builtInTtsUrl}>
                      <div className="tts-server-title">
                        <LockKeyhole size={14} />
                        <strong>Free Built-in $teav Service #1 (Free1)</strong>
                      </div>
                      {showServerDetails && <input className="builtin-server-url" readOnly value={builtInTtsUrl} aria-label="Built-in Free1 server URL" />}
                      <div className="tts-server-meta">
                        <span className={`server-status-badge ${stateClass}`}>Free · {stateText}</span>
                        <LockKeyhole size={13} aria-label="Locked built-in server" />
                      </div>
                    </div>
                  );
                })()}
                {ttsUrls.filter((url) => url !== builtInTtsUrl).map((url, index) => {
                  const service = services.find((item) => item.url === url);
                  return (
                    <div className="tts-url-row" key={`${url}-${index}`}>
                      <div className="service-indicator">
                        {service?.status === "checking" ? <LoaderCircle className="spin" size={13} /> : service?.status === "ready" ? <span className="online-dot" /> : <span className="offline-dot" />}
                      </div>
                      <input
                        value={url}
                        onChange={(event) => {
                          const value = event.currentTarget.value;
                          setTtsUrls((current) => current.map((item) => item === url ? value : item));
                        }}
                        aria-label={`Custom TTS service URL ${index + 1}`}
                        placeholder="https://your-service.onrender.com"
                      />
                      <button className="tiny-icon" onClick={() => setTtsUrls((current) => current.filter((item) => item !== url))} aria-label="Remove custom TTS server"><Trash2 size={13} /></button>
                      {service && <small className={service.status === "ready" ? "state-ready" : service.status === "checking" ? "state-checking" : "state-unavailable"}>{service.status === "ready" ? "READY" : service.status === "checking" ? "CHECKING" : "OFFLINE"}</small>}
                    </div>
                  );
                })}
              </div>
              {addingServer && (
                <div className="add-url-row">
                  <input value={urlDraft} onChange={(event) => setUrlDraft(event.currentTarget.value)} placeholder="https://steav.sombokrean.com/" aria-label="New Steav server URL" />
                  <button className="add-button" onClick={addTtsServer}><Plus size={14} /> Add</button>
                </div>
              )}
              <div className="server-actions">
                <button className="server-action-button" onClick={() => setAddingServer((current) => !current)}>
                  <Plus size={14} /> {addingServer ? "Close" : "Add Steav Server"}
                </button>
                <button className="server-action-button" onClick={() => setShowServerDetails((current) => !current)}>
                  {showServerDetails ? <EyeOff size={14} /> : <Eye size={14} />}
                  {showServerDetails ? "Hide" : "Show"}
                </button>
                <button className="check-button" onClick={() => void pingServices(ttsUrls)} disabled={services.some((service) => service.status === "checking")}>
                  {services.some((service) => service.status === "checking") ? <LoaderCircle className="spin" size={14} /> : <Check size={14} />}
                  Check servers
                </button>
              </div>
              <div className="server-count">
                1 Free + {ttsUrls.filter((url) => url !== builtInTtsUrl).length} custom
              </div>
            </div>
          </section>

        </aside>

      </main>
      <footer className="studio-footer">
        <span><span className="footer-led" /> READY TO CREATE</span>
        <div className="footer-meta">
          <a
            className="admin-link"
            href="http://t.me/babyhena"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Contact Admin @babyhena on Telegram"
          >
            <Send size={12} aria-hidden="true" />
            <span>Admin @babyhena</span>
          </a>
          <span>$TEAV AI <span className="footer-separator">/</span> v1.0</span>
        </div>
      </footer>
    </div>
  );
}

export default App;
