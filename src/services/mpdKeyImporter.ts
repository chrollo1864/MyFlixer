import { Season, StreamingServer } from '../types/movie';

export interface ParsedMpdEntry {
  index: number;
  name: string;
  url: string;
  clearKeyId: string;
  clearKey: string;
  seasonNumber?: number;
  episodeNumber?: number;
  error?: string;
}

export interface MpdImportOptions {
  defaultName?: string;
  defaultSeasonNumber?: number;
}

const HEX_32_RE = /^[\da-f]{32}$/i;
const UUID_RE = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

function decodeBase64ToHex(input: string): string | null {
  const normalized = input.trim().replace(/-/g, '+').replace(/_/g, '/');
  if (!/^[A-Za-z0-9+/]+=*$/.test(normalized)) return null;
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  try {
    const binary = atob(padded);
    if (binary.length !== 16) return null;
    let hex = '';
    for (let i = 0; i < binary.length; i += 1) {
      hex += binary.charCodeAt(i).toString(16).padStart(2, '0');
    }
    return hex;
  } catch {
    return null;
  }
}

/**
 * Normalizes a ClearKey KID or content key from 32-char hex, UUID, or 16-byte
 * base64/base64url into lowercase 32-character hexadecimal.
 */
export function normalizeClearKeyHex(raw: string): { hex: string } | { error: string } {
  const trimmed = raw.trim().replace(/^0x/i, '');
  if (!trimmed) return { hex: '' };

  if (HEX_32_RE.test(trimmed)) {
    return { hex: trimmed.toLowerCase() };
  }
  if (UUID_RE.test(trimmed)) {
    return { hex: trimmed.replace(/-/g, '').toLowerCase() };
  }
  const fromBase64 = decodeBase64ToHex(trimmed);
  if (fromBase64 && HEX_32_RE.test(fromBase64)) {
    return { hex: fromBase64.toLowerCase() };
  }

  return { error: 'Key/KID must be 32 hex chars, a UUID, or a 16-byte Base64/Base64URL value.' };
}

function validateHttpsUrl(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return 'Missing MPD URL.';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
      return 'MPD URL must use HTTPS without embedded credentials.';
    }
    return undefined;
  } catch {
    return 'Invalid MPD URL.';
  }
}

function parseEpisodeMarker(text: string): { seasonNumber?: number; episodeNumber?: number } {
  const trimmed = text.trim();
  const sxe = trimmed.match(/^(?:s(?:eason)?\s*)?0*(\d{1,3})\s*[ex×]\s*0*(\d{1,4})$/i)
    || trimmed.match(/^s0*(\d{1,3})\s*e0*(\d{1,4})$/i);
  if (sxe) {
    return {
      seasonNumber: Number(sxe[1]),
      episodeNumber: Number(sxe[2])
    };
  }
  const epOnly = trimmed.match(/^(?:ep(?:isode)?\s*#?\s*|e)0*(\d{1,4})$/i)
    || trimmed.match(/^0*(\d{1,4})$/);
  if (epOnly) {
    return { episodeNumber: Number(epOnly[1]) };
  }
  return {};
}

function parseKeyPairText(raw: string): { clearKeyId: string; clearKey: string; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { clearKeyId: '', clearKey: '' };

  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed?.keys) && parsed.keys.length > 0) {
        const first = parsed.keys[0];
        const kidRes = normalizeClearKeyHex(String(first.kid || ''));
        const keyRes = normalizeClearKeyHex(String(first.k || first.key || ''));
        if ('error' in kidRes) return { clearKeyId: '', clearKey: '', error: kidRes.error };
        if ('error' in keyRes) return { clearKeyId: '', clearKey: '', error: keyRes.error };
        return finalizeKeyPair(kidRes.hex, keyRes.hex);
      }
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const entries = Object.entries(parsed);
        if (entries.length > 0) {
          const [rawKid, rawKey] = entries[0];
          const kidRes = normalizeClearKeyHex(String(rawKid));
          const keyRes = normalizeClearKeyHex(String(rawKey));
          if ('error' in kidRes) return { clearKeyId: '', clearKey: '', error: kidRes.error };
          if ('error' in keyRes) return { clearKeyId: '', clearKey: '', error: keyRes.error };
          return finalizeKeyPair(kidRes.hex, keyRes.hex);
        }
      }
    } catch {
      return { clearKeyId: '', clearKey: '', error: 'Invalid ClearKey JSON block.' };
    }
  }

  const colonParts = trimmed.split(':').map(part => part.trim()).filter(Boolean);
  if (colonParts.length === 2) {
    const kidRes = normalizeClearKeyHex(colonParts[0]);
    const keyRes = normalizeClearKeyHex(colonParts[1]);
    if ('error' in kidRes) return { clearKeyId: '', clearKey: '', error: kidRes.error };
    if ('error' in keyRes) return { clearKeyId: '', clearKey: '', error: keyRes.error };
    return finalizeKeyPair(kidRes.hex, keyRes.hex);
  }

  const sepParts = trimmed.split(/[|,\s]+/).map(part => part.trim()).filter(Boolean);
  if (sepParts.length === 2) {
    const kidRes = normalizeClearKeyHex(sepParts[0]);
    const keyRes = normalizeClearKeyHex(sepParts[1]);
    if ('error' in kidRes) return { clearKeyId: '', clearKey: '', error: kidRes.error };
    if ('error' in keyRes) return { clearKeyId: '', clearKey: '', error: keyRes.error };
    return finalizeKeyPair(kidRes.hex, keyRes.hex);
  }

  return { clearKeyId: '', clearKey: '', error: 'Provide both KID and Key as KID:KEY.' };
}

function finalizeKeyPair(clearKeyId: string, clearKey: string, existingError?: string): { clearKeyId: string; clearKey: string; error?: string } {
  if (existingError) return { clearKeyId, clearKey, error: existingError };
  if ((clearKeyId && !clearKey) || (!clearKeyId && clearKey)) {
    return { clearKeyId, clearKey, error: 'Both ClearKey KID and Key are required together.' };
  }
  return { clearKeyId, clearKey };
}

function buildEntry(
  index: number,
  url: string,
  clearKeyId: string,
  clearKey: string,
  name: string,
  seasonNumber?: number,
  episodeNumber?: number,
  keyError?: string
): ParsedMpdEntry {
  const urlError = validateHttpsUrl(url);
  const finalized = finalizeKeyPair(clearKeyId, clearKey, keyError);
  const error = urlError || finalized.error;
  return {
    index,
    name: name.trim() || `DASH MPD ${index}`,
    url: url.trim(),
    clearKeyId: finalized.clearKeyId,
    clearKey: finalized.clearKey,
    ...(seasonNumber !== undefined ? { seasonNumber } : {}),
    ...(episodeNumber !== undefined ? { episodeNumber } : {}),
    ...(error ? { error } : {})
  };
}

function tryParseJsonImport(raw: string, options: MpdImportOptions): ParsedMpdEntry[] | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') && !trimmed.startsWith('{')) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }

  const list = Array.isArray(parsed)
    ? parsed
    : (parsed && typeof parsed === 'object'
      ? (Array.isArray((parsed as any).items) ? (parsed as any).items
        : Array.isArray((parsed as any).sources) ? (parsed as any).sources
        : Array.isArray((parsed as any).episodes) ? (parsed as any).episodes
        : [parsed])
      : []);

  const defaultName = options.defaultName?.trim() || 'DASH MPD';
  return list.map((rawItem: any, idx: number) => {
    const index = idx + 1;
    const item = rawItem && typeof rawItem === 'object' ? rawItem : {};
    const url = String(
      item.url || item.mpd || item.mpdUrl || item.manifestUrl || item.embedUrl || item.src || item.streamUrl || ''
    ).trim();
    const name = String(item.name || item.serverName || item.label || item.title || defaultName).trim();
    const season = item.seasonNumber ?? item.season;
    const episode = item.episodeNumber ?? item.episode;
    const seasonNumber = Number.isFinite(Number(season)) && Number(season) > 0 ? Number(season) : options.defaultSeasonNumber;
    const episodeNumber = Number.isFinite(Number(episode)) && Number(episode) > 0 ? Number(episode) : undefined;

    let kidRaw = String(item.clearKeyId || item.kid || item.keyId || item.drmKeyId || '').trim();
    let keyRaw = String(item.clearKey || item.key || item.drmKey || item.k || '').trim();
    let keyError: string | undefined;

    if (!kidRaw && !keyRaw) {
      const combined = item.kidKey || item.keyPair || item.clearkey || item.clearKeys || item.keys;
      if (typeof combined === 'string') {
        const res = parseKeyPairText(combined);
        kidRaw = res.clearKeyId;
        keyRaw = res.clearKey;
        keyError = res.error;
      } else if (Array.isArray(combined) && combined.length > 0) {
        const first = combined[0];
        const kidRes = normalizeClearKeyHex(String(first?.kid || ''));
        const keyRes = normalizeClearKeyHex(String(first?.k || first?.key || ''));
        if ('error' in kidRes) keyError = kidRes.error;
        else if ('error' in keyRes) keyError = keyRes.error;
        else {
          kidRaw = kidRes.hex;
          keyRaw = keyRes.hex;
        }
      } else if (combined && typeof combined === 'object') {
        const entries = Object.entries(combined);
        if (entries.length > 0) {
          kidRaw = String(entries[0][0]);
          keyRaw = String(entries[0][1]);
        }
      }
    }

    if (!keyError && (kidRaw || keyRaw)) {
      const kidRes = normalizeClearKeyHex(kidRaw);
      const keyRes = normalizeClearKeyHex(keyRaw);
      if ('error' in kidRes) keyError = kidRes.error;
      else if ('error' in keyRes) keyError = keyRes.error;
      else {
        kidRaw = kidRes.hex;
        keyRaw = keyRes.hex;
      }
    }

    return buildEntry(index, url, kidRaw, keyRaw, name, seasonNumber, episodeNumber, keyError);
  });
}

/**
 * Parses smart combined input supporting JSON, M3U/#KODIPROP, delimited lines
 * (S01E01 | url | kid:key, url | kid | key, url | kid:key), and adjacent URL + key lines.
 */
export function parseMpdAndKeyInput(input: string, options: MpdImportOptions = {}): ParsedMpdEntry[] {
  const jsonEntries = tryParseJsonImport(input, options);
  if (jsonEntries) return jsonEntries;

  const defaultName = options.defaultName?.trim() || 'DASH MPD';
  const lines = input.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const results: ParsedMpdEntry[] = [];

  let pendingKodiKey: { clearKeyId: string; clearKey: string; error?: string } | null = null;
  let pendingName: string | null = null;
  let pendingEpisode: { seasonNumber?: number; episodeNumber?: number } = {};

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];

    if (/^#EXTM3U/i.test(line)) continue;

    if (/^#EXTINF:/i.test(line)) {
      const titlePart = line.split(',').slice(1).join(',').trim();
      if (titlePart) {
        const marker = parseEpisodeMarker(titlePart);
        if (marker.episodeNumber !== undefined) {
          pendingEpisode = marker;
        } else {
          pendingName = titlePart;
        }
      }
      continue;
    }

    if (/^#KODIPROP:/i.test(line)) {
      const match = line.match(/license_key\s*=\s*(.+)$/i);
      if (match) {
        pendingKodiKey = parseKeyPairText(match[1]);
      }
      continue;
    }

    if (line.startsWith('#')) continue;

    // Split delimited line by |, tab, comma, or semicolon; fallback to whitespace if URL + key are space-separated
    let tokens = line.includes('|')
      ? line.split('|')
      : line.includes('\t')
      ? line.split('\t')
      : line.includes(';')
      ? line.split(';')
      : line.includes(',')
      ? line.split(',')
      : line.split(/\s+/);
    tokens = tokens.map(t => t.trim()).filter(Boolean);

    const urlIdx = tokens.findIndex(t => /^https?:\/\//i.test(t));

    // If the line itself has no URL, check if it's a standalone key pair for the previously added URL
    if (urlIdx === -1) {
      const maybeKey = parseKeyPairText(line);
      if (!maybeKey.error && (maybeKey.clearKeyId || maybeKey.clearKey) && results.length > 0 && !results[results.length - 1].clearKeyId) {
        const last = results[results.length - 1];
        const updated = buildEntry(
          last.index,
          last.url,
          maybeKey.clearKeyId,
          maybeKey.clearKey,
          last.name,
          last.seasonNumber,
          last.episodeNumber,
          maybeKey.error
        );
        results[results.length - 1] = updated;
        continue;
      }
      const marker = parseEpisodeMarker(line);
      if (marker.episodeNumber !== undefined) {
        pendingEpisode = marker;
        continue;
      }
      results.push(buildEntry(results.length + 1, line, '', '', defaultName, options.defaultSeasonNumber));
      continue;
    }

    const url = tokens[urlIdx];
    const beforeTokens = tokens.slice(0, urlIdx);
    const afterTokens = tokens.slice(urlIdx + 1);

    let seasonNumber = pendingEpisode.seasonNumber ?? options.defaultSeasonNumber;
    let episodeNumber = pendingEpisode.episodeNumber;
    let name = pendingName || defaultName;

    for (const token of beforeTokens) {
      const marker = parseEpisodeMarker(token);
      if (marker.episodeNumber !== undefined) {
        if (marker.seasonNumber !== undefined) seasonNumber = marker.seasonNumber;
        episodeNumber = marker.episodeNumber;
      } else {
        name = token;
      }
    }

    let clearKeyId = '';
    let clearKey = '';
    let keyError: string | undefined;

    if (afterTokens.length === 1) {
      const parsed = parseKeyPairText(afterTokens[0]);
      clearKeyId = parsed.clearKeyId;
      clearKey = parsed.clearKey;
      keyError = parsed.error;
    } else if (afterTokens.length >= 2) {
      const kidRes = normalizeClearKeyHex(afterTokens[0]);
      const keyRes = normalizeClearKeyHex(afterTokens[1]);
      if ('error' in kidRes) keyError = kidRes.error;
      else if ('error' in keyRes) keyError = keyRes.error;
      else {
        clearKeyId = kidRes.hex;
        clearKey = keyRes.hex;
      }
    } else if (pendingKodiKey) {
      clearKeyId = pendingKodiKey.clearKeyId;
      clearKey = pendingKodiKey.clearKey;
      keyError = pendingKodiKey.error;
    }

    results.push(buildEntry(results.length + 1, url, clearKeyId, clearKey, name, seasonNumber, episodeNumber, keyError));
    pendingKodiKey = null;
    pendingName = null;
    pendingEpisode = {};
  }

  return results;
}

/**
 * Pairs two separate lists (MPD URLs on one side, KID:KEY pairs on the other)
 * line by line.
 */
export function parsePairedMpdAndKeys(
  urlsInput: string,
  keysInput: string,
  options: MpdImportOptions = {}
): ParsedMpdEntry[] {
  const defaultName = options.defaultName?.trim() || 'DASH MPD';
  const urlLines = urlsInput.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const keyLines = keysInput.split(/\r?\n/).map(line => line.trim()).filter(Boolean);

  return urlLines.map((urlLine, idx) => {
    const keyLine = keyLines[idx] || '';
    const parsedKey = keyLine ? parseKeyPairText(keyLine) : { clearKeyId: '', clearKey: '' };
    return buildEntry(
      idx + 1,
      urlLine,
      parsedKey.clearKeyId,
      parsedKey.clearKey,
      defaultName,
      options.defaultSeasonNumber,
      undefined,
      parsedKey.error
    );
  });
}

export function entryToStreamingServer(
  entry: ParsedMpdEntry,
  options: { idPrefix?: string; quality?: string; isDefault?: boolean; isActive?: boolean } = {}
): StreamingServer {
  const prefix = options.idPrefix || 'mpd';
  return {
    id: `${prefix}-${Date.now()}-${entry.index}-${Math.random().toString(36).slice(2, 6)}`,
    name: entry.name,
    quality: options.quality || '1080p HD',
    speed: 'Fast',
    embedUrl: entry.url,
    sourceType: 'dash',
    isDefault: options.isDefault ?? false,
    isActive: options.isActive ?? true,
    ...(entry.clearKeyId && entry.clearKey
      ? { clearKeyId: entry.clearKeyId, clearKey: entry.clearKey }
      : {})
  };
}

export function applyEntriesToSources(
  existingSources: StreamingServer[],
  entries: ParsedMpdEntry[],
  options: { replace: boolean; makeDefault: boolean; quality: string; idPrefix?: string }
): StreamingServer[] {
  const imported = entries.map((entry, idx) =>
    entryToStreamingServer(entry, {
      idPrefix: options.idPrefix || 'source',
      quality: options.quality,
      isDefault: options.makeDefault && idx === 0,
      isActive: true
    })
  );

  if (options.replace) {
    if (imported.length > 0 && !imported.some(s => s.isDefault)) {
      imported[0].isDefault = true;
    }
    return imported;
  }

  const base = options.makeDefault
    ? existingSources.map(source => ({ ...source, isDefault: false }))
    : existingSources.map(source => ({ ...source }));
  const merged = [...base, ...imported];
  if (merged.length > 0 && !merged.some(s => s.isDefault)) {
    merged[0].isDefault = true;
  }
  return merged;
}

export function applyEntriesToSeasons(
  existingSeasons: Season[],
  entries: ParsedMpdEntry[],
  options: { defaultSeasonNumber: number; replace: boolean; makeDefault: boolean; quality: string }
): { seasons: Season[]; updatedEpisodes: number; importedCount: number } {
  const seasonsCopy: Season[] = existingSeasons.map(season => ({
    ...season,
    episodes: season.episodes.map(episode => ({
      ...episode,
      videoSources: (episode.videoSources || []).map(source => ({ ...source }))
    }))
  }));

  const grouped = new Map<string, { seasonNumber: number; episodeNumber: number; entries: ParsedMpdEntry[] }>();
  for (const entry of entries) {
    const seasonNumber = entry.seasonNumber ?? options.defaultSeasonNumber;
    const episodeNumber = entry.episodeNumber ?? 1;
    const key = `${seasonNumber}:${episodeNumber}`;
    const bucket = grouped.get(key) || { seasonNumber, episodeNumber, entries: [] };
    bucket.entries.push(entry);
    grouped.set(key, bucket);
  }

  let updatedEpisodes = 0;
  let importedCount = 0;

  for (const bucket of grouped.values()) {
    let season = seasonsCopy.find(item => item.seasonNumber === bucket.seasonNumber);
    if (!season) {
      season = {
        seasonNumber: bucket.seasonNumber,
        title: `Season ${bucket.seasonNumber}`,
        episodes: []
      };
      seasonsCopy.push(season);
    }

    let episode = season.episodes.find(item => item.episodeNumber === bucket.episodeNumber);
    if (!episode) {
      episode = {
        id: `manual-s${bucket.seasonNumber}-e${bucket.episodeNumber}`,
        seasonNumber: bucket.seasonNumber,
        episodeNumber: bucket.episodeNumber,
        title: `Episode ${bucket.episodeNumber}`,
        duration: '',
        thumbnail: '',
        videoSources: []
      };
      season.episodes.push(episode);
    }

    episode.videoSources = applyEntriesToSources(episode.videoSources || [], bucket.entries, {
      replace: options.replace,
      makeDefault: options.makeDefault,
      quality: options.quality,
      idPrefix: 'ep-src'
    });
    updatedEpisodes += 1;
    importedCount += bucket.entries.length;
  }

  seasonsCopy.sort((a, b) => a.seasonNumber - b.seasonNumber);
  for (const season of seasonsCopy) {
    season.episodes.sort((a, b) => a.episodeNumber - b.episodeNumber);
  }

  return { seasons: seasonsCopy, updatedEpisodes, importedCount };
}
