import React, { useMemo, useState } from 'react';
import { KeyRound, Search, Film, Tv, ExternalLink, CheckCircle2 } from 'lucide-react';
import { Movie } from '../../types/movie';
import { MpdKeyImporterPanel } from './MpdKeyImporterPanel';
import {
  ParsedMpdEntry,
  applyEntriesToSeasons,
  applyEntriesToSources
} from '../../services/mpdKeyImporter';

interface MpdKeyImporterTabProps {
  movies: Movie[];
  onUpdateMovie: (id: string, movie: Partial<Movie>) => Promise<void>;
  onPreviewMovie: (id: string) => void;
  showToast: (msg: string) => void;
}

export const MpdKeyImporterTab: React.FC<MpdKeyImporterTabProps> = ({
  movies,
  onUpdateMovie,
  onPreviewMovie,
  showToast
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [filterType, setFilterType] = useState<'all' | 'movie' | 'tv'>('all');
  const [selectedMovieId, setSelectedMovieId] = useState<string>(movies[0]?.id || '');
  const [tvTarget, setTvTarget] = useState<'episodes' | 'series'>('episodes');
  const [isSaving, setIsSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const filteredMovies = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return movies.filter(movie => {
      if (filterType !== 'all' && movie.type !== filterType) return false;
      if (q && !movie.title.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [movies, filterType, searchQuery]);

  const selectedMovie = useMemo(
    () => movies.find(movie => movie.id === selectedMovieId) || filteredMovies[0] || null,
    [movies, selectedMovieId, filteredMovies]
  );

  const handleApplyMovieSources = async (
    entries: ParsedMpdEntry[],
    opts: { replace: boolean; makeDefault: boolean; quality: string }
  ) => {
    if (!selectedMovie || isSaving) return;
    setIsSaving(true);
    setStatusMessage(null);
    setErrorMessage(null);
    try {
      const updatedSources = applyEntriesToSources(selectedMovie.videoSources || [], entries, opts);
      await onUpdateMovie(selectedMovie.id, { videoSources: updatedSources });
      const msg = `Imported ${entries.length} MPD ${entries.length === 1 ? 'source' : 'sources'} into "${selectedMovie.title}".`;
      setStatusMessage(msg);
      showToast(msg);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Failed to save imported MPD sources.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleApplyEpisodeSources = async (
    entries: ParsedMpdEntry[],
    opts: {
      defaultSeasonNumber: number;
      startEpisodeNumber: number;
      replace: boolean;
      makeDefault: boolean;
      quality: string;
    }
  ) => {
    if (!selectedMovie || isSaving) return;
    setIsSaving(true);
    setStatusMessage(null);
    setErrorMessage(null);
    try {
      const { seasons: updatedSeasons, updatedEpisodes, importedCount } = applyEntriesToSeasons(
        selectedMovie.seasons || [],
        entries,
        opts
      );
      await onUpdateMovie(selectedMovie.id, { seasons: updatedSeasons });
      const msg = `Imported ${importedCount} MPD ${importedCount === 1 ? 'source' : 'sources'} across ${updatedEpisodes} ${updatedEpisodes === 1 ? 'episode' : 'episodes'} of "${selectedMovie.title}".`;
      setStatusMessage(msg);
      showToast(msg);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Failed to save imported episode MPD sources.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-[#242832] border border-[#2e3442] rounded-3xl p-6 sm:p-8 shadow-xl space-y-2">
        <h3 className="text-xl font-bold text-white flex items-center gap-2">
          <KeyRound className="w-5 h-5 text-[#db6937]" />
          <span>MPD &amp; ClearKey Importer</span>
        </h3>
        <p className="text-xs text-[#b2b1ad] leading-relaxed">
          Bulk-import MPEG-DASH (<code className="text-[#e9ecef]">.mpd</code>) manifest URLs and ClearKey <code className="text-[#e9ecef]">KID:KEY</code> pairs into any movie or TV series episodes in your catalog. Supports delimited lines, JSON, M3U <code className="text-[#e9ecef]">#KODIPROP</code>, UUIDs, and Base64URL keys.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,340px)_minmax(0,1fr)] gap-6 items-start">
        {/* Left: Target Title Picker */}
        <div className="bg-[#242832] border border-[#2e3442] rounded-3xl p-4 shadow-xl space-y-3">
          <div className="space-y-2">
            <label className="block text-xs font-semibold text-white">1. Select Catalog Title</label>
            <div className="relative">
              <input
                type="search"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                placeholder="Search movies or series..."
                className="w-full rounded-xl bg-[#1a1c23] border border-[#3e4555] pl-8 pr-3 py-2 text-xs text-white placeholder:text-[#858b98] focus:outline-none focus:border-[#4f83d3]"
              />
              <Search className="w-3.5 h-3.5 text-[#858b98] absolute left-2.5 top-2.5" />
            </div>
            <div className="flex gap-1.5 text-[11px]">
              {(['all', 'movie', 'tv'] as const).map(kind => (
                <button
                  key={kind}
                  type="button"
                  onClick={() => setFilterType(kind)}
                  className={`flex-1 py-1.5 rounded-lg font-medium capitalize transition-colors cursor-pointer ${
                    filterType === kind
                      ? 'bg-[#4f83d3] text-white'
                      : 'bg-[#1a1c23] text-[#b2b1ad] hover:text-white'
                  }`}
                >
                  {kind === 'all' ? 'All' : kind === 'movie' ? 'Movies' : 'TV Series'}
                </button>
              ))}
            </div>
          </div>

          <div className="max-h-[460px] overflow-y-auto space-y-1.5 pr-1">
            {filteredMovies.map(movie => {
              const isSelected = selectedMovie?.id === movie.id;
              return (
                <button
                  key={movie.id}
                  type="button"
                  onClick={() => {
                    setSelectedMovieId(movie.id);
                    setStatusMessage(null);
                    setErrorMessage(null);
                  }}
                  className={`w-full flex items-center gap-3 p-2 rounded-xl text-left border transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-[#4f83d3]/15 border-[#4f83d3] text-white'
                      : 'bg-[#1a1c23] border-[#2e3442] text-[#b2b1ad] hover:text-white hover:bg-[#292d38]'
                  }`}
                >
                  <img
                    src={movie.posterUrl}
                    alt=""
                    referrerPolicy="no-referrer"
                    className="w-9 h-12 rounded-lg object-cover shrink-0 bg-[#242832]"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-semibold text-white truncate">{movie.title}</div>
                    <div className="text-[10px] text-[#858b98] flex items-center gap-1.5 mt-0.5">
                      {movie.type === 'tv' ? <Tv className="w-3 h-3 text-[#4f83d3]" /> : <Film className="w-3 h-3 text-[#db6937]" />}
                      <span>{movie.type === 'tv' ? 'TV Series' : 'Movie'}</span>
                      <span>·</span>
                      <span>{movie.year}</span>
                    </div>
                  </div>
                </button>
              );
            })}
            {filteredMovies.length === 0 && (
              <p className="py-8 text-center text-xs text-[#858b98]">
                No matching titles in catalog.
              </p>
            )}
          </div>
        </div>

        {/* Right: Importer Workspace */}
        <div className="bg-[#242832] border border-[#2e3442] rounded-3xl p-5 sm:p-6 shadow-xl space-y-4">
          {selectedMovie ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#2e3442]">
                <div className="flex items-center gap-3 min-w-0">
                  <img
                    src={selectedMovie.posterUrl}
                    alt={selectedMovie.title}
                    referrerPolicy="no-referrer"
                    className="w-11 h-16 rounded-xl object-cover shrink-0 bg-[#1a1c23]"
                  />
                  <div className="min-w-0">
                    <h4 className="text-base font-bold text-white truncate">{selectedMovie.title}</h4>
                    <div className="text-[11px] text-[#b2b1ad] mt-0.5">
                      {selectedMovie.type === 'tv'
                        ? `${selectedMovie.seasons?.length || 0} seasons · ${(selectedMovie.seasons || []).reduce((acc, s) => acc + s.episodes.length, 0)} episodes · ${selectedMovie.videoSources?.length || 0} series sources`
                        : `${selectedMovie.videoSources?.length || 0} configured playback sources`}
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => onPreviewMovie(selectedMovie.id)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#1a1c23] hover:bg-[#343b4a] border border-[#3e4555] text-xs text-[#e9ecef] cursor-pointer"
                >
                  <ExternalLink className="w-3.5 h-3.5 text-[#4f83d3]" />
                  <span>Preview</span>
                </button>
              </div>

              {selectedMovie.type === 'tv' && (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="text-[#b2b1ad] font-medium">Import target:</span>
                  <button
                    type="button"
                    onClick={() => setTvTarget('episodes')}
                    className={`px-3 py-1.5 rounded-xl font-semibold transition-colors cursor-pointer ${
                      tvTarget === 'episodes'
                        ? 'bg-[#db6937] text-white'
                        : 'bg-[#1a1c23] text-[#b2b1ad] hover:text-white'
                    }`}
                  >
                    TV Episodes
                  </button>
                  <button
                    type="button"
                    onClick={() => setTvTarget('series')}
                    className={`px-3 py-1.5 rounded-xl font-semibold transition-colors cursor-pointer ${
                      tvTarget === 'series'
                        ? 'bg-[#db6937] text-white'
                        : 'bg-[#1a1c23] text-[#b2b1ad] hover:text-white'
                    }`}
                  >
                    Series Playback Sources
                  </button>
                </div>
              )}

              {statusMessage && (
                <div role="status" className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-200 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>{statusMessage}</span>
                </div>
              )}

              {errorMessage && (
                <div role="alert" className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
                  {errorMessage}
                </div>
              )}

              {selectedMovie.type === 'tv' && tvTarget === 'episodes' ? (
                <MpdKeyImporterPanel
                  key={`${selectedMovie.id}-episodes`}
                  mode="episodes"
                  seasons={selectedMovie.seasons || []}
                  submitLabel={isSaving ? 'Saving…' : undefined}
                  onApplyEpisodes={handleApplyEpisodeSources}
                />
              ) : (
                <MpdKeyImporterPanel
                  key={`${selectedMovie.id}-sources`}
                  mode="sources"
                  submitLabel={isSaving ? 'Saving…' : undefined}
                  onApplySources={handleApplyMovieSources}
                />
              )}
            </>
          ) : (
            <p className="py-12 text-center text-xs text-[#b2b1ad]">
              Add or import a movie or TV series first in Media Catalog or TMDB Importer.
            </p>
          )}
        </div>
      </div>
    </div>
  );
};
