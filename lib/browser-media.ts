/** Mobile Chrome/Samsung workarounds for speechSynthesis + MediaRecorder. */

export const isAndroidBrowser = () =>
  typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent);

export const getPreferredRecorderMimeType = () => {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    return undefined;
  }

  const preferredTypes = isAndroidBrowser()
    ? ["audio/mp4", "audio/aac", "audio/webm;codecs=opus", "audio/webm", "audio/ogg"]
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

export const pickEnglishVoice = (voices: SpeechSynthesisVoice[]) =>
  voices.find((voice) => voice.lang === "en-US" && /google|samsung|samantha|zira|natural/i.test(voice.name)) ??
  voices.find((voice) => voice.lang.toLowerCase() === "en-us") ??
  voices.find((voice) => voice.lang.toLowerCase().startsWith("en"));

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
 * Chrome/Android often gets stuck after cancel() or during long utterances.
 * Calling resume() periodically keeps playback alive.
 */
export const startSpeechKeepalive = (synth: SpeechSynthesis) => {
  try {
    synth.resume();
  } catch {
    // ignore
  }

  return window.setInterval(() => {
    try {
      if (synth.speaking) {
        synth.pause();
        synth.resume();
      }
    } catch {
      // ignore
    }
  }, 8000);
};
