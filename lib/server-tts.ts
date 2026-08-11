/** Server-side English TTS via Google Translate TTS (no API key). */

const TTS_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";

const MAX_CHUNK = 180;

export const splitTtsChunks = (text: string, maxLen = MAX_CHUNK) => {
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

  for (const sentence of sentences) {
    const piece = sentence.trim();
    if (!piece) {
      continue;
    }
    if (!current) {
      current = piece;
      continue;
    }
    if (`${current} ${piece}`.length <= maxLen) {
      current = `${current} ${piece}`;
      continue;
    }
    chunks.push(current);
    current = piece;
  }
  if (current) {
    chunks.push(current);
  }

  return chunks.flatMap((chunk) => {
    if (chunk.length <= maxLen) {
      return [chunk];
    }
    const parts: string[] = [];
    let rest = chunk;
    while (rest.length > maxLen) {
      let splitAt = rest.lastIndexOf(" ", maxLen);
      if (splitAt < maxLen * 0.45) {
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

const fetchChunkMp3 = async (text: string, slow: boolean) => {
  const url = new URL("https://translate.googleapis.com/translate_tts");
  url.searchParams.set("ie", "UTF-8");
  url.searchParams.set("client", "tw-ob");
  url.searchParams.set("tl", "en");
  url.searchParams.set("q", text);
  if (slow) {
    url.searchParams.set("ttsspeed", "0.8");
  }

  const response = await fetch(url.toString(), {
    headers: {
      "User-Agent": TTS_USER_AGENT,
      Accept: "*/*",
      Referer: "https://translate.google.com/"
    },
    cache: "no-store"
  });

  if (!response.ok) {
    throw new Error(`TTS chunk failed (${response.status})`);
  }

  return Buffer.from(await response.arrayBuffer());
};

export const synthesizeEnglishMp3 = async (text: string, options?: { slow?: boolean }) => {
  const chunks = splitTtsChunks(text);
  if (!chunks.length) {
    throw new Error("text is required");
  }

  const parts: Buffer[] = [];
  for (const chunk of chunks) {
    parts.push(await fetchChunkMp3(chunk, Boolean(options?.slow)));
  }

  return Buffer.concat(parts);
};
