/** Mobile Safari / Chrome workarounds for speechSynthesis + MediaRecorder. */

export const isAndroidBrowser = () =>
  typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent);

/** iPhone / iPad (including iPadOS desktop UA) */
export const isAppleMobileBrowser = () => {
  if (typeof navigator === "undefined") {
    return false;
  }
  const ua = navigator.userAgent;
  if (/iPhone|iPod|iPad/i.test(ua)) {
    return true;
  }
  // iPadOS 13+ may report as Macintosh with touch
  return /Macintosh/i.test(ua) && typeof document !== "undefined" && "ontouchend" in document;
};

export const isMobileRecordingBrowser = () => isAndroidBrowser() || isAppleMobileBrowser();

export const getPreferredRecorderMimeType = () => {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    return undefined;
  }

  // Safari/iOS only supports mp4/aac. Android is also more reliable with mp4.
  const preferredTypes = isMobileRecordingBrowser()
    ? ["audio/mp4", "audio/aac", "audio/mp4;codecs=mp4a.40.2", "audio/webm;codecs=opus", "audio/webm", "audio/ogg"]
    : ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/aac", "audio/ogg"];

  return preferredTypes.find((type) => MediaRecorder.isTypeSupported(type));
};

export const getAudioFileExtension = (mimeType: string) => {
  const normalized = mimeType.split(";")[0]?.trim().toLowerCase() || "audio/webm";
  if (normalized === "audio/mp4" || normalized === "audio/aac" || normalized === "audio/x-m4a") {
    return "m4a";
  }
  if (normalized === "audio/mpeg") {
    return "mp3";
  }
  if (normalized === "audio/wav") {
    return "wav";
  }
  if (normalized === "audio/ogg") {
    return "ogg";
  }
  return "webm";
};

export const pickEnglishVoice = (voices: SpeechSynthesisVoice[]) => {
  const normalized = voices.filter((voice) => voice.lang.toLowerCase().startsWith("en"));
  return (
    normalized.find((voice) => /samantha|karen|moira|daniel|fred|aaron|susan/i.test(voice.name)) ??
    normalized.find((voice) => voice.lang.toLowerCase() === "en-us" && /google|samsung|natural|enhanced/i.test(voice.name)) ??
    normalized.find((voice) => voice.lang.toLowerCase() === "en-us") ??
    normalized[0]
  );
};

export const waitForSpeechVoices = (timeoutMs = 1500): Promise<SpeechSynthesisVoice[]> =>
  new Promise((resolve) => {
    if (!("speechSynthesis" in window)) {
      resolve([]);
      return;
    }

    const existing = window.speechSynthesis.getVoices();
    if (existing.length) {
      resolve(existing);
      return;
    }

    let settled = false;
    const finish = (voices: SpeechSynthesisVoice[]) => {
      if (settled) {
        return;
      }
      settled = true;
      window.speechSynthesis.removeEventListener("voiceschanged", onVoicesChanged);
      window.clearTimeout(timeoutId);
      resolve(voices);
    };

    const onVoicesChanged = () => {
      finish(window.speechSynthesis.getVoices());
    };

    window.speechSynthesis.addEventListener("voiceschanged", onVoicesChanged);
    const timeoutId = window.setTimeout(() => {
      finish(window.speechSynthesis.getVoices());
    }, timeoutMs);
  });

/**
 * Chrome can leave speechSynthesis paused/stuck. Resume-only keepalive avoids the
 * audible cut that pause()+resume() causes on Galaxy Chrome.
 * Do NOT use pause/resume loops on iOS Safari.
 */
export const startSpeechKeepalive = (synth: SpeechSynthesis) => {
  try {
    synth.resume();
  } catch {
    // ignore
  }

  return window.setInterval(() => {
    try {
      if (synth.speaking || synth.pending || synth.paused) {
        synth.resume();
      }
    } catch {
      // ignore
    }
  }, 5000);
};

/** iOS Safari truncates long utterances; speak in short sentence chunks. */
export const splitSpeechTextChunks = (text: string, maxLen = 160) => {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) {
    return [];
  }
  if (normalized.length <= maxLen) {
    return [normalized];
  }

  const sentences = normalized.match(/[^.!?]+[.!?]+|[^.!?]+$/g) ?? [normalized];
  const chunks: string[] = [];
  let current = "";

  sentences.forEach((sentence) => {
    const piece = sentence.trim();
    if (!piece) {
      return;
    }
    if (!current) {
      current = piece;
      return;
    }
    if (`${current} ${piece}`.length <= maxLen) {
      current = `${current} ${piece}`;
      return;
    }
    chunks.push(current);
    current = piece;
  });

  if (current) {
    chunks.push(current);
  }

  // Hard-split any leftover oversize chunk.
  return chunks.flatMap((chunk) => {
    if (chunk.length <= maxLen) {
      return [chunk];
    }
    const parts: string[] = [];
    let rest = chunk;
    while (rest.length > maxLen) {
      let splitAt = rest.lastIndexOf(" ", maxLen);
      if (splitAt < maxLen * 0.5) {
        splitAt = maxLen;
      }
      parts.push(rest.slice(0, splitAt).trim());
      rest = rest.slice(splitAt).trim();
    }
    if (rest) {
      parts.push(rest);
    }
    return parts.filter(Boolean);
  });
};

export const estimateSpeechDurationMs = (text: string, rate = 1) => {
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  const safeRate = Math.max(rate, 0.5);
  // Browser TTS is slower than silent reading estimates; keep a generous buffer.
  return Math.max(2500, Math.ceil((words / (110 * safeRate)) * 60_000) + 2500);
};

/** Best-effort unlock for iOS audio session inside a user gesture. */
export const unlockMobileAudio = async () => {
  if (typeof window === "undefined") {
    return;
  }

  try {
    const AudioCtx =
      window.AudioContext ||
      (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) {
      return;
    }
    const ctx = new AudioCtx();
    if (ctx.state === "suspended") {
      await ctx.resume();
    }
    const buffer = ctx.createBuffer(1, 1, 22050);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    source.start(0);
    window.setTimeout(() => {
      void ctx.close();
    }, 0);
  } catch {
    // ignore
  }
};
