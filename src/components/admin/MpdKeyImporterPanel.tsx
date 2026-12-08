import React, { useMemo, useState } from 'react';
import { Upload, CheckCircle2, AlertCircle, KeyRound, FileCode2, Trash2 } from 'lucide-react';
import { Season } from '../../types/movie';
import {
  ParsedMpdEntry,
  parseMpdAndKeyInput,
  parsePairedMpdAndKeys
} from '../../services/mpdKeyImporter';

interface MpdKeyImporterPanelProps {
  mode: 'sources' | 'episodes';
  seasons?: Season[];
  onApplySources?: (
    entries: ParsedMpdEntry[],
    options: { replace: boolean; makeDefault: boolean; quality: string }
  ) => void;
  onApplyEpisodes?: (
    entries: ParsedMpdEntry[],
    options: {
      defaultSeasonNumber: number;
      startEpisodeNumber: number;
      replace: boolean;
      makeDefault: boolean;
      quality: string;
    }
  ) => void;
  onClose?: () => void;
  submitLabel?: string;
}

export const MpdKeyImporterPanel: React.FC<MpdKeyImporterPanelProps> = ({
  mode,
  seasons = [],
  onApplySources,
  onApplyEpisodes,
  onClose,
  submitLabel
}) => {
  const [inputMode, setInputMode] = useState<'smart' | 'paired'>('smart');
  const [smartText, setSmartText] = useState('');
  const [urlsText, setUrlsText] = useState('');
  const [keysText, setKeysText] = useState('');
  const [sourceName, setSourceName] = useState('DASH MPD');
  const [quality, setQuality] = useState('1080p HD');
  const [replaceExisting, setReplaceExisting] = useState(false);
  const [makeDefault, setMakeDefault] = useState(true);
  const [targetSeason, setTargetSeason] = useState<number>(seasons[0]?.seasonNumber || 1);
  const [startEpisode, setStartEpisode] = useState<number>(1);

  const parsedEntries = useMemo(() => {
    const options = {
      defaultName: sourceName,
      defaultSeasonNumber: mode === 'episodes' ? targetSeason : undefined
    };
    const raw = inputMode === 'smart'
      ? (smartText.trim() ? parseMpdAndKeyInput(smartText, options) : [])
      : (urlsText.trim() ? parsePairedMpdAndKeys(urlsText, keysText, options) : []);

    if (mode !== 'episodes') return raw;

    let nextSequentialEpisode = Math.max(1, startEpisode || 1);
    return raw.map(entry => {
      if (entry.episodeNumber !== undefined) {
        return {
          ...entry,
          seasonNumber: entry.seasonNumber ?? targetSeason
        };
      }
      const assignedEpisode = nextSequentialEpisode;
      nextSequentialEpisode += 1;
      return {
        ...entry,
        seasonNumber: entry.seasonNumber ?? targetSeason,
        episodeNumber: assignedEpisode
      };
    });
  }, [inputMode, smartText, urlsText, keysText, sourceName, mode, targetSeason, startEpisode]);

  const validEntries = parsedEntries.filter(entry => !entry.error);
  const errorCount = parsedEntries.length - validEntries.length;

  const handleFileUpload = async (file: File | undefined) => {
    if (!file) return;
    const text = await file.text();
    setInputMode('smart');
    setSmartText(text);
  };

  const handleApply = () => {
    if (!validEntries.length) return;
    if (mode === 'sources' && onApplySources) {
      onApplySources(validEntries, { replace: replaceExisting, makeDefault, quality });
    } else if (mode === 'episodes' && onApplyEpisodes) {
      onApplyEpisodes(validEntries, {
        defaultSeasonNumber: targetSeason,
        startEpisodeNumber: Math.max(1, startEpisode || 1),
        replace: replaceExisting,
        makeDefault,
        quality
      });
    }
  };

  return (
    <div className="rounded-xl border border-[#4f83d3]/40 bg-[#14171f] p-3.5 space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <KeyRound className="w-4 h-4 text-[#db6937]" />
          <span className="font-semibold text-white">
            {mode === 'episodes' ? 'Bulk Import Episode MPD & ClearKeys' : 'Import MPD & ClearKeys'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setInputMode('smart')}
            className={`px-2.5 py-1 rounded-lg font-medium transition-colors cursor-pointer ${
              inputMode === 'smart' ? 'bg-[#4f83d3] text-white' : 'bg-[#242832] text-[#b2b1ad] hover:text-white'
            }`}
          >
            Smart Paste
          </button>
          <button
            type="button"
            onClick={() => setInputMode('paired')}
            className={`px-2.5 py-1 rounded-lg font-medium transition-colors cursor-pointer ${
              inputMode === 'paired' ? 'bg-[#4f83d3] text-white' : 'bg-[#242832] text-[#b2b1ad] hover:text-white'
            }`}
          >
            Separate MPD &amp; Keys
          </button>
          <label className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#242832] hover:bg-[#343b4a] text-[#e9ecef] cursor-pointer">
            <Upload className="w-3.5 h-3.5 text-[#4f83d3]" />
            <span>Load File</span>
            <input
              type="file"
              accept=".txt,.json,.m3u,.m3u8,.csv"
              className="hidden"
              onChange={e => {
                void handleFileUpload(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
          </label>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="px-2 py-1 rounded-lg text-[#b2b1ad] hover:text-white cursor-pointer"
            >
              Close
            </button>
          )}
        </div>
      </div>

      {/* Options */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
        <div>
          <label className="block text-[10px] text-[#b2b1ad] mb-1">Source Name</label>
          <input
            type="text"
            value={sourceName}
            onChange={e => setSourceName(e.target.value)}
            placeholder="DASH MPD"
            className="w-full rounded-lg bg-[#242832] border border-[#343b4a] px-2.5 py-1.5 text-white"
          />
        </div>
        <div>
          <label className="block text-[10px] text-[#b2b1ad] mb-1">Quality</label>
          <select
            value={quality}
            onChange={e => setQuality(e.target.value)}
            className="w-full rounded-lg bg-[#242832] border border-[#343b4a] px-2.5 py-1.5 text-white"
          >
            <option value="4K">4K</option>
            <option value="1080p HD">1080p HD</option>
            <option value="720p HD">720p HD</option>
            <option value="HD">HD</option>
          </select>
        </div>

        {mode === 'episodes' && (
          <>
            <div>
              <label className="block text-[10px] text-[#b2b1ad] mb-1">Default Season</label>
              {seasons.length > 0 ? (
                <select
                  value={targetSeason}
                  onChange={e => setTargetSeason(Number(e.target.value))}
                  className="w-full rounded-lg bg-[#242832] border border-[#343b4a] px-2.5 py-1.5 text-white"
                >
                  {seasons.map(s => (
                    <option key={s.seasonNumber} value={s.seasonNumber}>
                      Season {s.seasonNumber} ({s.episodes.length} eps)
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="number"
                  min={1}
                  value={targetSeason}
                  onChange={e => setTargetSeason(Math.max(1, Number(e.target.value) || 1))}
                  className="w-full rounded-lg bg-[#242832] border border-[#343b4a] px-2.5 py-1.5 text-white"
                />
              )}
            </div>
            <div>
              <label className="block text-[10px] text-[#b2b1ad] mb-1">Start Episode # (for untagged lines)</label>
              <input
                type="number"
                min={1}
                value={startEpisode}
                onChange={e => setStartEpisode(Math.max(1, Number(e.target.value) || 1))}
                className="w-full rounded-lg bg-[#242832] border border-[#343b4a] px-2.5 py-1.5 text-white"
              />
            </div>
          </>
        )}
      </div>

      {/* Input Area */}
      {inputMode === 'smart' ? (
        <div className="space-y-1.5">
          <textarea
            rows={5}
            value={smartText}
            onChange={e => setSmartText(e.target.value)}
            spellCheck={false}
            placeholder={mode === 'episodes'
              ? 'Paste one per line, JSON, or #KODIPROP M3U:\nS01E01 | https://cdn.example.com/ep1/manifest.mpd | 0123456789abcdef0123456789abcdef:fedcba9876543210fedcba9876543210\nhttps://cdn.example.com/ep2/manifest.mpd | kid:key'
              : 'Paste MPD + ClearKey (line, JSON, or #KODIPROP M3U):\nhttps://cdn.example.com/movie/manifest.mpd | 0123456789abcdef0123456789abcdef:fedcba9876543210fedcba9876543210\nServer 2 | https://cdn.example.com/alt/manifest.mpd | kid | key'}
            className="w-full rounded-lg bg-[#242832] border border-[#343b4a] p-2.5 font-mono text-[11px] text-white placeholder:text-[#6f7785] focus:outline-none focus:border-[#4f83d3]"
          />
          <p className="text-[10px] text-[#858b98] flex items-center gap-1.5">
            <FileCode2 className="w-3.5 h-3.5 shrink-0 text-[#4f83d3]" />
            <span>
              Supports <code className="text-[#d0d4dc]">url | kid:key</code>, <code className="text-[#d0d4dc]">S01E01 | url | kid | key</code>, JSON, M3U <code className="text-[#d0d4dc]">#KODIPROP</code>, hex, UUID, and Base64URL ClearKeys.
            </span>
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          <div>
            <label className="block text-[10px] text-[#b2b1ad] mb-1">MPD URLs (one per line)</label>
            <textarea
              rows={5}
              value={urlsText}
              onChange={e => setUrlsText(e.target.value)}
              spellCheck={false}
              placeholder={'https://cdn.example.com/1/manifest.mpd\nhttps://cdn.example.com/2/manifest.mpd'}
              className="w-full rounded-lg bg-[#242832] border border-[#343b4a] p-2.5 font-mono text-[11px] text-white placeholder:text-[#6f7785] focus:outline-none focus:border-[#4f83d3]"
            />
          </div>
          <div>
            <label className="block text-[10px] text-[#b2b1ad] mb-1">ClearKeys (KID:KEY per line, optional)</label>
            <textarea
              rows={5}
              value={keysText}
              onChange={e => setKeysText(e.target.value)}
              spellCheck={false}
              placeholder={'0123456789abcdef0123456789abcdef:fedcba9876543210fedcba9876543210\nkid2:key2'}
              className="w-full rounded-lg bg-[#242832] border border-[#343b4a] p-2.5 font-mono text-[11px] text-white placeholder:text-[#6f7785] focus:outline-none focus:border-[#4f83d3]"
            />
          </div>
        </div>
      )}

      {/* Behavior Flags */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <div className="flex flex-wrap items-center gap-4 text-[11px] text-[#e9ecef]">
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={replaceExisting}
              onChange={e => setReplaceExisting(e.target.checked)}
              className="accent-[#db6937]"
            />
            <span>Replace existing {mode === 'episodes' ? 'episode sources' : 'sources'}</span>
          </label>
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={makeDefault}
              onChange={e => setMakeDefault(e.target.checked)}
              className="accent-[#4f83d3]"
            />
            <span>Set as default source</span>
          </label>
        </div>

        {(smartText || urlsText || keysText) && (
          <button
            type="button"
            onClick={() => {
              setSmartText('');
              setUrlsText('');
              setKeysText('');
            }}
            className="inline-flex items-center gap-1 text-[11px] text-rose-300 hover:text-rose-200 cursor-pointer"
          >
            <Trash2 className="w-3 h-3" />
            <span>Clear input</span>
          </button>
        )}
      </div>

      {/* Parsed Preview */}
      {parsedEntries.length > 0 && (
        <div className="rounded-lg border border-[#2e3442] bg-[#1a1c23] overflow-hidden">
          <div className="flex items-center justify-between px-3 py-2 border-b border-[#2e3442] text-[11px]">
            <span className="font-semibold text-white">
              Preview ({validEntries.length} valid{errorCount ? `, ${errorCount} invalid` : ''})
            </span>
          </div>
          <div className="max-h-48 overflow-y-auto divide-y divide-[#252a36]">
            {parsedEntries.map(entry => (
              <div key={entry.index} className="px-3 py-2 flex items-start gap-2.5 text-[11px]">
                {entry.error ? (
                  <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0 mt-0.5" />
                ) : (
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                )}
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    {mode === 'episodes' && (
                      <span className="rounded bg-[#db6937]/20 text-[#db6937] px-1.5 py-0.2 font-bold text-[10px]">
                        S{entry.seasonNumber} E{entry.episodeNumber}
                      </span>
                    )}
                    <span className="font-semibold text-white">{entry.name}</span>
                    {entry.clearKeyId ? (
                      <span className="rounded bg-emerald-500/15 text-emerald-300 px-1.5 py-0.2 text-[10px]">
                        ClearKey
                      </span>
                    ) : !entry.error ? (
                      <span className="rounded bg-[#242832] text-[#b2b1ad] px-1.5 py-0.2 text-[10px]">
                        No Key
                      </span>
                    ) : null}
                  </div>
                  <div className="truncate font-mono text-[10px] text-[#b2b1ad]">{entry.url || '—'}</div>
                  {entry.clearKeyId && (
                    <div className="truncate font-mono text-[10px] text-[#858b98]">
                      KID: {entry.clearKeyId} · Key: {entry.clearKey}
                    </div>
                  )}
                  {entry.error && <div className="text-[10px] text-rose-300">{entry.error}</div>}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="flex justify-end">
        <button
          type="button"
          onClick={handleApply}
          disabled={!validEntries.length}
          className="px-4 py-2 rounded-xl bg-gradient-flixer text-white font-semibold shadow hover:opacity-95 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
        >
          {submitLabel || `Import ${validEntries.length} MPD ${validEntries.length === 1 ? 'source' : 'sources'}`}
        </button>
      </div>
    </div>
  );
};
