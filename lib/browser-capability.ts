/** Detect restricted in-app browsers and build "open in Chrome/Safari" targets. */

export type InAppBrowserKind =
  | "kakaotalk"
  | "line"
  | "instagram"
  | "facebook"
  | "naver"
  | "webview"
  | null;

export type MediaCapabilityReport = {
  hasMediaRecorder: boolean;
  hasGetUserMedia: boolean;
  hasSpeechSynthesis: boolean;
  canRecord: boolean;
  canListen: boolean;
};

export const detectInAppBrowser = (
  userAgent = typeof navigator === "undefined" ? "" : navigator.userAgent
): InAppBrowserKind => {
  const ua = userAgent.toLowerCase();
  if (!ua) {
    return null;
  }
  if (ua.includes("kakaotalk")) {
    return "kakaotalk";
  }
  if (ua.includes("instagram")) {
    return "instagram";
  }
  if (ua.includes("fban") || ua.includes("fbav") || ua.includes("fb_iab")) {
    return "facebook";
  }
  if (ua.includes(" line/") || ua.includes(";line")) {
    return "line";
  }
  if (ua.includes("naver") && (ua.includes("inapp") || ua.includes("navapp"))) {
    return "naver";
  }
  // Android WebView marker used by many messenger apps
  if (ua.includes("android") && ua.includes("; wv)")) {
    return "webview";
  }
  return null;
};

export const getInAppBrowserLabel = (kind: InAppBrowserKind) => {
  switch (kind) {
    case "kakaotalk":
      return "카카오톡";
    case "line":
      return "라인";
    case "instagram":
      return "인스타그램";
    case "facebook":
      return "페이스북";
    case "naver":
      return "네이버 앱";
    case "webview":
      return "앱 속 브라우저";
    default:
      return "앱 속 브라우저";
  }
};

export const getCurrentPageUrl = () => {
  if (typeof window === "undefined") {
    return "";
  }
  return window.location.href.split("#")[0] || window.location.href;
};

/** Prefer https Chrome intent on Android; Kakao/Line have dedicated schemes. */
export const getExternalBrowserHref = (
  pageUrl = getCurrentPageUrl(),
  kind: InAppBrowserKind = detectInAppBrowser(),
  userAgent = typeof navigator === "undefined" ? "" : navigator.userAgent
) => {
  if (!pageUrl) {
    return "";
  }

  if (kind === "kakaotalk") {
    return `kakaotalk://web/openExternal?url=${encodeURIComponent(pageUrl)}`;
  }

  if (kind === "line") {
    try {
      const url = new URL(pageUrl);
      url.searchParams.set("openExternalBrowser", "1");
      return url.toString();
    } catch {
      return pageUrl.includes("?")
        ? `${pageUrl}&openExternalBrowser=1`
        : `${pageUrl}?openExternalBrowser=1`;
    }
  }

  if (/Android/i.test(userAgent)) {
    const withoutScheme = pageUrl.replace(/^https?:\/\//i, "");
    return `intent://${withoutScheme}#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(pageUrl)};end`;
  }

  return pageUrl;
};

export const probeMediaCapabilities = (): MediaCapabilityReport => {
  if (typeof window === "undefined") {
    return {
      hasMediaRecorder: false,
      hasGetUserMedia: false,
      hasSpeechSynthesis: false,
      canRecord: false,
      canListen: false
    };
  }

  const hasMediaRecorder = typeof MediaRecorder !== "undefined";
  const hasGetUserMedia = Boolean(navigator.mediaDevices?.getUserMedia);
  const hasSpeechSynthesis =
    "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;
  const hasAudioContext = Boolean(
    window.AudioContext ||
      (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  );

  return {
    hasMediaRecorder,
    hasGetUserMedia,
    hasSpeechSynthesis,
    // Phones can record via Web Audio even when MediaRecorder is flaky/missing.
    canRecord: hasGetUserMedia && (hasMediaRecorder || hasAudioContext),
    // Listen uses server TTS first; browser speechSynthesis is only a fallback.
    canListen: true
  };
};

export const copyTextToClipboard = async (text: string) => {
  if (!text) {
    return false;
  }
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through
  }

  try {
    const input = document.createElement("textarea");
    input.value = text;
    input.setAttribute("readonly", "");
    input.style.position = "fixed";
    input.style.opacity = "0";
    document.body.appendChild(input);
    input.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(input);
    return ok;
  } catch {
    return false;
  }
};
