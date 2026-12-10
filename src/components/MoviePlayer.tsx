import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import 'shaka-player/dist/controls.css';
import {
  Play,
  Pause,
  Lightbulb,
  Heart,
  Flag,
  Share2,
  Server,
  Check,
  Maximize,
  Volume2,
  VolumeX,
  SkipBack,
  SkipForward,
  RotateCw,
  RotateCcw,
  Settings,
  Captions,
  ChevronLeft,
  ShieldAlert,
  X,
  LoaderCircle
} from 'lucide-react';
import { Movie, StreamingServer } from '../types/movie';
import { useApp } from '../context/AppContext';
import { api } from '../services/api';

interface MoviePlayerProps {
  movie: Movie;
  activeEpisodeTitle?: string;
  activeSeasonNumber?: number;
  activeEpisodeNumber?: number;
  onNextEpisode?: () => void;
  onPrevEpisode?: () => void;
  hasNextEpisode?: boolean;
  hasPrevEpisode?: boolean;
}

const MPD_REQUEST_BLOCKED = 'MPD_REQUEST_BLOCKED';
// Keep empty by default so Shaka Player does not send browser-blocked or
// preflight-triggering custom headers directly to upstream CDNs.
const CUSTOM_STREAM_HEADERS: Record<string, string> = {};

interface NativeAudioTrack {
  id: string;
  label: string;
  language: string;
  enabled: boolean;
}

interface ShakaAudioTrack {
  active: boolean;
  language: string;
  label?: string | null;
  roles?: string[];
  channelsCount?: number;
  spatialAudio?: boolean;
}

interface AudioTrackPreference {
  language: string;
  label: string;
  role: string;
  channelCount: number;
  spatialAudio: boolean;
}

type AudioTrackOption =
  | { id: string; label: string; active: boolean; source: 'shaka'; track: ShakaAudioTrack }
  | { id: string; label: string; active: boolean; source: 'native'; track: NativeAudioTrack };

type NativeVideoElement = HTMLVideoElement & {
  audioTracks?: ArrayLike<NativeAudioTrack>;
};

function getAudioTrackLabel(track: { label?: string | null; language?: string | null }, index: number): string {
  const label = track.label?.trim();
  if (label) return label;
  const language = track.language?.trim();
  return language && language !== 'und' ? language.toUpperCase() : `Audio ${index + 1}`;
}

function loadAudioTrackPreference(): AudioTrackPreference | null {
  try {
    const saved = localStorage.getItem('myflixer_audio_track_preference');
    if (!saved) return null;
    const preference: unknown = JSON.parse(saved);
    if (!preference || typeof preference !== 'object' || !('language' in preference)
      || typeof preference.language !== 'string') return null;
    return {
      language: preference.language,
      label: 'label' in preference && typeof preference.label === 'string' ? preference.label : '',
      role: 'role' in preference && typeof preference.role === 'string' ? preference.role : '',
      channelCount: 'channelCount' in preference && typeof preference.channelCount === 'number'
        ? preference.channelCount
        : 0,
      spatialAudio: 'spatialAudio' in preference && preference.spatialAudio === true
    };
  } catch {
    return null;
  }
}

function loadQualityPreference(): string | null {
  try {
    const saved = localStorage.getItem('myflixer_quality_preference');
    return saved === 'Auto' || (saved && /^\d+p$/.test(saved)) ? saved : null;
  } catch {
    return null;
  }
}

function getAudioTrackPreference(track: ShakaAudioTrack | NativeAudioTrack): AudioTrackPreference {
  return {
    language: track.language || '',
    label: track.label?.trim() || '',
    role: 'roles' in track ? track.roles?.[0] || '' : '',
    channelCount: 'channelsCount' in track ? track.channelsCount || 0 : 0,
    spatialAudio: 'spatialAudio' in track ? track.spatialAudio === true : false
  };
}

function findPreferredAudioTrack<T extends { language: string; label?: string | null; roles?: string[] }>(
  tracks: T[],
  preference: AudioTrackPreference
): T | undefined {
  const normalize = (value: string) => value.trim().toLowerCase();
  const language = normalize(preference.language);
  const label = normalize(preference.label);
  const sameLanguage = (track: T) => language && normalize(track.language) === language;
  const sameLabel = (track: T) => label && normalize(track.label || '') === label;
  return tracks.find(track => sameLanguage(track) && sameLabel(track))
    || tracks.find(sameLabel)
    || (preference.role
      ? tracks.find(track => sameLanguage(track) && track.roles?.includes(preference.role))
      : undefined)
    || tracks.find(sameLanguage)
}

function toShakaAudioPreference(preference: AudioTrackPreference) {
  return {
    ...preference,
    codec: ''
  };
}

function getSafeRequestLabel(uri: unknown): string {
  if (typeof uri !== 'string') return 'unknown URL';
  try {
    const url = new URL(uri);
    if (url.origin === 'null') return 'non-network request';
    const extension = url.pathname.match(/\.[a-z0-9]{1,8}$/i)?.[0] || '';
    return `${url.origin}/…${extension}`;
  } catch {
    return 'unknown URL';
  }
}

function getNetworkErrorStatus(error: any): number | undefined {
  if (error?.code === 1001 && Number.isInteger(error.data?.[1])
    && error.data[1] >= 100 && error.data[1] <= 599) {
    return error.data[1];
  }
  if (Number.isInteger(error?.status) && error.status >= 100 && error.status <= 599) return error.status;
  return undefined;
}

function getNetworkErrorUri(error: any): string | undefined {
  if (error?.code === 1001 && typeof error.data?.[0] === 'string') return error.data[0];
  if (typeof error?.uri === 'string') return error.uri;
  if (typeof error?.originalUri === 'string') return error.originalUri;
  if (Array.isArray(error?.uris) && typeof error.uris[0] === 'string') return error.uris[0];
  if (Array.isArray(error?.data)) {
    for (const value of error.data) {
      if (value && typeof value === 'object') {
        const uri = getNetworkErrorUri(value);
        if (uri) return uri;
      }
    }
  }
  return undefined;
}

function getPlayerErrorMessage(error: unknown): string {
  if (typeof error === 'string' && error.trim()) return error;
  if (error && typeof error === 'object' && 'code' in error
    && (typeof error.code === 'number' || typeof error.code === 'string')
    && Number(error.code) === 6001) {
    return 'This browser cannot provide the ClearKey DRM configuration required by this DASH stream. Enable Encrypted Media Extensions (EME) or use a browser that supports ClearKey.';
  }
  if (error instanceof Error || (error && typeof error === 'object' && 'message' in error)) {
    if (typeof error.message === 'string' && error.message.trim()) return error.message;
  }
  if (error && typeof error === 'object' && 'code' in error
    && (typeof error.code === 'number' || typeof error.code === 'string')) {
    return `DASH playback failed (Shaka error ${error.code}).`;
  }
  return 'The browser could not initialize the streaming player.';
}

export const MoviePlayer: React.FC<MoviePlayerProps> = ({
  movie,
  activeEpisodeTitle,
  activeSeasonNumber,
  activeEpisodeNumber,
  onNextEpisode,
  onPrevEpisode,
  hasNextEpisode = false,
  hasPrevEpisode = false
}) => {
  const {
    cinemaMode,
    toggleCinemaMode,
    toggleFavorite,
    isFavorite,
    openModal,
    showToast,
    updateWatchProgress,
    watchHistory,
    currentUser,
    themeOptions,
    navigateTo
  } = useApp();

  const episodeSources = movie.type === 'tv'
    ? movie.seasons?.find(season => season.seasonNumber === activeSeasonNumber)?.episodes.find(episode => episode.episodeNumber === activeEpisodeNumber)?.videoSources || []
    : [];
  const isUsableSource = (source: StreamingServer) =>
    source.isActive !== false && source.hasUrl !== false && Boolean(source.id);
  const episodeTitleSources = episodeSources.filter(isUsableSource);
  const movieTitleSources = movie.videoSources.filter(isUsableSource);
  const titleSources = [...episodeTitleSources, ...movieTitleSources];
  const configuredSources: StreamingServer[] = themeOptions.streamingServers
    .filter(server => server.enabled)
    .sort((a, b) => a.priority - b.priority)
    .map(server => ({
      id: server.id,
      name: server.name,
      quality: server.quality,
      speed: '—',
      embedUrl: ''
    }));
  const uploadedMpdSources = titleSources
    .filter(source => source.sourceType === 'dash' || /\.mpd(?:$|[?#])/i.test(source.embedUrl))
    .filter((source, index, sources) =>
      sources.findIndex(candidate => candidate.id === source.id) === index
    );
  const customConfiguredSources = configuredSources.filter(server =>
    themeOptions.streamingServers.some(config =>
      config.id === server.id && config.serverType === 'custom'
    )
  );
  const defaultConfiguredSource = configuredSources.find(server => server.isDefault)
    || configuredSources.find(server => server.id === themeOptions.player.defaultServerId)
    || configuredSources[0];
  const availableServers = uploadedMpdSources.length
    ? uploadedMpdSources
    : customConfiguredSources.length
      ? customConfiguredSources
      : configuredSources;
  const preferredServer = uploadedMpdSources.find(server => server.isDefault)
    || uploadedMpdSources[0]
    || customConfiguredSources.find(server => server.isDefault)
    || customConfiguredSources.find(server => server.id === themeOptions.player.defaultServerId)
    || customConfiguredSources[0]
    || defaultConfiguredSource;

  const [isPlaying, setIsPlaying] = useState(false);
  const [selectedServerId, setSelectedServerId] = useState(preferredServer?.id || 'default');
  const selectedServer = availableServers.find(server => server.id === selectedServerId)
    || preferredServer
    || {
      id: 'default',
      name: 'Authorized server',
      quality: 'HD',
      speed: '—',
      embedUrl: ''
    };
  const [isCopied, setIsCopied] = useState(false);
  const [playbackUrl, setPlaybackUrl] = useState('');
  const [videoPaused, setVideoPaused] = useState(true);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [playbackTime, setPlaybackTime] = useState(0);
  const [playbackDuration, setPlaybackDuration] = useState(0);
  const [isMuted, setIsMuted] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [settingsView, setSettingsView] = useState<'main' | 'quality' | 'speed' | 'audio'>('main');
  const [qualityTracks, setQualityTracks] = useState<Array<{ id: number; height: number }>>([]);
  const [audioTracks, setAudioTracks] = useState<AudioTrackOption[]>([]);
  const [preferredAudioPreference, setPreferredAudioPreference] = useState(loadAudioTrackPreference);
  const preferredAudioPreferenceRef = useRef(preferredAudioPreference);
  preferredAudioPreferenceRef.current = preferredAudioPreference;
  const [qualityPreference, setQualityPreference] = useState(loadQualityPreference);
  const qualityPreferenceRef = useRef(qualityPreference);
  qualityPreferenceRef.current = qualityPreference;
  const [selectedQuality, setSelectedQuality] = useState<string>(
    qualityPreference || themeOptions.player.defaultQuality || 'Auto'
  );
  const [playbackRate, setPlaybackRate] = useState(1);
  const [hasCaptions, setHasCaptions] = useState(false);
  const [captionsEnabled, setCaptionsEnabled] = useState(false);
  const [authorizedSourceType, setAuthorizedSourceType] = useState<StreamingServer['sourceType']>();
  const [authorizedClearKey, setAuthorizedClearKey] = useState<{ id: string; key: string }>();
  const [authorizedHeaders, setAuthorizedHeaders] = useState<Record<string, string> | undefined>();
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [isAuthorizing, setIsAuthorizing] = useState(false);
  const lastDashFailureRef = useRef<string | null>(null);
  const dashRequestTypesRef = useRef<Map<string, string>>(new Map());
  const lastDashRequestRef = useRef<{ type: string; url: string } | null>(null);
  const playbackRequestRef = useRef(0);
  const playerRootRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const videoContainerRef = useRef<HTMLDivElement>(null);
  const shakaPlayerRef = useRef<any>(null);
  const controlsHideTimerRef = useRef<number | null>(null);
  const lastProgressUpdateRef = useRef(0);
  const resumeOnMetadataRef = useRef(false);
  const resumePositionRef = useRef<number | null>(null);
  const shakaLoadCompleteRef = useRef(false);
  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;

  const revealControls = useCallback(() => {
    setControlsVisible(true);
    if (controlsHideTimerRef.current !== null) {
      window.clearTimeout(controlsHideTimerRef.current);
      controlsHideTimerRef.current = null;
    }
    if (isPlaying && !videoPaused && !isSettingsOpen) {
      controlsHideTimerRef.current = window.setTimeout(() => setControlsVisible(false), 2500);
    }
  }, [isPlaying, videoPaused, isSettingsOpen]);

  useEffect(() => {
    if (!isPlaying || videoPaused || isSettingsOpen || playbackError) {
      if (controlsHideTimerRef.current !== null) {
        window.clearTimeout(controlsHideTimerRef.current);
        controlsHideTimerRef.current = null;
      }
      setControlsVisible(true);
      return;
    }
    revealControls();
    return () => {
      if (controlsHideTimerRef.current !== null) {
        window.clearTimeout(controlsHideTimerRef.current);
        controlsHideTimerRef.current = null;
      }
    };
  }, [isPlaying, videoPaused, isSettingsOpen, playbackError, revealControls]);

  const dismissPlaybackError = useCallback(() => {
    setPlaybackError(null);
    lastDashFailureRef.current = null;
    setIsPlaying(false);
    setPlaybackUrl('');
    setAuthorizedSourceType(undefined);
    setAuthorizedClearKey(undefined);
    setAuthorizedHeaders(undefined);
  }, []);

  const seekBy = (seconds: number) => {
    const video = videoRef.current;
    if (!video) return;
    video.currentTime = Math.max(0, Math.min(video.duration || Infinity, video.currentTime + seconds));
  };

  const formatPlaybackTime = (seconds: number) => {
    if (!Number.isFinite(seconds)) return '0:00';
    const total = Math.floor(seconds);
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const remainder = total % 60;
    return hours > 0
      ? `${hours}:${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`
      : `${minutes}:${String(remainder).padStart(2, '0')}`;
  };

  const handleQualityChange = (quality: string, trackId?: number) => {
    const player = shakaPlayerRef.current;
    const preferredAudio = preferredAudioPreferenceRef.current;
    if (quality === 'Auto') {
      player?.configure({
        abr: { enabled: true },
        ...(preferredAudio ? { preferredAudio: [toShakaAudioPreference(preferredAudio)] } : {})
      });
    } else if (player && trackId !== undefined) {
      const track = player.getVariantTracks().find((item: { id: number }) => item.id === trackId);
      if (track) {
        player.configure({ abr: { enabled: false } });
        player.selectVariantTrack(track, true);
        if (preferredAudio) {
          player.configure({ preferredAudio: [toShakaAudioPreference(preferredAudio)] });
          const audioTrack = findPreferredAudioTrack(player.getAudioTracks(), preferredAudio);
          if (audioTrack) player.selectAudioTrack(audioTrack);
        }
      }
    }
    qualityPreferenceRef.current = quality;
    setQualityPreference(quality);
    try {
      localStorage.setItem('myflixer_quality_preference', quality);
    } catch {
      showToast('Could not save your quality preference.');
    }
    setSelectedQuality(quality);
    setSettingsView('main');
  };

  const handleCaptionsToggle = () => {
    const player = shakaPlayerRef.current;
    if (player) {
      const tracks = player.getTextTracks();
      if (tracks.length === 0) {
        setHasCaptions(false);
        showToast('No subtitle tracks were found in this stream manifest.');
        return;
      }
      setHasCaptions(true);
      const enabled = !captionsEnabled;
      if (enabled) {
        const selectedTrack = tracks.find((track: { active: boolean }) => track.active) || tracks[0];
        if (selectedTrack) player.selectTextTrack(selectedTrack);
      } else {
        player.selectTextTrack(null);
      }
      setCaptionsEnabled(enabled);
      return;
    }
    const tracks = videoRef.current?.textTracks;
    if (!tracks || tracks.length === 0) {
      setHasCaptions(false);
      showToast('No subtitle tracks are available for this video.');
      return;
    }
    setHasCaptions(true);
    const enabled = !captionsEnabled;
    Array.from(tracks).forEach(track => {
      track.mode = enabled ? 'showing' : 'hidden';
    });
    setCaptionsEnabled(enabled);
  };

  const handlePlaybackRateChange = (rate: number) => {
    if (videoRef.current) videoRef.current.playbackRate = rate;
    setPlaybackRate(rate);
    setSettingsView('main');
  };

  const refreshNativeAudioTracks = (video: HTMLVideoElement) => {
    const tracks = (video as NativeVideoElement).audioTracks;
    const options: AudioTrackOption[] = tracks
      ? Array.from(tracks).map((track, index) => ({
        id: `native-${index}`,
        label: getAudioTrackLabel(track, index),
        active: track.enabled,
        source: 'native' as const,
        track
      }))
      : [];
    const preferredAudio = preferredAudioPreferenceRef.current;
    const preferredTrack = preferredAudio
      ? findPreferredAudioTrack(options.map(option => option.track), preferredAudio)
      : undefined;
    if (preferredTrack) {
      Array.from(tracks || []).forEach(track => {
        track.enabled = track === preferredTrack;
      });
      options.forEach(option => {
        if (option.source === 'native') option.active = option.track === preferredTrack;
      });
    }
    setAudioTracks(options);
  };

  const handleAudioTrackChange = (trackId: string) => {
    const selectedTrack = audioTracks.find(track => track.id === trackId);
    if (!selectedTrack) return;
    const preference = getAudioTrackPreference(selectedTrack.track);
    preferredAudioPreferenceRef.current = preference;
    setPreferredAudioPreference(preference);
    try {
      localStorage.setItem('myflixer_audio_track_preference', JSON.stringify(preference));
    } catch {
      showToast('Could not save your audio preference.');
    }
    if (selectedTrack.source === 'shaka') {
      shakaPlayerRef.current?.selectAudioTrack(selectedTrack.track);
      shakaPlayerRef.current?.configure({ preferredAudio: [toShakaAudioPreference(preference)] });
    } else {
      const tracks = (videoRef.current as NativeVideoElement | null)?.audioTracks;
      if (tracks) {
        Array.from(tracks).forEach(track => {
          track.enabled = track === selectedTrack.track;
        });
      }
    }
    setAudioTracks(current => current.map(track => ({
      ...track,
      active: track.id === trackId
    })));
    setSettingsView('main');
  };

  const toggleFullscreen = useCallback(async () => {
    if (themeOptions.player.enableFullscreen === false) return;
    const container = videoContainerRef.current;
    if (!container) return;
    try {
      if (document.fullscreenElement && container.contains(document.fullscreenElement)) {
        await document.exitFullscreen();
      } else {
        await container.requestFullscreen();
        // Landscape lock is supported by Android browsers while fullscreen is
        // active. Other browsers (notably iOS Safari) can still use fullscreen
        // and will rotate according to the device's orientation setting.
        try {
          await screen.orientation?.lock('landscape');
        } catch {
          // Orientation locking is optional and must not block playback.
        }
      }
    } catch {
      showToast('Fullscreen is unavailable in this browser.');
    }
  }, [showToast, themeOptions.player.enableFullscreen]);

  useEffect(() => {
    const handlePlayerKeyDown = (event: KeyboardEvent) => {
      const player = playerRootRef.current;
      if (!player || playbackError || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target;
      const isPlayerActive = player.contains(document.activeElement)
        || player.matches(':hover')
        || (target instanceof Node && player.contains(target));
      if (!isPlayerActive) return;
      if (target instanceof HTMLElement
        && target.closest('button, a, input, textarea, select, [contenteditable="true"]')) return;

      const key = event.key.toLowerCase();
      const video = videoRef.current;
      if (key === 'f') {
        event.preventDefault();
        void toggleFullscreen();
      } else if (video && isPlaying && (key === ' ' || key === 'k')) {
        event.preventDefault();
        if (video.paused) {
          void video.play().catch(() => showToast('Could not start playback.'));
        } else {
          video.pause();
        }
      } else if (video && isPlaying && key === 'm') {
        event.preventDefault();
        video.muted = !video.muted;
      } else if (video && isPlaying && (key === 'arrowleft' || key === 'arrowright')) {
        event.preventDefault();
        const offset = key === 'arrowleft' ? -5 : 5;
        video.currentTime = Math.max(0, Math.min(video.duration || Infinity, video.currentTime + offset));
      }
    };

    window.addEventListener('keydown', handlePlayerKeyDown);
    return () => window.removeEventListener('keydown', handlePlayerKeyDown);
  }, [isPlaying, playbackError, showToast, toggleFullscreen]);

  useEffect(() => {
    playbackRequestRef.current += 1;
    setSelectedServerId(preferredServer?.id || 'default');
    setIsPlaying(false);
    setVideoPaused(true);
    setPlaybackTime(0);
    setPlaybackDuration(0);
    setIsSettingsOpen(false);
    setSettingsView('main');
    setQualityTracks([]);
    setAudioTracks([]);
    setSelectedQuality(qualityPreferenceRef.current || themeOptions.player.defaultQuality || 'Auto');
    setPlaybackRate(1);
    setHasCaptions(false);
    setCaptionsEnabled(false);
    setPlaybackUrl('');
    setAuthorizedSourceType(undefined);
    setAuthorizedClearKey(undefined);
    setAuthorizedHeaders(undefined);
    setPlaybackError(null);
    setIsAuthorizing(false);
    resumeOnMetadataRef.current = false;
    resumePositionRef.current = null;
    shakaLoadCompleteRef.current = false;
  }, [movie.id, activeSeasonNumber, activeEpisodeNumber, themeOptions.player.defaultServerId, themeOptions.player.defaultQuality]);

  const isFav = isFavorite(movie.id);
  const existingHistory = watchHistory.find(h => h.movieId === movie.id
    && h.season === (movie.type === 'tv' ? activeSeasonNumber : undefined)
    && h.episode === (movie.type === 'tv' ? activeEpisodeNumber : undefined));
  const canResumePlayback = themeOptions.player.enableResumePlayback !== false
    && Boolean(existingHistory && existingHistory.progressPercent > 5);
  const isWatermarkPaused = videoRef.current?.paused ?? videoPaused;
  const applyResumePosition = (video: HTMLVideoElement) => {
    if (!resumeOnMetadataRef.current || !(video.duration > 0)) return false;
    const savedPosition = resumePositionRef.current;
    const fallbackPosition = existingHistory
      ? video.duration * existingHistory.progressPercent / 100
      : 0;
    const position = savedPosition !== null && Number.isFinite(savedPosition)
      ? savedPosition
      : fallbackPosition;
    const resumePosition = Math.max(0, Math.min(video.duration, position));
    resumePositionRef.current = resumePosition;
    video.currentTime = resumePosition;
    resumeOnMetadataRef.current = false;
    void video.play().catch(() => showToast('Could not start playback.'));
    return true;
  };
  const selectedServerConfig = themeOptions.streamingServers.find(server => server.id === selectedServer.id);
  const iframeSandboxEnabled = selectedServerConfig?.iframeSandboxEnabled === true;
  const playbackSourceType = authorizedSourceType || selectedServer.sourceType || 'embed';
  const supportsVideoKeyboardShortcuts = ['direct', 'hls', 'dash'].includes(playbackSourceType);

  const handleStartPlay = async (resume = false) => {
    const requestId = ++playbackRequestRef.current;
    setIsAuthorizing(true);
    setPlaybackError(null);
    lastDashFailureRef.current = null;
    dashRequestTypesRef.current.clear();
    lastDashRequestRef.current = null;
    setVideoPaused(true);
    setPlaybackTime(0);
    setPlaybackDuration(0);
    setIsSettingsOpen(false);
    setSettingsView('main');
    setQualityTracks([]);
    setAudioTracks([]);
    setSelectedQuality(qualityPreferenceRef.current || themeOptions.player.defaultQuality || 'Auto');
    setPlaybackRate(1);
    setHasCaptions(false);
    setCaptionsEnabled(false);
    try {
      if (resume && currentUser) {
        const saved = await api.getPlaybackProgress(movie.id, movie.type === 'tv' ? activeSeasonNumber : undefined, movie.type === 'tv' ? activeEpisodeNumber : undefined).catch(() => null);
        resumePositionRef.current = saved && Number.isFinite(saved.positionSeconds) && saved.positionSeconds > 0
          ? saved.positionSeconds
          : null;
      } else resumePositionRef.current = null;
      const authorizedUrl = await api.authorizePlayback(
        movie.id,
        selectedServer.id,
        movie.type === 'tv' ? activeSeasonNumber : undefined,
        movie.type === 'tv' ? activeEpisodeNumber : undefined
      );
      if (requestId !== playbackRequestRef.current) return;
      setPlaybackUrl(authorizedUrl.url);
      setAuthorizedSourceType(authorizedUrl.sourceType);
      setAuthorizedClearKey(authorizedUrl.clearKeyId && authorizedUrl.clearKey
        ? { id: authorizedUrl.clearKeyId, key: authorizedUrl.clearKey }
        : undefined);
      setAuthorizedHeaders(authorizedUrl.headers && typeof authorizedUrl.headers === 'object'
        ? authorizedUrl.headers
        : undefined);
      setIsPlaying(true);
      lastProgressUpdateRef.current = Date.now();
      resumeOnMetadataRef.current = resume;
      if (!resume) updateWatchProgress(movie.id, 0, activeSeasonNumber, activeEpisodeNumber);
      if (resume) showToast(`Resumed from ${existingHistory?.progressPercent}%`);
    } catch (error) {
      if (requestId !== playbackRequestRef.current) return;
      const code = error instanceof Error && 'code' in error ? error.code : undefined;
      if (code === 'SUBSCRIPTION_REQUIRED' || code === 'AUTH_REQUIRED') {
        setPlaybackError(code === 'SUBSCRIPTION_REQUIRED' ? 'SUBSCRIPTION_REQUIRED' : 'AUTH_REQUIRED');
        setIsPlaying(false);
        setPlaybackUrl('');
        setAuthorizedHeaders(undefined);
      } else {
        showToast(error instanceof Error ? error.message : 'Playback authorization failed.');
      }
    } finally {
      if (requestId === playbackRequestRef.current) setIsAuthorizing(false);
    }
  };

  useEffect(() => {
    if (themeOptions.player.autoplay && selectedServer.id === (preferredServer?.id || 'default')) {
      void handleStartPlay();
    }
  }, [movie.id, selectedServer.id, themeOptions.player.autoplay, activeSeasonNumber, activeEpisodeNumber]);

  useEffect(() => {
    if (!isPlaying) return;
    const timer = window.setInterval(() => {
      const requestId = playbackRequestRef.current;
      api.checkPlaybackAccess().catch(error => {
        if (requestId !== playbackRequestRef.current) return;
        const code = error instanceof Error && 'code' in error ? error.code : undefined;
        if (code !== 'SUBSCRIPTION_REQUIRED' && code !== 'AUTH_REQUIRED') {
          showToast(error instanceof Error ? error.message : 'Could not verify playback access.');
          return;
        }
        playbackRequestRef.current += 1;
        setPlaybackError(code);
        setPlaybackUrl('');
        setIsPlaying(false);
      });
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [isPlaying, movie.id, showToast]);

  useEffect(() => {
    if (!playbackError) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') dismissPlaybackError();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [playbackError, dismissPlaybackError]);

  useEffect(() => {
    if (!isPlaying || !playbackUrl || !['hls', 'dash'].includes(playbackSourceType)) return;
    let cancelled = false;
    let player: any;
    shakaLoadCompleteRef.current = false;

    void import('shaka-player/dist/shaka-player.ui').then(async shakaModule => {
      const shaka: any = (shakaModule as any).default || shakaModule;
      shaka.polyfill.installAll();
      if (!shaka.Player.isBrowserSupported()) {
        throw new Error('This browser does not support Shaka playback for this stream.');
      }

      const video = videoRef.current;
      const container = videoContainerRef.current;
      if (!video || !container || cancelled) return;

      player = new shaka.Player(video);
      shakaPlayerRef.current = player;
      const preferredAudio = preferredAudioPreferenceRef.current;
      if (preferredAudio) {
        player.configure({ preferredAudio: [toShakaAudioPreference(preferredAudio)] });
      }
      const requestTypes = shaka.net.NetworkingEngine.RequestType;
      const requestTypeLabel = (type: number) => Object.keys(requestTypes)
        .find(key => requestTypes[key] === type) || `request-${type}`;
      const networkingEngine = player.getNetworkingEngine();
      networkingEngine?.registerRequestFilter((type: number, request: any) => {
        const mergedHeaders = {
          ...CUSTOM_STREAM_HEADERS,
          ...(authorizedHeaders || {})
        };
        if (Object.keys(mergedHeaders).length > 0) {
          request.headers = {
            ...(request.headers || {}),
            ...mergedHeaders
          };
        }

        const requestUrl = request.uris?.[0];
        const requestLabel = requestTypeLabel(type);
        const urlLabel = getSafeRequestLabel(requestUrl);
        lastDashRequestRef.current = { type: requestLabel, url: urlLabel };
        if (typeof requestUrl === 'string') dashRequestTypesRef.current.set(requestUrl, requestLabel);

        if (request.attempt > 1) {
          console.info('DASH request retry', {
            requestType: requestLabel,
            url: urlLabel,
            attempt: request.attempt
          });
        }
      });
      networkingEngine?.registerResponseFilter((type: number, response: any) => {
        const status = Number(response?.status);
        if (!Number.isInteger(status) || status < 400) return;
        const requestLabel = requestTypeLabel(type);
        const urlLabel = getSafeRequestLabel(response.uri);
        lastDashFailureRef.current = `HTTP ${status} for ${requestLabel} request (${urlLabel}).`;
        console.error('DASH network request failed', {
          status,
          requestType: requestLabel,
          url: urlLabel,
          statusText: response.statusText || ''
        });
      });
      player.addEventListener('trackschanged', () => {
        setHasCaptions(player.getTextTracks().length > 0);
      });

      const drmConfig: any = {
        clearKeys: {}
      };

      if (authorizedClearKey) {
        const keyId = authorizedClearKey.id.trim().toLowerCase();
        const key = authorizedClearKey.key.trim().toLowerCase();

        if (!/^[\da-f]{32}$/.test(keyId) || !/^[\da-f]{32}$/.test(key)) {
          throw new Error('ClearKey DASH playback needs both a 32-character hexadecimal KID and key.');
        }

        drmConfig.clearKeys[keyId] = key;
      }

      player.configure({
        streaming: {
          bufferingGoal: 10,
          rebufferingGoal: 2,
          stallEnabled: true,
          ignoreTextStreamFailures: true,
          retryParameters: {
            maxAttempts: 4,
            baseDelay: 500,
            backoffFactor: 2,
            fuzzFactor: 0.5,
            timeout: 0
          }
        },
        manifest: {
          retryParameters: {
            maxAttempts: 4,
            baseDelay: 500,
            backoffFactor: 2,
            fuzzFactor: 0.5,
            timeout: 0
          }
        },
        drm: {
          ...drmConfig,
          retryParameters: {
            maxAttempts: 3,
            baseDelay: 500,
            backoffFactor: 2,
            fuzzFactor: 0.5,
            timeout: 0
          }
        }
      });

      let networkFailureHandled = false;
      const stopAfterNetworkError = (detail: any) => {
        if (networkFailureHandled) return;
        networkFailureHandled = true;
        const status = getNetworkErrorStatus(detail);
        const failedUri = getNetworkErrorUri(detail);
        const requestUrl = failedUri
          ? getSafeRequestLabel(failedUri)
          : lastDashRequestRef.current?.url || 'unknown URL';
        const failedType = (failedUri && dashRequestTypesRef.current.get(failedUri))
          || lastDashRequestRef.current?.type
          || 'DASH';
        const diagnostic = status
          ? `HTTP ${status} for ${failedType} request (${requestUrl}).`
          : lastDashFailureRef.current
            || `No HTTP status was exposed for the ${failedType} request (${requestUrl}); check CORS, network filtering, or the source's documented authorization flow.`;
        console.error('Shaka DASH network failure', {
          code: detail?.code,
          status: status || 'unavailable',
          requestType: failedType,
          requestUrl,
          lastFailedRequest: diagnostic
        });
        video.pause();
        setIsPlaying(false);
        setPlaybackError(`${MPD_REQUEST_BLOCKED}:${diagnostic}`);
      };

      player.addEventListener('error', (event: any) => {
        const detail = event.detail;
        if (detail?.category === shaka.util.Error.Category.NETWORK) {
          stopAfterNetworkError(detail);
          return;
        }
        console.error('Shaka Player Error:', {
          code: detail?.code,
          category: detail?.category,
          message: detail?.message
        });
        setPlaybackError(
          `DASH playback error (${detail?.code || 'unknown'}): ${detail?.message || 'Check console for DRM or CORS details.'}`
        );
      });
      const updateAudioTracks = () => {
        const tracks: ShakaAudioTrack[] = player.getAudioTracks();
        const preferredAudio = preferredAudioPreferenceRef.current;
        const preferredTrack = preferredAudio
          ? findPreferredAudioTrack(tracks, preferredAudio)
          : undefined;
        if (preferredAudio && preferredTrack && !preferredTrack.active) {
          player.selectAudioTrack(preferredTrack);
          player.configure({ preferredAudio: [toShakaAudioPreference(preferredAudio)] });
        }
        setAudioTracks(tracks.map((track, index) => ({
          id: `shaka-${index}`,
          label: getAudioTrackLabel(track, index),
          active: track.active,
          source: 'shaka',
          track
        })));
      };
      player.addEventListener('audiotrackschanged', updateAudioTracks);

      try {
        const resumePosition = resumeOnMetadataRef.current && resumePositionRef.current !== null
          ? resumePositionRef.current
          : undefined;
        await player.load(playbackUrl, resumePosition);
        if (cancelled) return;
        shakaLoadCompleteRef.current = true;
        if (!applyResumePosition(video) && resumeOnMetadataRef.current && resumePosition !== undefined) {
          video.currentTime = resumePosition;
          resumePositionRef.current = resumePosition;
          resumeOnMetadataRef.current = false;
          void video.play().catch(() => showToastRef.current('Could not start playback.'));
        }
        const tracks = player.getVariantTracks()
          .filter((track: { height?: number }) => Number(track.height) > 0)
          .sort((a: { height: number }, b: { height: number }) => b.height - a.height);
        const tracksByHeight = new Map<number, { id: number; height: number }>();
        tracks.forEach((track: { id: number; height: number }) => {
          if (!tracksByHeight.has(track.height)) tracksByHeight.set(track.height, { id: track.id, height: track.height });
        });
        setQualityTracks(Array.from(tracksByHeight.values()));
        const preferredQuality = qualityPreferenceRef.current || themeOptions.player.defaultQuality || 'Auto';
        if (preferredQuality !== 'Auto') {
          const preferredHeight = Number.parseInt(preferredQuality, 10);
          const preferredTrack = tracksByHeight.get(preferredHeight);
          if (preferredTrack) {
            const variant = player.getVariantTracks().find((track: { id: number }) => track.id === preferredTrack.id);
            if (variant) {
              player.configure({ abr: { enabled: false } });
              player.selectVariantTrack(variant, true);
              const audioPreference = preferredAudioPreferenceRef.current;
              if (audioPreference) {
                player.configure({ preferredAudio: [toShakaAudioPreference(audioPreference)] });
                const audioTrack = findPreferredAudioTrack(player.getAudioTracks(), audioPreference);
                if (audioTrack) player.selectAudioTrack(audioTrack);
              }
            }
          } else {
            setSelectedQuality('Auto');
          }
        } else {
          setSelectedQuality('Auto');
        }
        updateAudioTracks();
        const textTracks = player.getTextTracks();
        setHasCaptions(textTracks.length > 0);
        setCaptionsEnabled(textTracks.some((track: { active: boolean }) => track.active));
      } catch (error: any) {
        if (error?.category === shaka.util.Error.Category.NETWORK) {
          stopAfterNetworkError(error);
          return;
        }
        throw error;
      }
    }).catch(error => {
      if (!cancelled) {
        setPlaybackError(getPlayerErrorMessage(error));
      }
    });

    return () => {
      cancelled = true;
      shakaLoadCompleteRef.current = false;
      dashRequestTypesRef.current.clear();
      lastDashRequestRef.current = null;
      if (player) void player.destroy();
      shakaPlayerRef.current = null;
    };
  }, [isPlaying, playbackUrl, playbackSourceType, authorizedClearKey, authorizedHeaders]);

  const handleShare = () => {
    navigator.clipboard.writeText(window.location.href);
    setIsCopied(true);
    showToast('Link copied to clipboard!');
    setTimeout(() => setIsCopied(false), 2500);
  };

  return (
    <div
      ref={playerRootRef}
      tabIndex={0}
      aria-label={`Movie player. Shortcuts: F for fullscreen${supportsVideoKeyboardShortcuts ? ', Space or K to play or pause, M to mute, and left or right arrow to seek' : ''}.`}
      title={`Shortcuts: F fullscreen${supportsVideoKeyboardShortcuts ? ' · Space/K play or pause · M mute · ←/→ seek' : ''}`}
      className={`movie-player-responsive relative w-full rounded-3xl overflow-hidden shadow-2xl transition-all duration-300 ${
      cinemaMode ? 'z-[102] ring-4 ring-[#4f83d3]/30' : 'z-10'
      }`}
    >
      <div
        ref={videoContainerRef}
        onPointerMove={revealControls}
        onPointerDown={revealControls}
        style={{ aspectRatio: themeOptions.player.playerAspectRatio?.replace(':', '/') || '16/9' }}
        className={`relative w-full bg-black flex items-center justify-center overflow-hidden ${isPlaying && !controlsVisible ? 'cursor-none' : ''}`}
      >
        {playbackError ? (
          <div className="absolute inset-0">
            <img
              src={movie.backdropUrl || movie.posterUrl}
              alt={movie.title}
              referrerPolicy="no-referrer"
              className="h-full w-full object-cover brightness-50"
            />
          </div>
        ) : isPlaying && !['direct', 'hls', 'dash'].includes(playbackSourceType) ? (
          <iframe
            key={`${selectedServer.id}-${iframeSandboxEnabled ? 'sandboxed' : 'standard'}`}
            src={(() => {
              const url = new URL(playbackUrl, window.location.href);
              url.searchParams.set('autoplay', '1');
              url.searchParams.set('rel', '0');
              if (resumeOnMetadataRef.current && resumePositionRef.current !== null) {
                url.searchParams.set('start', String(Math.floor(resumePositionRef.current)));
              }
              return url.toString();
            })()}
            title={movie.title}
            className="absolute inset-0 h-full w-full border-0"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
            sandbox={iframeSandboxEnabled ? 'allow-scripts allow-same-origin allow-forms allow-presentation' : undefined}
            allowFullScreen
          />
        ) : isPlaying ? (
          <video
            key={`${selectedServer.id}-${playbackUrl}`}
            ref={videoRef}
            src={['hls', 'dash'].includes(playbackSourceType) ? undefined : playbackUrl}
            className="absolute inset-0 h-full w-full bg-black object-contain"
            controls={false}
            autoPlay={!resumeOnMetadataRef.current}
            playsInline
            onPlay={() => setVideoPaused(false)}
            onVolumeChange={event => setIsMuted(event.currentTarget.muted)}
            onLoadedMetadata={event => {
              setPlaybackDuration(event.currentTarget.duration || 0);
              if (!['hls', 'dash'].includes(playbackSourceType)) refreshNativeAudioTracks(event.currentTarget);
              const shakaTracks = shakaPlayerRef.current?.getTextTracks();
              setHasCaptions(shakaTracks
                ? shakaTracks.length > 0
                : event.currentTarget.textTracks.length > 0);
              if (!['hls', 'dash'].includes(playbackSourceType)) applyResumePosition(event.currentTarget);
            }}
            onDurationChange={event => {
              setPlaybackDuration(event.currentTarget.duration || 0);
              if (!['hls', 'dash'].includes(playbackSourceType) || shakaLoadCompleteRef.current) {
                applyResumePosition(event.currentTarget);
              }
            }}
            onCanPlay={event => {
              if (!['hls', 'dash'].includes(playbackSourceType) || shakaLoadCompleteRef.current) {
                applyResumePosition(event.currentTarget);
              }
            }}
            onTimeUpdate={event => {
              setPlaybackTime(event.currentTarget.currentTime);
              const now = Date.now();
              if (now - lastProgressUpdateRef.current < 10000 || !event.currentTarget.duration) return;
              lastProgressUpdateRef.current = now;
              const { currentTime, duration } = event.currentTarget;
              updateWatchProgress(movie.id, Math.min(99, Math.floor(currentTime / duration * 100)), activeSeasonNumber, activeEpisodeNumber);
              if (currentUser) void api.savePlaybackProgress(movie.id, currentTime, duration, movie.type === 'tv' ? activeSeasonNumber : undefined, movie.type === 'tv' ? activeEpisodeNumber : undefined).catch(() => undefined);
            }}
            onPause={event => {
              setVideoPaused(true);
              const { currentTime, duration } = event.currentTarget;
              if (currentTime <= 0 || !Number.isFinite(duration) || duration <= 0) return;
              updateWatchProgress(movie.id, Math.min(99, Math.floor(currentTime / duration * 100)), activeSeasonNumber, activeEpisodeNumber);
              if (currentUser) void api.savePlaybackProgress(movie.id, currentTime, duration, movie.type === 'tv' ? activeSeasonNumber : undefined, movie.type === 'tv' ? activeEpisodeNumber : undefined).catch(() => undefined);
            }}
            onError={() => setPlaybackError(playbackSourceType === 'dash'
              ? 'This browser could not load the DASH stream. Confirm the URL is a valid HTTPS .mpd manifest with browser CORS access.'
              : 'The browser could not play this video file. Use a browser-supported format such as MP4 (H.264/AAC), and ensure the URL serves the media file directly over HTTPS.')}
          />
        ) : (
          <div className="group absolute inset-0 flex items-center justify-center overflow-hidden">
            <img
              src={movie.backdropUrl || movie.posterUrl}
              alt={movie.title}
              referrerPolicy="no-referrer"
              className="absolute inset-0 h-full w-full scale-[1.03] object-cover brightness-75 transition-transform duration-700 group-hover:scale-100"
            />
            <div className="absolute inset-0 bg-gradient-to-b from-black/25 via-black/25 to-black/65 transition-colors duration-300 group-hover:from-black/30 group-hover:via-black/30 group-hover:to-black/70" />

            <div className="relative z-10 flex flex-col items-center gap-4 px-4 text-center">
              <button
                onClick={() => void handleStartPlay(canResumePlayback)}
                disabled={isAuthorizing}
                aria-busy={isAuthorizing}
                className={canResumePlayback
                  ? 'group/play inline-flex min-h-14 items-center justify-center gap-2.5 rounded-full border border-white/55 bg-white/15 px-7 text-sm font-bold text-white shadow-[0_12px_40px_rgba(0,0,0,0.45),0_0_32px_rgba(219,105,55,0.22)] backdrop-blur-xl transition duration-300 hover:scale-105 hover:border-white/80 hover:bg-[#db6937]/90 hover:shadow-[0_16px_48px_rgba(0,0,0,0.5),0_0_42px_rgba(219,105,55,0.38)] active:scale-95 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#db6937]/50 focus-visible:ring-offset-4 focus-visible:ring-offset-black/30 disabled:cursor-wait disabled:opacity-85'
                  : 'group/play relative flex h-[76px] w-[76px] items-center justify-center rounded-full border border-white/55 bg-white/15 text-white shadow-[0_12px_40px_rgba(0,0,0,0.45),0_0_32px_rgba(219,105,55,0.22)] backdrop-blur-xl transition duration-300 before:absolute before:inset-[5px] before:rounded-full before:border before:border-white/20 before:content-[\'\'] hover:scale-105 hover:border-white/80 hover:bg-[#db6937]/90 hover:shadow-[0_16px_48px_rgba(0,0,0,0.5),0_0_42px_rgba(219,105,55,0.38)] active:scale-95 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#db6937]/50 focus-visible:ring-offset-4 focus-visible:ring-offset-black/30 sm:h-[88px] sm:w-[88px] disabled:cursor-wait disabled:opacity-85'}
                aria-label={canResumePlayback ? 'Resume playback' : 'Play Stream'}
              >
                {isAuthorizing
                  ? <LoaderCircle className="relative z-10 h-8 w-8 animate-spin" aria-hidden="true" />
                  : canResumePlayback
                    ? <><RotateCcw className="h-5 w-5" aria-hidden="true" /><span>Resume</span></>
                    : <Play className="relative z-10 ml-1 h-8 w-8 fill-current transition-transform duration-300 group-hover/play:scale-110 sm:h-9 sm:w-9" aria-hidden="true" />}
              </button>

              <div className="flex flex-col items-center gap-2">
                <div className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-black/40 px-4 py-2 text-xs font-semibold text-white shadow-lg backdrop-blur-md sm:text-sm">
                  <span>{isAuthorizing
                    ? 'Preparing your stream…'
                    : canResumePlayback
                      ? `Resume from ${existingHistory?.progressPercent}%`
                      : 'Play now'}</span>
                  {!isAuthorizing && (
                    <>
                      <span className="h-1 w-1 rounded-full bg-[#db6937]" />
                      <span className="text-white/75">{selectedServer.quality}</span>
                    </>
                  )}
                </div>
                {canResumePlayback && !isAuthorizing && (
                  <button
                    type="button"
                    onClick={() => void handleStartPlay(false)}
                    className="rounded-full px-3 py-1.5 text-xs font-medium text-white/75 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
                  >
                    Start from beginning
                  </button>
                )}
                {activeEpisodeTitle && (
                  <p className="max-w-[min(90vw,36rem)] truncate text-xs font-medium text-white/85 drop-shadow-md sm:text-sm">
                    {activeEpisodeTitle}
                  </p>
                )}
              </div>
            </div>
          </div>
        )}
        {isPlaying && !playbackError && (
          <span
            aria-hidden="true"
            className={`darkrip-watermark pointer-events-none absolute left-4 top-4 z-20 text-sm font-semibold tracking-wide text-white/45 sm:left-5 sm:top-5 sm:text-base ${isWatermarkPaused ? 'darkrip-watermark-paused' : ''}`}
          >
            <span
              className="darkrip-watermark-text"
              style={{ animationPlayState: isWatermarkPaused ? 'paused' : 'running' }}
            >
              DarkRip
            </span>
          </span>
        )}
        {isPlaying && !playbackError && ['direct', 'hls', 'dash'].includes(playbackSourceType) && (
          <div className={`absolute inset-x-0 bottom-0 z-30 bg-gradient-to-t from-black/90 via-black/55 to-transparent px-3 pb-3 pt-14 text-white transition-opacity duration-300 sm:px-4 sm:pb-4 ${controlsVisible || videoPaused || isSettingsOpen ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0'}`}>
            {isSettingsOpen && (
              <div className="absolute bottom-20 right-3 w-52 overflow-hidden rounded-xl border border-white/10 bg-[#252627]/95 shadow-2xl backdrop-blur-md sm:right-4">
                {settingsView === 'main' ? (
                  <>
                    <div className="flex items-center gap-2 border-b border-white/10 px-4 py-3 text-xs font-semibold">
                      <Settings className="h-4 w-4" />
                      <span>Settings</span>
                    </div>
                    <button
                      onClick={() => setSettingsView('quality')}
                      className="flex w-full items-center justify-between px-4 py-3 text-left text-xs hover:bg-white/10"
                    >
                      <span>Quality</span>
                      <span className="text-white/70">{selectedQuality}</span>
                    </button>
                    {audioTracks.length > 1 && (
                      <button
                        onClick={() => setSettingsView('audio')}
                        className="flex w-full items-center justify-between border-t border-white/10 px-4 py-3 text-left text-xs hover:bg-white/10"
                      >
                        <span>Audio track</span>
                        <span className="max-w-24 truncate text-white/70">
                          {audioTracks.find(track => track.active)?.label || 'Select'}
                        </span>
                      </button>
                    )}
                    <button
                      onClick={() => setSettingsView('speed')}
                      className="flex w-full items-center justify-between border-t border-white/10 px-4 py-3 text-left text-xs hover:bg-white/10"
                    >
                      <span>Playback speed</span>
                      <span className="text-white/70">{playbackRate === 1 ? 'Normal' : `${playbackRate}x`}</span>
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      onClick={() => setSettingsView('main')}
                      className="flex w-full items-center gap-2 border-b border-white/10 px-4 py-3 text-left text-xs font-semibold hover:bg-white/10"
                    >
                      <ChevronLeft className="h-4 w-4" />
                      {settingsView === 'quality'
                        ? 'Quality'
                        : settingsView === 'audio'
                          ? 'Audio track'
                          : 'Playback speed'}
                    </button>
                    {settingsView === 'quality' ? (
                      <>
                        <button
                          onClick={() => handleQualityChange('Auto')}
                          className="flex w-full items-center gap-3 px-4 py-2.5 text-left text-xs hover:bg-white/10"
                        >
                          <span className="w-4">{selectedQuality === 'Auto' ? <Check className="h-4 w-4" /> : null}</span>
                          Auto
                        </button>
                        {qualityTracks.map(track => (
                          <button
                            key={track.id}
                            onClick={() => handleQualityChange(`${track.height}p`, track.id)}
                            className="flex w-full items-center gap-3 px-4 py-2.5 text-left text-xs hover:bg-white/10"
                          >
                            <span className="w-4">{selectedQuality === `${track.height}p` ? <Check className="h-4 w-4" /> : null}</span>
                            {track.height}p
                          </button>
                        ))}
                      </>
                    ) : settingsView === 'audio' ? (
                      audioTracks.map(track => (
                        <button
                          key={track.id}
                          onClick={() => handleAudioTrackChange(track.id)}
                          className="flex w-full items-center gap-3 px-4 py-2.5 text-left text-xs hover:bg-white/10"
                        >
                          <span className="w-4">{track.active ? <Check className="h-4 w-4" /> : null}</span>
                          <span className="truncate">{track.label}</span>
                        </button>
                      ))
                    ) : (
                      [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map(rate => (
                        <button
                          key={rate}
                          onClick={() => handlePlaybackRateChange(rate)}
                          className="flex w-full items-center gap-3 px-4 py-2.5 text-left text-xs hover:bg-white/10"
                        >
                          <span className="w-4">{playbackRate === rate ? <Check className="h-4 w-4" /> : null}</span>
                          {rate === 1 ? 'Normal' : `${rate}x`}
                        </button>
                      ))
                    )}
                  </>
                )}
              </div>
            )}
            <input
              aria-label="Seek"
              type="range"
              min={0}
              max={playbackDuration || 0}
              step={0.1}
              value={Math.min(playbackTime, playbackDuration || 0)}
              onChange={event => {
                if (videoRef.current) videoRef.current.currentTime = Number(event.currentTarget.value);
              }}
              className="mb-3 block h-1 w-full cursor-pointer appearance-none rounded-full bg-white/40 accent-white"
            />
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <button
                  onClick={() => {
                    const video = videoRef.current;
                    if (!video) return;
                    if (video.paused) void video.play().catch(() => showToast('Could not start playback.'));
                    else video.pause();
                  }}
                  className="rounded-2xl bg-[#202124]/90 p-3 shadow-lg transition-colors hover:bg-[#343538]"
                  title={videoPaused ? 'Play' : 'Pause'}
                  aria-label={videoPaused ? 'Play' : 'Pause'}
                >
                  {videoPaused ? <Play className="h-5 w-5 fill-current" /> : <Pause className="h-5 w-5 fill-current" />}
                </button>
                <div className="flex min-w-0 items-center gap-1 rounded-2xl bg-[#202124]/90 px-2 py-1 shadow-lg sm:gap-2">
                  <button onClick={() => seekBy(-10)} className="rounded-xl p-2 transition-colors hover:bg-white/10" title="Back 10 seconds" aria-label="Back 10 seconds">
                    <RotateCcw className="h-5 w-5" />
                    <span className="sr-only">10</span>
                  </button>
                  <button onClick={() => seekBy(10)} className="rounded-xl p-2 transition-colors hover:bg-white/10" title="Forward 10 seconds" aria-label="Forward 10 seconds">
                    <RotateCw className="h-5 w-5" />
                    <span className="sr-only">10</span>
                  </button>
                  <span className="whitespace-nowrap pl-1 text-[11px] font-medium tabular-nums sm:text-xs">
                    {formatPlaybackTime(playbackTime)} / {formatPlaybackTime(playbackDuration)}
                  </span>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-0.5 rounded-2xl bg-[#202124]/90 px-1 py-1 shadow-lg sm:gap-1">
                <button
                  onClick={() => {
                    const video = videoRef.current;
                    if (video) video.muted = !video.muted;
                  }}
                  className="rounded-xl p-2 transition-colors hover:bg-white/10"
                  title={isMuted ? 'Unmute' : 'Mute'}
                  aria-label={isMuted ? 'Unmute' : 'Mute'}
                >
                  {isMuted ? <VolumeX className="h-5 w-5" /> : <Volume2 className="h-5 w-5" />}
                </button>
                {themeOptions.player.enableSubtitles !== false && (
                  <button
                    onClick={handleCaptionsToggle}
                    className={`rounded-xl p-2 transition-colors hover:bg-white/10 ${captionsEnabled ? 'text-white' : 'text-white/60'}`}
                    title={hasCaptions ? 'Toggle captions' : 'Check for subtitles'}
                    aria-label="Toggle captions"
                    aria-pressed={captionsEnabled}
                  >
                    <Captions className="h-5 w-5" />
                  </button>
                )}
                <button
                  onClick={() => handlePlaybackRateChange(playbackRate === 2 ? 1 : 2)}
                  className="rounded-xl px-2 py-2 text-xs font-semibold transition-colors hover:bg-white/10"
                  title="Playback speed"
                  aria-label="Playback speed"
                >
                  {playbackRate}x
                </button>
                <button
                  onClick={() => {
                    setIsSettingsOpen(open => !open);
                    setSettingsView('main');
                  }}
                  className={`rounded-xl p-2 transition-colors ${isSettingsOpen ? 'bg-white/20' : 'hover:bg-white/10'}`}
                  title="Settings"
                  aria-label="Settings"
                  aria-expanded={isSettingsOpen}
                >
                  <Settings className="h-5 w-5" />
                </button>
                {themeOptions.player.enableFullscreen !== false && (
                  <button
                    onClick={() => void toggleFullscreen()}
                    className="rounded-xl p-2 transition-colors hover:bg-white/10"
                    title="Fullscreen (F)"
                    aria-label="Toggle fullscreen"
                  >
                    <Maximize className="h-5 w-5" />
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="bg-[#242832] border-t border-[#1a1c23]">
        {themeOptions.player.displayServerSelection !== false && (
          <div className="px-4 py-3 border-b border-[#1a1c23]">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-white">
                <Server className="w-4 h-4 text-[#4f83d3]" />
                <span>Available servers</span>
                <span className="rounded-full bg-[#1a1c23] px-2 py-0.5 text-[10px] text-[#b2b1ad]">
                  {availableServers.length}
                </span>
              </div>
              {availableServers.length > 1 && (
                <span className="text-[10px] text-[#858b98]">Select a server to switch playback</span>
              )}
            </div>
            {availableServers.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {availableServers.map((srv) => (
                  <button
                    key={srv.id}
                    onClick={() => {
                      playbackRequestRef.current += 1;
                      setSelectedServerId(srv.id);
                      setPlaybackUrl('');
                      setAuthorizedSourceType(undefined);
                      setAuthorizedClearKey(undefined);
                      setAuthorizedHeaders(undefined);
                      setIsPlaying(false);
                      setVideoPaused(true);
                      setPlaybackTime(0);
                      setPlaybackDuration(0);
                      setIsSettingsOpen(false);
                      setQualityTracks([]);
                      setAudioTracks([]);
                      setSelectedQuality(qualityPreferenceRef.current || themeOptions.player.defaultQuality || 'Auto');
                      setPlaybackRate(1);
                      setHasCaptions(false);
                      setCaptionsEnabled(false);
                      setPlaybackError(null);
                      setIsAuthorizing(false);
                      showToast(`Switched to ${srv.name}`);
                    }}
                    aria-pressed={selectedServer.id === srv.id}
                    className={`min-w-[130px] rounded-xl border px-3 py-2 text-left transition-all cursor-pointer ${
                      selectedServer.id === srv.id
                        ? 'border-[#4f83d3] bg-[#4f83d3]/15 text-white shadow-sm'
                        : 'border-[#343b4a] bg-[#1a1c23] text-[#b2b1ad] hover:border-[#4f83d3]/60 hover:text-white'
                    }`}
                  >
                    <span className="block truncate text-xs font-semibold">{srv.name}</span>
                    <span className="mt-0.5 block text-[10px] text-[#858b98]">{srv.quality}</span>
                  </button>
                ))}
              </div>
            ) : (
              <p className="text-xs text-[#b2b1ad]">
                No servers are enabled. Add or enable a server in Admin → Site Settings → Streaming Servers.
              </p>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-3 sm:gap-3 sm:px-4">
          <div className="flex min-w-0 items-center gap-1.5 sm:gap-2">
            {(hasPrevEpisode || hasNextEpisode) && (
              <div className="flex items-center gap-1 ml-1.5 border-l border-[#343b4a] pl-1.5 sm:ml-2 sm:gap-1.5 sm:pl-2">
                {hasPrevEpisode && (
                  <button
                    onClick={onPrevEpisode}
                    className="text-xs px-2.5 py-1.5 rounded-full bg-[#1a1c23] hover:bg-[#4f83d3] text-white flex items-center gap-1 transition-all cursor-pointer"
                    title="Previous Episode"
                  >
                    <SkipBack className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Prev Ep</span>
                  </button>
                )}
                {hasNextEpisode && (
                  <button
                    onClick={onNextEpisode}
                    className="text-xs px-2.5 py-1.5 rounded-full bg-[#1a1c23] hover:bg-[#4f83d3] text-white flex items-center gap-1 transition-all cursor-pointer"
                    title="Next Episode"
                  >
                    <span className="hidden sm:inline">Next Ep</span>
                    <SkipForward className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-1 sm:gap-2">
            <button
              onClick={() => void toggleFullscreen()}
              className="text-xs px-2 py-1.5 sm:px-3 rounded-full flex items-center gap-1.5 transition-all cursor-pointer bg-[#1a1c23] text-[#b2b1ad] hover:text-white hover:bg-[#2e3442]"
              title="Fullscreen (F)"
              aria-label="Toggle fullscreen"
            >
              <Maximize className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Fullscreen</span>
            </button>

            <button
              onClick={toggleCinemaMode}
              className={`text-xs px-2 py-1.5 sm:px-3 rounded-full flex items-center gap-1.5 transition-all cursor-pointer ${
                cinemaMode
                  ? 'bg-amber-500/20 text-amber-300 border border-amber-500/50'
                  : 'bg-[#1a1c23] text-[#b2b1ad] hover:text-white hover:bg-[#2e3442]'
              }`}
              title="Turn lights on/off"
            >
              <Lightbulb className={`w-3.5 h-3.5 ${cinemaMode ? 'fill-amber-400 text-amber-400' : ''}`} />
              <span className="hidden md:inline">{cinemaMode ? 'Lights On' : 'Turn off light'}</span>
            </button>

            <button
              onClick={() => toggleFavorite(movie.id)}
              className={`text-xs px-2 py-1.5 sm:px-3 rounded-full flex items-center gap-1.5 transition-all cursor-pointer ${
                isFav
                  ? 'bg-rose-500/20 text-rose-300 border border-rose-500/50'
                  : 'bg-[#1a1c23] text-[#b2b1ad] hover:text-white hover:bg-[#2e3442]'
              }`}
              title={isFav ? 'Remove from favorites' : 'Add to favorites'}
            >
              <Heart className={`w-3.5 h-3.5 ${isFav ? 'fill-rose-500 text-rose-500' : ''}`} />
              <span className="hidden sm:inline">{isFav ? 'Favorited' : 'Favorite'}</span>
            </button>

            <button
              onClick={() => openModal('report')}
              className="text-xs px-2 py-1.5 sm:px-3 rounded-full bg-[#1a1c23] text-[#b2b1ad] hover:text-white hover:bg-[#2e3442] flex items-center gap-1.5 transition-all cursor-pointer"
              title="Report video issue"
            >
              <Flag className="w-3.5 h-3.5 text-amber-400" />
              <span className="hidden sm:inline">Report</span>
            </button>

            <button
              onClick={handleShare}
              className="text-xs px-2 py-1.5 sm:px-3 rounded-full bg-[#1a1c23] text-[#b2b1ad] hover:text-white hover:bg-[#2e3442] flex items-center gap-1.5 transition-all cursor-pointer"
              title="Share Movie"
            >
              {isCopied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Share2 className="w-3.5 h-3.5" />}
              <span className="hidden md:inline">{isCopied ? 'Copied' : 'Share'}</span>
            </button>
          </div>
        </div>
      </div>

      {themeOptions.ads.playerAdEnabled && (
        <div
          dangerouslySetInnerHTML={{ __html: themeOptions.ads.playerAdHtml }}
          className="border-t border-[#1a1c23] overflow-hidden"
        />
      )}
      {playbackError && createPortal(
        <div
          className="fixed inset-0 z-[200] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm animate-in fade-in duration-200"
          onMouseDown={event => {
            if (event.target === event.currentTarget) dismissPlaybackError();
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="playback-error-title"
            aria-describedby="playback-error-description"
            className="relative w-full max-w-md rounded-2xl border border-[#343b4a] bg-[#1e2129] p-6 text-center shadow-2xl sm:p-8"
          >
            <button
              onClick={dismissPlaybackError}
              className="absolute right-3 top-3 rounded-full p-2 text-[#858b98] transition-colors hover:bg-[#2e3442] hover:text-white"
              aria-label="Close dialog"
            >
              <X className="h-4 w-4" />
            </button>
            <ShieldAlert className="mx-auto mb-3 h-8 w-8 text-[#db6937]" />
            <h3 id="playback-error-title" className="text-lg font-bold text-white">
              {playbackError === MPD_REQUEST_BLOCKED || playbackError?.startsWith(`${MPD_REQUEST_BLOCKED}:`)
                ? 'DASH stream unavailable'
                : playbackError === 'SUBSCRIPTION_REQUIRED'
                ? 'Subscription required'
                : playbackError === 'AUTH_REQUIRED' ? 'Sign in to watch' : 'Playback error'}
            </h3>
            <p id="playback-error-description" className="mt-2 text-sm text-[#b2b1ad]">
              {playbackError === MPD_REQUEST_BLOCKED || playbackError?.startsWith(`${MPD_REQUEST_BLOCKED}:`)
                ? <>
                    The DASH request failed after Shaka exhausted its retries. Check the browser Network panel for CORS details and verify the source serves every segment URL in its manifest.
                    {playbackError.startsWith(`${MPD_REQUEST_BLOCKED}:`) && (
                      <span className="mt-2 block text-xs text-amber-200">{playbackError.slice(MPD_REQUEST_BLOCKED.length + 1)}</span>
                    )}
                  </>
                : playbackError === 'SUBSCRIPTION_REQUIRED'
                ? 'An active subscription is required to watch movies and series. You can still browse the entire catalog.'
                : playbackError === 'AUTH_REQUIRED'
                ? 'Sign in and check your subscription options to start playback.'
                : playbackError}
            </p>
            {(playbackError === 'AUTH_REQUIRED' || playbackError === 'SUBSCRIPTION_REQUIRED') && (
              <button
                onClick={() => {
                  dismissPlaybackError();
                  navigateTo('subscription');
                }}
                className="mt-5 rounded-xl bg-gradient-flixer px-5 py-3 text-sm font-semibold text-white transition-opacity hover:opacity-90"
              >
                View subscription options
              </button>
            )}
          </div>
        </div>,
        document.body
      )}
    </div>
  );
};