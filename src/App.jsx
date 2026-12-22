import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { createPortal } from "react-dom";
import Kawarp from "@kawarp/react";
import { GlassButton, GlassCard, GlassTabs } from "@/components/liquid-glass";
import {
  GlassDialog, GlassDialogClose, GlassDialogContent, GlassDialogDescription,
  GlassDialogFooter, GlassDialogTitle, GlassDialogTrigger
} from "@/components/liquid-glass/glass-dialog";
import { sweepFrom, sweepPage } from "@/components/liquid-glass/glass-sweep";
import {
  GlassDropdownMenu, GlassDropdownMenuContent, GlassDropdownMenuItem,
  GlassDropdownMenuSeparator, GlassDropdownMenuTrigger
} from "@/components/liquid-glass/glass-dropdown-menu";
import { GlassSearch } from "@/components/liquid-glass/glass-search";
import {
  artworkUrl, cacheDynamicArtwork, cacheSongArtworks, discordSignInUrl, getAlbumTracks, getArtistAlbums,
  getCachedDynamicArtwork, getCachedSongArtwork, getDiscordSession, getDynamicArtwork, getLyrics,
  getSongMetadata, getTopSongs, normalizeSong, readLyricsPayload, searchMusic, signOutDiscord, splitLrc,
  songFromPath, songPath, submitCommunityLyrics
} from "@/lib/api";
import { dedupeRecentSongs } from "@/lib/recent";
import { getDevicePerformanceProfile } from "@/lib/performance";
import { validateCommunityLyrics } from "@/lib/community-lyrics.js";

const ReviewDashboard = lazy(() => import("@/components/ReviewDashboard.jsx"));

const RECENT_KEY = "adi-lyrics-recent-v1";
const smoothTransition = { duration: 0.32, ease: [0.2, 0.8, 0.2, 1] };


function readRecent() {
  try {
    const value = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
    return dedupeRecentSongs(value);
  } catch {
    return [];
  }
}

function formatDuration(milliseconds) {
  if (!Number.isFinite(Number(milliseconds)) || Number(milliseconds) <= 0) return "0:00";
  const total = Math.floor(Number(milliseconds) / 1000);
  return Math.floor(total / 60) + ":" + String(total % 60).padStart(2, "0");
}

function catalogTitle(item, type) {
  if (type === "artist") return item?.artist || item?.artistName || item?.name || "Unknown artist";
  return item?.album || item?.collectionName || item?.trackName || item?.track || item?.name || "Unknown album";
}

function catalogArtist(item) {
  return item?.artist || item?.artistName || item?.collectionArtistName || "Unknown artist";
}

function normalizeSearchQuery(value) {
  return value.trim().replace(/\s+/g, " ");
}

function getSearchErrorMessage(error, fallback) {
  if (error instanceof TypeError) return "Could not connect to music search. Check your connection and try again.";
  return error?.message || fallback;
}

function waitForSearchPause(signal) {
  return new Promise(resolve => {
    if (signal.aborted) {
      resolve(false);
      return;
    }
    let timer;
    const cancel = () => {
      clearTimeout(timer);
      resolve(false);
    };
    timer = setTimeout(() => {
      signal.removeEventListener("abort", cancel);
      resolve(true);
    }, 180);
    signal.addEventListener("abort", cancel, { once: true });
  });
}

function AppIcon({ name, size = 24, className = "" }) {
  return <span aria-hidden="true" className={`material-symbol ${className}`} style={{ fontSize: size }}>{name}</span>;
}

const lyricsSourceLabels = {
  "adi-lyrics": "Adi Lyrics",
  lrclib: "LRCLIB",
  betterlyrics: "Better Lyrics",
  unison: "Unison",
  "amll-ttml-db": "AMLL",
  "vgjr-spotify": "Spotify",
  "vgjr-kugou": "KuGou",
  "vgjr-shazam": "Shazam",
  "vgjr-tidal": "Tidal",
  "vgjr-deezer": "Deezer",
  popcat: "Popcat",
  spotify: "Spotify",
  netease: "NetEase",
  qqmusic: "QQ Music",
  kugou: "KuGou",
  kuwo: "Kuwo",
  migu: "Migu",
  musixmatch: "Musixmatch",
  "youtube-music": "YouTube Music",
  "apple-music": "Apple Music",
  deezer: "Deezer",
  lyricsovh: "Lyrics.ovh",
  "lrc-red": "LRCRED",
  lrcmux: "LRCMUX"
};
function lyricsSourceLabel(source) {
  return lyricsSourceLabels[source] || source.replace(/[-_]/g, " ").replace(/\b\w/g, letter => letter.toUpperCase());
}


function LyricsSourcePicker({ sources, selectedSource, onSelect }) {
  const visibleSources = [...new Set(sources.filter(source => typeof source === "string" && source))];
  return (
    <GlassDropdownMenu>
      <GlassDropdownMenuTrigger className="lyrics-source-trigger" aria-label="Choose lyrics source">
        <AppIcon name="library_music" size={15} />
        <span>Source: {selectedSource ? lyricsSourceLabel(selectedSource) : "Best available"}</span>
        <AppIcon name="expand_more" size={16} />
      </GlassDropdownMenuTrigger>
      <GlassDropdownMenuContent align="end">
        <GlassDropdownMenuItem onSelect={() => onSelect("")}>
          <span>Best available</span>
          {!selectedSource && <AppIcon name="check" size={15} />}
        </GlassDropdownMenuItem>
        {visibleSources.length > 0 && <GlassDropdownMenuSeparator />}
        {visibleSources.map(source => (
          <GlassDropdownMenuItem key={source} onSelect={() => onSelect(source)}>
            <span>{lyricsSourceLabel(source)}</span>
            {selectedSource === source && <AppIcon name="check" size={15} />}
          </GlassDropdownMenuItem>
        ))}
      </GlassDropdownMenuContent>
    </GlassDropdownMenu>
  );
}

function Artwork({ song, className = "", size = 600 }) {
  const source = artworkUrl(song?.artworkUrl100 || song?.artworkUrl, size);
  return source
    ? <img className={"artwork " + className} src={source} alt={(song?.trackName || song?.track || "Song") + " artwork"} loading="lazy" />
    : <div className={"artwork artwork-placeholder " + className} role="img" aria-label="Artwork unavailable"><AppIcon name="music_note" size={25} /></div>;
}

function DynamicArtworkVideo({ url, onPlaying }) {
  const videoRef = useRef(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !url) return;
    let active = true;
    let hls;
    const handlePlaying = () => onPlaying(true);
    const play = () => {
      video.play().catch(error => {
        if (!["NotAllowedError", "AbortError"].includes(error.name)) {
          console.warn("Dynamic artwork could not start:", error.message);
        }
      });
    };
    const playNative = () => {
      if (!video.canPlayType("application/vnd.apple.mpegurl")) return false;
      video.src = url;
      video.addEventListener("loadedmetadata", play, { once: true });
      return true;
    };
    video.addEventListener("playing", handlePlaying);
    import("hls.js").then(({ default: Hls }) => {
      if (!active) return;
      if (Hls.isSupported()) {
        hls = new Hls({ capLevelToPlayerSize: true, autoStartLoad: true });
        hls.on(Hls.Events.MANIFEST_PARSED, play);
        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (data.fatal) console.warn("Dynamic artwork playback failed:", data.details);
        });
        hls.loadSource(url);
        hls.attachMedia(video);
      } else if (!playNative()) {
        console.warn("Dynamic artwork playback is not supported in this browser.");
      }
    }).catch(error => {
      if (!active) return;
      if (!playNative()) console.warn("Dynamic artwork player failed to load:", error.message);
    });

    return () => {
      active = false;
      video.removeEventListener("playing", handlePlaying);
      hls?.destroy();
      video.pause();
      video.removeAttribute("src");
      video.load();
    };
  }, [onPlaying, url]);

  return <video ref={videoRef} className="artwork-dynamic-video" aria-hidden="true" muted playsInline autoPlay loop preload="none" />;
}

function DynamicArtwork({ song, className = "", size = 600, animatedUrl = "" }) {
  const [isPlaying, setIsPlaying] = useState(false);
  const source = artworkUrl(song?.artworkUrl100 || song?.artworkUrl, size);

  useEffect(() => setIsPlaying(false), [animatedUrl]);
  if (!animatedUrl) return <Artwork song={song} className={className} size={size} />;

  return (
    <div
      className={`artwork artwork-dynamic ${isPlaying ? "is-animated" : ""} ${className}`}
      role="img"
      aria-label={(song?.trackName || "Song") + " animated artwork"}
    >
      {source
        ? <img className="artwork-dynamic-static" src={source} alt="" loading="lazy" />
        : <AppIcon name="music_note" size={25} />}
      <DynamicArtworkVideo url={animatedUrl} onPlaying={setIsPlaying} />
    </div>
  );
}

function AppLoader() {
  return <img className="app-loader" src="/loading.svg" alt="" aria-hidden="true" />;
}

function SongRow({ song: rawSong, onSelect }) {
  const song = normalizeSong(rawSong);
  const prefersReducedMotion = useReducedMotion();
  const rowTransition = prefersReducedMotion ? { duration: 0.01 } : smoothTransition;
  return (
    <motion.button
      layout
      initial={{ opacity: 0, y: 3 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -2 }}
      transition={rowTransition}
      className="song-row"
      onClick={() => onSelect(song)}
      type="button"
    >
      <Artwork song={song} className="row-artwork" size={180} />
      <span className="song-copy">
        <span className="song-title">{song.trackName}</span>
        <span className="song-subtitle">{song.artistName}{song.collectionName ? " · " + song.collectionName : ""}</span>
      </span>
      {song.trackTimeMillis && <span className="song-meta">{formatDuration(song.trackTimeMillis)}</span>}
      <AppIcon name="chevron_right" className="row-chevron" size={16} />
    </motion.button>
  );
}

function CatalogRow({ item, type, onSelect }) {
  const prefersReducedMotion = useReducedMotion();
  const title = catalogTitle(item, type);
  const subtitle = type === "artist" ? "Artist · Browse albums" : catalogArtist(item);
  const artwork = {
    trackName: title,
    artistName: catalogArtist(item),
    artworkUrl100: item?.artworkUrl100 || item?.artworkUrl
  };
  return (
    <motion.button
      layout
      initial={{ opacity: 0, y: 3 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -2 }}
      transition={prefersReducedMotion ? { duration: 0.01 } : smoothTransition}
      className="song-row"
      onClick={() => onSelect(item)}
      type="button"
    >
      <Artwork song={artwork} className="row-artwork" size={180} />
      <span className="song-copy">
        <span className="song-title">{title}</span>
        <span className="song-subtitle">{subtitle}</span>
      </span>
      <span className="song-meta">{type === "artist" ? "Artist" : "Album"}</span>
      <AppIcon name="chevron_right" className="row-chevron" size={16} />
    </motion.button>
  );
}

function SearchBox({ onChange, onSelect, onSearch, onBrowseAlbum, onBrowseArtist, compact = false }) {
  const [query, setLocalQuery] = useState("");
  const [selectedLayer, setSelectedLayer] = useState(null);
  const [fieldKey, setFieldKey] = useState(0);

  async function searchLayer(type, term, signal) {
    const value = normalizeSearchQuery(term);
    if (!value) return [];
    const label = type === "song" ? "songs" : type === "album" ? "albums" : "artists";
    const searchAction = description => ({
        value: JSON.stringify({ kind: "search", query: value, type }),
        label: "See all " + label + " for “" + value + "”",
        description
    });

    if (!await waitForSearchPause(signal)) return [];
    try {
      const data = await searchMusic(value, signal, type);
      if (!Array.isArray(data?.results)) throw new Error("The catalogue returned an unexpected response.");
      const suggestions = data.results.slice(0, 7).map(raw => {
        const item = type === "song" ? normalizeSong(raw) : raw;
        if (!item) return null;
        return {
          value: JSON.stringify({ kind: type, item }),
          label: type === "song" ? item.trackName : catalogTitle(item, type),
          description: type === "song" ? item.artistName : type === "album" ? catalogArtist(item) : "Browse albums and tracks",
          keywords: [item?.collectionName, item?.album, item?.artist, item?.artistName].filter(Boolean)
        };
      }).filter(Boolean);
      return [searchAction("Open the full " + label + " results"), ...suggestions];
    } catch (error) {
      if (signal.aborted || error?.name === "AbortError") return [];
      return [searchAction("Suggestions are unavailable. Use Search to retry the full catalog.")];
    }
  }

  function submitSearch() {
    const value = normalizeSearchQuery(query);
    if (!value) return;
    onSearch(value, selectedLayer || "song");
    setLocalQuery("");
    onChange("");
    setFieldKey(key => key + 1);
  }

  return (
    <div className={"search-box" + (compact ? " search-box-compact" : "")} role="search">
      <GlassSearch
        key={fieldKey}
        label="Search music"
        placeholder="Search songs, artists or albums"
        className="w-full"
        tempo="default"
        limit={12}
        empty="No matches. Try another spelling or use Search."
        onQueryChange={value => {
          setLocalQuery(value);
          onChange(value);
        }}
        onLayerChange={setSelectedLayer}
        onAction={item => {
          try {
            const action = JSON.parse(item.value);
            if (action.kind === "search") return onSearch(action.query, action.type);
            if (action.kind === "song") return onSelect(action.item);
            if (action.kind === "album") return onBrowseAlbum(action.item);
            if (action.kind === "artist") return onBrowseArtist(action.item);
          } catch (error) {
            console.error("Could not open the selected music result.", error);
          }
          return undefined;
        }}
        layers={[
          { value: "song", label: "Songs", icon: <AppIcon name="music_note" size={16} />, search: (term, signal) => searchLayer("song", term, signal) },
          { value: "artist", label: "Artists · iTunes", icon: <AppIcon name="person" size={16} />, search: (term, signal) => searchLayer("artist", term, signal) },
          { value: "album", label: "Albums", icon: <AppIcon name="album" size={16} />, search: (term, signal) => searchLayer("album", term, signal) }
        ]}
      />
      <GlassButton
        type="button"
        size="sm"
        className="search-submit"
        aria-label="Search"
        title="Search"
        icon={<AppIcon name="search" size={20} />}
        iconPosition="start"
        disabled={!normalizeSearchQuery(query)}
        onClick={submitSearch}
      >
        <span className="sr-only">Search</span>
      </GlassButton>
    </div>
  );
}

function formatTtmlTime(milliseconds) {
  const total = Math.max(0, Math.round(milliseconds));
  const hours = Math.floor(total / 3600000);
  const minutes = Math.floor((total % 3600000) / 60000);
  const seconds = Math.floor((total % 60000) / 1000);
  const fraction = total % 1000;
  const pad = (value, length = 2) => String(value).padStart(length, "0");
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}.${pad(fraction, 3)}`;
}

function createLineSyncedTtml(lines, duration) {
  const timedLines = lines.filter(line => Number.isFinite(line.time));
  if (!timedLines.length) return "";
  const paragraphs = timedLines.map((line, index) => {
    const start = line.time * 1000;
    const nextStart = timedLines[index + 1]?.time * 1000;
    const end = Math.max(start + 1, nextStart ?? duration);
    const text = line.text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    return `<p begin="${formatTtmlTime(start)}" end="${formatTtmlTime(end)}">${text}</p>`;
  }).join("");
  return `<tt xmlns="http://www.w3.org/ns/ttml"><body><div>${paragraphs}</div></body></tt>`;
}

function createPlainTtml(lyrics) {
  const paragraphs = lyrics.split(/\r?\n/).map(line => {
    const text = line
      ? line.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      : "&#160;";
    return `<p>${text}</p>`;
  }).join("");
  return `<tt xmlns="http://www.w3.org/ns/ttml"><body><div>${paragraphs}</div></body></tt>`;
}

function LyricsBody({ lyrics, song, sources, selectedSource, onSourceSelect, onContribute, playbackHost, updateInterval }) {
  const lyricsElement = useRef(null);
  const scrubberFillRef = useRef(null);
  const playheadRef = useRef(0);
  const [currentTime, setCurrentTime] = useState(0);
  const lines = useMemo(() => splitLrc(lyrics?.syncedLyrics), [lyrics?.syncedLyrics]);
  const hasTimedLines = lines.some(line => Number.isFinite(line.time));
  const hasTimedTtml = Boolean(lyrics?.ttml && (lyrics.syncLevel === "line" || lyrics.syncLevel === "word"));
  const hasTimedLyrics = hasTimedLines || hasTimedTtml;
  const plainLyrics = lyrics?.plainLyrics || lines.map(line => line.text).join("\n");
  const modes = useMemo(() => [
    ...(hasTimedTtml ? [{ value: "timed", label: lyrics.syncLevel === "word" ? "Word sync" : "Line sync" }] : []),
    ...(hasTimedLines && (!hasTimedTtml || lyrics.syncLevel === "word") ? [{ value: "line", label: "Line sync" }] : []),
    ...(plainLyrics ? [{ value: "plain", label: "Plain" }] : [])
  ], [hasTimedLines, hasTimedTtml, lyrics?.syncLevel, plainLyrics]);
  const initialMode = hasTimedTtml ? "timed" : hasTimedLines ? "line" : "plain";
  const [mode, setMode] = useState(initialMode);
  const [isPlaying, setIsPlaying] = useState(hasTimedLyrics);
  const lastLineTime = lines.reduce((maximum, line) => Number.isFinite(line.time) ? Math.max(maximum, line.time * 1000) : maximum, 0);
  const reportedDuration = Number(lyrics?.duration) > 0 ? Number(lyrics.duration) * 1000 : 0;
  const duration = song.trackTimeMillis || reportedDuration || (lastLineTime ? lastLineTime + 8000 : 180000);
  const lineSyncedTtml = useMemo(() => createLineSyncedTtml(lines, duration), [lines, duration]);
  const plainTtml = useMemo(() => plainLyrics ? createPlainTtml(plainLyrics) : "", [plainLyrics]);
  const activeTtml = mode === "timed" ? lyrics?.ttml : mode === "line" ? lineSyncedTtml : mode === "plain" ? plainTtml : null;
  const updateScrubber = useCallback(value => {
    const progress = duration > 0 ? Math.max(0, Math.min(100, (value / duration) * 100)) : 0;
    if (scrubberFillRef.current) scrubberFillRef.current.style.transform = `scaleX(${progress / 100})`;
  }, [duration]);
  const seek = useCallback(value => {
    const next = Math.max(0, Math.min(duration, Number(value) || 0));
    playheadRef.current = next;
    setCurrentTime(next);
    updateScrubber(next);
    if (lyricsElement.current) lyricsElement.current.currentTime = next;
  }, [duration, updateScrubber]);

  useEffect(() => {
    if (!modes.some(option => option.value === mode)) setMode(initialMode);
  }, [initialMode, mode, modes]);

  // A newly loaded source can have a different sync level. Reset the display mode
  // for that payload instead of carrying the previous source's word/line mode over.
  useEffect(() => {
    setMode(initialMode);
  }, [lyrics?.ttml, lyrics?.syncLevel, lyrics?.syncedLyrics]);

  useEffect(() => {
    if (!hasTimedLyrics) return;
    playheadRef.current = 0;
    setCurrentTime(0);
    setIsPlaying(true);
    if (lyricsElement.current) lyricsElement.current.currentTime = 0;
  }, [hasTimedLyrics, lyrics?.syncedLyrics, lyrics?.ttml]);

  useEffect(() => {
    if (!activeTtml) return;
    const shadowRoot = lyricsElement.current?.shadowRoot;
    if (!shadowRoot || shadowRoot.querySelector("style[data-offscreen-lyrics]")) return;

    const style = document.createElement("style");
    style.dataset.offscreenLyrics = "";
    style.textContent = `
      .lyrics-container .lyrics-line[data-lyric-viewport="far"]:not(:focus-within) {
        opacity: 0 !important;
      }
      .lyrics-footer .source-info,
      .lyrics-footer .version-info {
        display: none !important;
      }
      .lyrics-footer.lyrics-line {
        padding-bottom: clamp(24px, 12vh, 96px) !important;
      }
    `;
    shadowRoot.append(style);
  }, [activeTtml]);

  useEffect(() => {
    if (!lyricsElement.current || !activeTtml) return;
    const element = lyricsElement.current;
    element.ttml = activeTtml;
    element.currentTime = playheadRef.current;
    element.setAttribute("song-title", song.trackName);
    element.setAttribute("song-artist", song.artistName);
    if (song.collectionName) element.setAttribute("song-album", song.collectionName);
    if (song.trackTimeMillis) element.setAttribute("song-duration", String(song.trackTimeMillis));
    element.setAttribute("autoscroll", "");
    element.setAttribute("interpolate", "");
  }, [activeTtml, mode, song]);

  useEffect(() => {
    updateScrubber(playheadRef.current);
  }, [hasTimedLyrics, mode, playbackHost, updateScrubber]);

  useEffect(() => {
    if (!isPlaying) return undefined;
    let lastTick = performance.now();
    let lastUiUpdate = lastTick;
    let frame = 0;
    const tick = now => {
      const next = Math.min(duration, playheadRef.current + now - lastTick);
      lastTick = now;
      playheadRef.current = next;
      updateScrubber(next);
      // Drive the lyrics renderer on every animation frame. Throttle only the
      // React clock display, not the actual lyric timeline.
      if (lyricsElement.current && mode !== "plain") {
        lyricsElement.current.currentTime = next;
      }
      if (now - lastUiUpdate >= updateInterval || next >= duration) {
        setCurrentTime(next);
        lastUiUpdate = now;
      }
      if (next >= duration) {
        setIsPlaying(false);
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [duration, isPlaying, mode, updateInterval, updateScrubber]);

  useEffect(() => {
    const element = lyricsElement.current;
    if (!element || mode === "plain") return undefined;
    const handleLineClick = event => {
      const timestamp = Number(event.detail?.timestamp);
      if (!Number.isFinite(timestamp)) return;
      seek(timestamp);
      setIsPlaying(true);
    };
    element.addEventListener("line-click", handleLineClick);
    return () => element.removeEventListener("line-click", handleLineClick);
  }, [mode, seek]);

  return (
    <>
      {playbackHost && hasTimedLyrics && mode !== "plain" && createPortal(
        <div className="lyrics-playback" role="group" aria-label="Lyrics playback controls">
          <GlassButton
            className="lyrics-playback-toggle"
            size="sm"
            type="button"
            pull={false}
            aria-label={isPlaying ? "Pause lyrics" : "Play lyrics"}
            aria-pressed={isPlaying}
            title={isPlaying ? "Pause lyrics" : "Play lyrics"}
            icon={<AppIcon name={isPlaying ? "pause" : "play_arrow"} size={16} />}
            iconPosition="start"
            onClick={() => {
              if (!isPlaying && playheadRef.current >= duration) seek(0);
              setIsPlaying(previous => !previous);
            }}
          />
          <time
            className="lyrics-time"
            dateTime={`PT${Math.floor(currentTime / 1000)}S`}
            aria-label={`Elapsed time ${formatDuration(currentTime)}`}
          >
            {formatDuration(currentTime)}
          </time>
          <div className="lyrics-scrubber">
            <div className="lyrics-scrubber-track" aria-hidden="true">
              <div ref={scrubberFillRef} className="lyrics-scrubber-fill" />
            </div>
            <input
              className="lyrics-scrubber-input"
              type="range"
              min="0"
              max={duration}
              step="100"
              value={Math.min(currentTime, duration)}
              aria-label="Seek through lyrics"
              aria-valuetext={`${formatDuration(currentTime)} of ${formatDuration(duration)}`}
              onChange={event => seek(event.currentTarget.value)}
            />
          </div>
        </div>,
        playbackHost
      )}

      <div className="lyrics-controls">
        {modes.length > 1 && (
          <div className="lyrics-mode-control">
            <GlassTabs aria-label="Lyrics display mode" value={mode} onValueChange={value => { setIsPlaying(value !== "plain" && hasTimedLyrics); setMode(value); }} options={modes} size="sm" />
          </div>
        )}
        <div className="lyrics-source-toolbar">
          <LyricsSourcePicker
            sources={sources}
            selectedSource={selectedSource}
            onSelect={source => {
              // Selecting the active source again should not restart an identical
              // request. This also prevents rapid double-clicks from aborting a
              // successful source lookup and replacing it with an empty result.
              if (source === selectedSource) return;
              onSourceSelect(
                source,
                mode === "plain" ? "plain" : mode === "line" || lyrics.syncLevel === "line" ? "line" : "word"
              );
            }}
          />
          {lyrics?.provider !== "adi-lyrics" && (
            <GlassButton className="lyrics-source-submit" size="sm" type="button" onClick={onContribute} icon={<AppIcon name="add" size={14} />} iconPosition="start">Submit lyrics</GlassButton>
          )}
        </div>
      </div>

      {lyrics?.provider === "adi-lyrics" && (
        <p className="lyrics-contributor-credit">
          <span>Contributed by</span>
          <strong>@{lyrics.contributorName || "community contributor"}</strong>
          {lyrics.contributorVerified && <span className="lyrics-contributor-verified" title="Verified Discord contributor"><AppIcon name="verified" size={14} /> Verified</span>}
        </p>
      )}

      {activeTtml ? (
        <div className="am-lyrics-wrap">
          <am-lyrics ref={lyricsElement} song-title={song.trackName} song-artist={song.artistName} font-family="'Allo', system-ui, sans-serif" highlight-color="#fff" line-motion="uniform" no-blur autoscroll interpolate />
        </div>
      ) : (
        <div className="lyrics-empty">
          <AppIcon name="album" size={30} />
          <h3>Lyrics aren’t available yet</h3>
          <p>Try another recording or search using the song title and artist.</p>
        </div>
      )}
    </>
  );
}

function AlbumBackdrop({ song, prefersReducedMotion, performanceProfile }) {
  const source = artworkUrl(song?.artworkUrl100 || song?.artworkUrl, 1200);
  if (!source) return null;

  return (
    <div className="ambient-background" aria-hidden="true">
      <Kawarp
        src={source}
        autoPlay={!prefersReducedMotion && performanceProfile.animateBackdrop}
        warpIntensity={1.0}
        blurPasses={performanceProfile.blurPasses}
        animationSpeed={1.0}
        transitionDuration={1000}
        saturation={1.5}
        tintIntensity={0.15}
        dithering={0.008}
        scale={1.0}
        className="ambient-kawarp"
        style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }}
      />
      <div className="ambient-background-wash" />
    </div>
  );
}

function loadAlbumPalette(source, onPalette) {
  const image = new Image();
  image.crossOrigin = "anonymous";
  image.onload = () => {
    const canvas = document.createElement("canvas");
    canvas.width = 32;
    canvas.height = 32;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) {
      console.error("Could not create a canvas to sample album artwork colors.");
      onPalette(null);
      return;
    }

    try {
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      const hueBins = Array.from({ length: 36 }, () => ({ weight: 0, x: 0, y: 0, saturation: 0 }));
      let count = 0;

      for (let index = 0; index < pixels.length; index += 4) {
        if (pixels[index + 3] < 128) continue;
        const red = pixels[index] / 255;
        const green = pixels[index + 1] / 255;
        const blue = pixels[index + 2] / 255;
        const maximum = Math.max(red, green, blue);
        const minimum = Math.min(red, green, blue);
        const chroma = maximum - minimum;
        const brightness = red * 0.2126 + green * 0.7152 + blue * 0.0722;
        count += 1;
        if (chroma < 0.06 || brightness < 0.08 || brightness > 0.98) continue;

        let hue = 0;
        if (maximum === red) hue = ((green - blue) / chroma) % 6;
        else if (maximum === green) hue = (blue - red) / chroma + 2;
        else hue = (red - green) / chroma + 4;
        hue = (hue * 60 + 360) % 360;

        const lightness = (maximum + minimum) / 2;
        const saturation = chroma / (1 - Math.abs(2 * lightness - 1));
        const weight = saturation * (0.35 + brightness * 0.65);
        const bin = hueBins[Math.floor(hue / 10)];
        const radians = (hue * Math.PI) / 180;
        bin.weight += weight;
        bin.x += Math.cos(radians) * weight;
        bin.y += Math.sin(radians) * weight;
        bin.saturation += saturation * weight;
      }

      if (!count) {
        console.error("Album artwork did not contain usable colors for the app theme.");
        onPalette(null);
        return;
      }

      const dominant = hueBins.reduce((best, bin) => bin.weight > best.weight ? bin : best, hueBins[0]);
      const hue = dominant.weight
        ? (Math.round(Math.atan2(dominant.y, dominant.x) * 180 / Math.PI) + 360) % 360
        : 220;
      const saturation = dominant.weight
        ? Math.round(Math.max(38, Math.min(72, (dominant.saturation / dominant.weight) * 100)))
        : 38;
      onPalette({
        hue,
        saturation
      });
    } catch (error) {
      console.error("Could not sample album artwork colors for the app theme.", error);
      onPalette(null);
    }
  };
  image.onerror = () => {
    console.error("Could not load album artwork colors for the app theme.");
    onPalette(null);
  };
  image.src = source;

  return () => {
    image.onload = null;
    image.onerror = null;
  };
}

function albumThemeStyle(palette) {
  if (!palette) return undefined;
  const { hue, saturation } = palette;
  return {
    "--page": `hsl(${hue} 30% 97%)`,
    "--surface": `hsl(${hue} 24% 99%)`,
    "--surface-muted": `hsl(${hue} 25% 93%)`,
    "--text": `hsl(${hue} 24% 15%)`,
    "--muted": `hsl(${hue} 12% 42%)`,
    "--faint": `hsl(${hue} 10% 49%)`,
    "--line": `hsl(${hue} 20% 15% / .12)`,
    "--accent": `hsl(${hue} ${saturation}% 38%)`,
    "--accent-soft": `hsl(${hue} ${saturation}% 42% / .14)`,
    "--album-hue": String(hue),
    "--album-saturation": `${Math.round(saturation * 0.58)}%`,
    "--loader-hue": `${hue - 35}deg`,
    "--lyrics-accent": `hsl(${hue} ${saturation}% 76%)`,
    colorScheme: "light"
  };
}

function App() {
  const isReviewRoute = window.location.pathname === "/review" || window.location.pathname === "/review/";
  const prefersReducedMotion = useReducedMotion();
  const performanceProfile = useMemo(getDevicePerformanceProfile, []);
  const transition = prefersReducedMotion ? { duration: 0.01 } : smoothTransition;
  const [query, setQuery] = useState("");
  const [results, setResults] = useState([]);
  const [resultKind, setResultKind] = useState("song");
  const [resultHeading, setResultHeading] = useState("Songs");
  const [searchType, setSearchType] = useState("song");
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [topSongs, setTopSongs] = useState([]);
  const [topLoading, setTopLoading] = useState(true);
  const [topError, setTopError] = useState("");
  const [recent, setRecent] = useState(readRecent);
  const [selectedSong, setSelectedSong] = useState(null);
  const [dynamicArtworkUrl, setDynamicArtworkUrl] = useState("");
  const [playbackControlHost, setPlaybackControlHost] = useState(null);
  const [lyrics, setLyrics] = useState(null);
  const [lyricsSources, setLyricsSources] = useState([]);
  const [lyricsProviderStatuses, setLyricsProviderStatuses] = useState([]);
  const [lyricsSource, setLyricsSource] = useState("");
  const [lyricsBusy, setLyricsBusy] = useState(false);
  const [lyricsError, setLyricsError] = useState("");
  const [contributeOpen, setContributeOpen] = useState(false);
  const [contributionLyrics, setContributionLyrics] = useState("");
  const [contributionBusy, setContributionBusy] = useState(false);
  const [contributionMessage, setContributionMessage] = useState("");
  const [contributorName, setContributorName] = useState("");
  const [discordAuth, setDiscordAuth] = useState({ loading: true, configured: false, user: null });
  const [discordAuthMessage, setDiscordAuthMessage] = useState("");
  const contributionValidation = useMemo(() => validateCommunityLyrics(contributionLyrics), [contributionLyrics]);
  const [page, setPage] = useState("home");
  const [notFoundPath, setNotFoundPath] = useState("");
  const [navHidden, setNavHidden] = useState(false);
  const [returnPage, setReturnPage] = useState("home");
  const [lastQuery, setLastQuery] = useState("");
  const pageRef = useRef("home");
  const topbarRef = useRef(null);
  const navHideTimer = useRef(null);
  const searchAbort = useRef(null);
  const searchRetryRef = useRef(null);
  const lyricsAbort = useRef(null);
  const songMetadataAbort = useRef(null);

  const cancelNavHide = useCallback(() => {
    window.clearTimeout(navHideTimer.current);
    navHideTimer.current = null;
  }, []);

  const scheduleNavHide = useCallback(() => {
    cancelNavHide();
    navHideTimer.current = window.setTimeout(() => {
      navHideTimer.current = null;
      const interacting = topbarRef.current?.matches(":hover") ||
        topbarRef.current?.contains(document.activeElement);
      if (!interacting) setNavHidden(true);
    }, 3000);
  }, [cancelNavHide]);

  const revealNav = useCallback(() => {
    setNavHidden(false);
    scheduleNavHide();
  }, [scheduleNavHide]);

  useEffect(() => {
    pageRef.current = page;
  }, [page]);

  useEffect(() => {
    const controller = new AbortController();
    getDiscordSession(controller.signal)
      .then(result => {
        setDiscordAuth({
          loading: false,
          configured: Boolean(result.configured),
          user: result.authenticated && result.user ? result.user : null
        });
        if (result.authenticated && result.user?.displayName) {
          setContributorName(previous => previous.trim() || result.user.displayName);
        }
      })
      .catch(error => {
        if (error.name !== "AbortError") {
          setDiscordAuth({ loading: false, configured: false, user: null });
          setDiscordAuthMessage("Discord sign-in is unavailable in this deployment. You can still submit anonymously.");
        }
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    setDynamicArtworkUrl("");
    if (!selectedSong?.collectionName) return;
    const cached = getCachedDynamicArtwork(selectedSong);
    if (cached?.checked) {
      setDynamicArtworkUrl(cached.url);
      return;
    }
    const controller = new AbortController();
    getDynamicArtwork(selectedSong, controller.signal)
      .then(result => {
        if (controller.signal.aborted) return;
        cacheDynamicArtwork(selectedSong, result);
        setDynamicArtworkUrl(result?.url || "");
      })
      .catch(error => {
        if (error.name !== "AbortError" && !controller.signal.aborted) {
          console.warn("Dynamic artwork lookup failed:", error.message);
        }
      });
    return () => controller.abort();
  }, [selectedSong]);

  useEffect(() => {
    scheduleNavHide();
    return cancelNavHide;
  }, [cancelNavHide, scheduleNavHide]);

  useEffect(() => {
    let previousScrollY = window.scrollY;
    const handleScroll = () => {
      const currentScrollY = window.scrollY;
      const interacting = topbarRef.current?.matches(":hover") ||
        topbarRef.current?.contains(document.activeElement);
      if (currentScrollY < 48 || currentScrollY < previousScrollY - 2) {
        revealNav();
      } else if (currentScrollY > previousScrollY + 2 && !interacting) {
        cancelNavHide();
        setNavHidden(true);
      }
      previousScrollY = currentScrollY;
    };
    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => window.removeEventListener("scroll", handleScroll);
  }, [cancelNavHide, revealNav]);

  useEffect(() => {
    if (prefersReducedMotion) {
      window.scrollTo(0, 0);
      return;
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, [page, prefersReducedMotion]);

  useEffect(() => {
    const controller = new AbortController();
    getTopSongs(controller.signal)
      .then(data => {
        const songs = Array.isArray(data?.results) ? data.results : [];
        cacheSongArtworks(songs);
        setTopSongs(songs);
      })
      .catch(error => { if (error.name !== "AbortError") setTopError(error.message || "Could not load popular songs."); })
      .finally(() => { if (!controller.signal.aborted) setTopLoading(false); });
    return () => controller.abort();
  }, []);

  const handleSearchQueryChange = useCallback(value => {
    setQuery(value);
    setSearchError("");
  }, []);

  const runSearch = useCallback(async (term, type = "song", updateUrl = false) => {
    const value = normalizeSearchQuery(term);
    if (!value) return;
    const safeType = ["song", "album", "artist"].includes(type) ? type : "song";
    searchRetryRef.current = () => runSearch(value, safeType, false);
    searchAbort.current?.abort();
    const controller = new AbortController();
    searchAbort.current = controller;
    setPage("search");
    setLastQuery(value);
    setSearchType(safeType);
    setResultKind(safeType);
    setResultHeading(safeType === "song" ? "Songs" : safeType === "album" ? "Albums" : "Artists");
    setSearchBusy(true);
    setSearchError("");
    setResults([]);
    if (updateUrl) {
      const params = new URLSearchParams({ q: value, type: safeType });
      window.history.pushState({ page: "search" }, "", "/?" + params.toString());
    }
    try {
      const data = await searchMusic(value, controller.signal, safeType);
      if (!Array.isArray(data?.results)) throw new Error("The music catalogue returned an unexpected response.");
      if (safeType === "song") {
        const songs = data.results.map(normalizeSong).filter(Boolean);
        cacheSongArtworks(songs);
        setResults(songs);
      } else {
        setResults(data.results);
      }
    } catch (error) {
      if (error.name !== "AbortError" && !controller.signal.aborted) setSearchError(getSearchErrorMessage(error, "Search failed. Please try again."));
    } finally {
      if (!controller.signal.aborted) setSearchBusy(false);
    }
  }, []);

  const browseArtist = useCallback(async (artist, updateUrl = true) => {
    const id = artist?.artistId || artist?.id;
    if (!id) {
      searchRetryRef.current = null;
      searchAbort.current?.abort();
      searchAbort.current = null;
      setSearchBusy(false);
      setResults([]);
      setSearchError("This artist does not have a catalogue ID.");
      setPage("search");
      return;
    }
    searchRetryRef.current = () => browseArtist(artist, false);
    searchAbort.current?.abort();
    const controller = new AbortController();
    searchAbort.current = controller;
    const name = catalogTitle(artist, "artist");
    setPage("search");
    setSearchBusy(true);
    setSearchError("");
    setResults([]);
    setResultKind("album");
    setResultHeading("Albums by " + name);
    setSearchType("album");
    setLastQuery(name);
    if (updateUrl) window.history.pushState({ page: "search" }, "", "/?q=" + encodeURIComponent(name) + "&type=album");
    try {
      const data = await getArtistAlbums(id, controller.signal);
      const albums = (Array.isArray(data?.results) ? data.results : []).filter(item => item?.collectionId || item?.collectionName || item?.album);
      setResults(albums);
    } catch (error) {
      if (error.name !== "AbortError" && !controller.signal.aborted) setSearchError(getSearchErrorMessage(error, "Could not load this artist’s albums."));
    } finally {
      if (!controller.signal.aborted) setSearchBusy(false);
    }
  }, []);

  const browseAlbum = useCallback(async (album, updateUrl = true) => {
    const id = album?.collectionId || album?.id;
    if (!id) {
      searchRetryRef.current = null;
      searchAbort.current?.abort();
      searchAbort.current = null;
      setSearchBusy(false);
      setResults([]);
      setSearchError("This album does not have a catalogue ID.");
      setPage("search");
      return;
    }
    searchRetryRef.current = () => browseAlbum(album, false);
    searchAbort.current?.abort();
    const controller = new AbortController();
    searchAbort.current = controller;
    const name = catalogTitle(album, "album");
    setPage("search");
    setSearchBusy(true);
    setSearchError("");
    setResults([]);
    setResultKind("song");
    setResultHeading(name);
    setSearchType("song");
    setLastQuery(name);
    if (updateUrl) window.history.pushState({ page: "search" }, "", "/?q=" + encodeURIComponent(name) + "&type=song");
    try {
      const data = await getAlbumTracks(id, controller.signal);
      const songs = (Array.isArray(data?.results) ? data.results : []).filter(item => item?.trackId || item?.trackName || item?.track);
      const normalizedSongs = songs.map(normalizeSong).filter(Boolean);
      cacheSongArtworks(normalizedSongs, album);
      setResults(normalizedSongs);
    } catch (error) {
      if (error.name !== "AbortError" && !controller.signal.aborted) setSearchError(getSearchErrorMessage(error, "Could not load this album’s tracks."));
    } finally {
      if (!controller.signal.aborted) setSearchBusy(false);
    }
  }, []);

  const submitLyrics = useCallback(async event => {
    event.preventDefault();
    if (!selectedSong || contributionBusy) return;
    const displayName = discordAuth.user?.username || "";
    if (displayName.length > 60) {
      setContributionMessage("Contributor names must be 60 characters or fewer.");
      return;
    }
    const validation = validateCommunityLyrics(contributionLyrics);
    if (!validation.valid) {
      setContributionMessage(validation.message);
      return;
    }
    setContributionBusy(true);
    setContributionMessage("");
    try {
      const result = await submitCommunityLyrics(selectedSong, validation.lyrics, displayName);
      if (result.status === "approved") {
        setLyrics({
          track: selectedSong.trackName,
          artist: selectedSong.artistName,
          album: selectedSong.collectionName,
          plainLyrics: validation.plainLyrics,
          syncedLyrics: validation.syncedLyrics,
          ttml: validation.ttml || null,
          syncLevel: validation.syncLevel || (validation.isLrc ? "line" : "none"),
          duration: validation.duration || null,
          contributorName: displayName,
          contributorVerified: Boolean(discordAuth.user?.verified),
          provider: "adi-lyrics"
        });
        setLyricsSource("adi-lyrics");
        setLyricsSources(previous => previous.includes("adi-lyrics") ? previous : [...previous, "adi-lyrics"]);
        setLyricsError("");
        setContributeOpen(false);
        setContributionLyrics("");
        setContributionMessage("Lyrics automatically accepted. Confidence: 100%.");
      } else {
        setContributionMessage(result.message || `Submission queued for manual review. Confidence: ${Math.round((result.confidence || 0) * 100)}%.`);
        setContributeOpen(false);
        setContributionLyrics("");
      }
    } catch (error) {
      setContributionMessage(error.message || "Could not submit lyrics. Please try again.");
    } finally {
      setContributionBusy(false);
    }
  }, [contributionBusy, contributionLyrics, discordAuth.user, selectedSong]);

  const beginDiscordSignIn = () => {
    const returnTo = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    window.location.assign(discordSignInUrl(returnTo));
  };

  const handleDiscordSignOut = async () => {
    try {
      await signOutDiscord();
      setDiscordAuth(previous => ({ ...previous, user: null }));
      setContributorName("");
      setDiscordAuthMessage("");
    } catch (error) {
      setDiscordAuthMessage(error.message || "Could not sign out.");
    }
  };

  const loadLyrics = useCallback(async (song, provider = "", prefer = "word") => {
    const normalized = normalizeSong(song);
    if (!normalized) return;
    const songKey = `${normalized.artistName}\u0000${normalized.trackName}`;
    const activeRequest = lyricsAbort.current;
    if (
      activeRequest && !activeRequest.signal.aborted &&
      activeRequest.songKey === songKey &&
      activeRequest.provider === provider &&
      activeRequest.prefer === prefer
    ) return;
    activeRequest?.abort();
    const controller = new AbortController();
    controller.songKey = songKey;
    controller.provider = provider;
    controller.prefer = prefer;
    lyricsAbort.current = controller;
    setLyricsProviderStatuses([]);
    setLyricsError("");
    setLyricsBusy(true);
    try {
      const data = await getLyrics(normalized, controller.signal, provider, prefer);
      setLyricsProviderStatuses(Array.isArray(data?.providerStatuses) ? data.providerStatuses : []);
      const match = readLyricsPayload(data);
      if (match) {
        setLyrics(match);
        setLyricsSource(match.provider || provider);
      } else if (!provider) {
        setLyricsSource("");
      }
      if (provider) {
        if (match?.provider) {
          setLyricsSources(previous => previous.includes(match.provider) ? previous : [...previous, match.provider]);
        }
      } else {
        const reportedSources = Array.isArray(data?.sources) ? data.sources : [];
        const matchedSource = match?.provider ? [match.provider] : [];
        setLyricsSources([...new Set([...reportedSources, ...matchedSource])]);
      }
      if (!match) setLyricsError("No lyrics provider returned a matching result for this recording.");
    } catch (error) {
      if (error.name !== "AbortError" && !controller.signal.aborted) setLyricsError(error.message || "Lyrics could not be loaded.");
    } finally {
      if (!controller.signal.aborted && lyricsAbort.current === controller) {
        lyricsAbort.current = null;
        setLyricsBusy(false);
      }
    }
  }, []);

  const selectSong = useCallback((song, updateUrl = true) => {
    const normalized = normalizeSong(song);
    if (!normalized) return;
    songMetadataAbort.current?.abort();
    cacheSongArtworks([normalized]);
    if (pageRef.current !== "lyrics") setReturnPage(pageRef.current === "search" ? "search" : "home");
    setQuery("");
    setSelectedSong(normalized);
    setLyrics(null);
    setLyricsError("");
    setLyricsSource("");
    setLyricsSources([]);
    setLyricsProviderStatuses([]);
    setPage("lyrics");
    if (updateUrl) {
      window.history.pushState({ page: "lyrics" }, "", songPath(normalized));
    }
    setRecent(previous => {
      const next = dedupeRecentSongs([normalized, ...previous]);
      try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)); } catch {}
      return next;
    });
    void loadLyrics(normalized);
  }, [loadLyrics]);

  useEffect(() => {
    const openFromLocation = () => {
      songMetadataAbort.current?.abort();
      const params = new URLSearchParams(window.location.search);
      const discordResult = params.get("discord");
      if (discordResult) {
        params.delete("discord");
        const query = params.toString();
        const nextUrl = `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`;
        window.history.replaceState(window.history.state, "", nextUrl);
        setContributeOpen(true);
        setDiscordAuthMessage(
          discordResult === "connected" ? "" :
            discordResult === "denied" ? "Discord sign-in was cancelled." :
              discordResult === "invalid_state" ? "Sign-in expired. Please try again." :
                "Discord sign-in could not be completed. Please try again."
        );
        if (discordResult === "connected") setContributionMessage("");
      }
      const pathSong = songFromPath(window.location.pathname);
      const track = pathSong?.trackName || params.get("track");
      const artist = pathSong?.artistName || params.get("artist");
      if (track && artist) {
        const routeSong = {
          trackName: track,
          artistName: artist,
          collectionName: params.get("album") || "",
          artworkUrl100: params.get("artwork") || "",
          trackId: params.get("id") || null,
          trackTimeMillis: Number(params.get("duration")) || null
        };
        const cachedArtwork = pathSong ? getCachedSongArtwork(routeSong) : null;
        const songToSelect = cachedArtwork ? { ...routeSong, ...cachedArtwork } : routeSong;
        selectSong(songToSelect, false);
        if (pathSong && !cachedArtwork) {
          const controller = new AbortController();
          songMetadataAbort.current = controller;
          getSongMetadata(routeSong, controller.signal)
            .then(result => {
              const metadata = result?.found ? result.metadata : null;
              if (!metadata) return;
              const resolvedSong = normalizeSong({ ...routeSong, ...metadata });
              cacheSongArtworks([resolvedSong]);
              setSelectedSong(current => current &&
                current.trackName === track &&
                current.artistName === artist
                ? resolvedSong
                : current);
            })
            .catch(error => {
              if (error.name !== "AbortError" && !controller.signal.aborted) {
                console.warn("Song metadata lookup failed:", error.message);
              }
            });
        }
      } else if (params.get("q")) {
        runSearch(params.get("q"), params.get("type") || "song", false);
      } else {
        searchAbort.current?.abort();
        lyricsAbort.current?.abort();
        const pathname = window.location.pathname;
        const unknownPath = pathname !== "/" && pathname !== "";
        setNotFoundPath(unknownPath ? pathname : "");
        setPage(unknownPath ? "not-found" : "home");
        setSelectedSong(null);
        setLyrics(null);
        setQuery("");
      }
    };
    openFromLocation();
    window.addEventListener("popstate", openFromLocation);
    return () => window.removeEventListener("popstate", openFromLocation);
  }, [runSearch, selectSong]);

  const goHome = () => {
    searchAbort.current?.abort();
    lyricsAbort.current?.abort();
    songMetadataAbort.current?.abort();
    setPage("home");
    setNotFoundPath("");
    setSelectedSong(null);
    setLyrics(null);
    setLyricsError("");
    setSearchError("");
    setQuery("");
    setResults([]);
    window.history.pushState({ page: "home" }, "", "/");
  };

  const goBackToResults = () => {
    if (returnPage === "search") {
      setPage("search");
      const params = new URLSearchParams({ q: lastQuery || query, type: searchType });
      window.history.pushState({ page: "search" }, "", "/?" + params.toString());
    } else {
      goHome();
    }
  };

  const popularSongs = topSongs.map(item => normalizeSong({
    trackName: item.track,
    artistName: item.artist,
    collectionName: item.album || "",
    artworkUrl100: item.artworkUrl,
    trackId: item.id,
    releaseDate: item.releaseDate,
    trackTimeMillis: item.trackTimeMillis,
    durationMs: item.durationMs,
    duration: item.duration
  })).filter(Boolean);

  const backgroundSong = selectedSong || recent[0] || popularSongs[0];
  const backgroundSource = artworkUrl(backgroundSong?.artworkUrl100 || backgroundSong?.artworkUrl, 1200);
  const [albumPalette, setAlbumPalette] = useState(null);
  const topbarTransition = prefersReducedMotion
    ? { duration: 0.01 }
    : { type: "spring", stiffness: 260, damping: 28, mass: 0.8 };

  useEffect(() => {
    if (!backgroundSource) {
      setAlbumPalette(null);
      return undefined;
    }
    return loadAlbumPalette(backgroundSource, setAlbumPalette);
  }, [backgroundSource]);

  useEffect(() => {
    const root = document.documentElement;
    const themeStyle = albumThemeStyle(albumPalette);
    const previousTheme = root.getAttribute("data-theme");
    const previousColorScheme = root.style.colorScheme;
    const themeProperties = ["--page", "--surface", "--surface-muted", "--text", "--muted", "--faint", "--line", "--accent", "--accent-soft", "--album-hue", "--album-saturation", "--loader-hue", "--lyrics-accent"];
    const previousProperties = themeProperties.map(property => [property, root.style.getPropertyValue(property)]);

    if (themeStyle) {
      root.dataset.theme = "light";
      for (const [property, value] of Object.entries(themeStyle)) {
        if (property.startsWith("--")) root.style.setProperty(property, value);
      }
      root.style.colorScheme = themeStyle.colorScheme;
    } else {
      root.removeAttribute("data-theme");
      for (const property of themeProperties) root.style.removeProperty(property);
      root.style.colorScheme = "";
    }

    return () => {
      if (previousTheme === null) root.removeAttribute("data-theme");
      else root.setAttribute("data-theme", previousTheme);
      root.style.colorScheme = previousColorScheme;
      for (const [property, value] of previousProperties) {
        if (value) root.style.setProperty(property, value);
        else root.style.removeProperty(property);
      }
    };
  }, [albumPalette]);

  const hasTimedSongLyrics = Boolean(
    (lyrics?.ttml && (lyrics.syncLevel === "line" || lyrics.syncLevel === "word")) ||
    splitLrc(lyrics?.syncedLyrics).length
  );

  if (isReviewRoute) return (
    <Suspense fallback={<main className="review-shell"><div className="review-state"><span className="review-spinner" /><strong>Loading review workspace</strong><p>Preparing the moderation tools.</p></div></main>}>
      <ReviewDashboard />
    </Suspense>
  );

  return (
    <div className={`app-shell${performanceProfile.lowPerformance ? " low-performance" : ""}`}>
      <AlbumBackdrop song={backgroundSong} prefersReducedMotion={prefersReducedMotion} performanceProfile={performanceProfile} />
      <motion.header
        ref={topbarRef}
        className={`topbar${navHidden ? " is-hidden" : ""}`}
        animate={{ y: navHidden ? -76 : 0, scale: navHidden ? 0.98 : 1, opacity: navHidden ? 0 : 1 }}
        transition={topbarTransition}
        onPointerEnter={revealNav}
        onPointerLeave={scheduleNavHide}
        onFocusCapture={() => {
          cancelNavHide();
          setNavHidden(false);
        }}
        onBlurCapture={event => {
          if (!event.currentTarget.contains(event.relatedTarget)) scheduleNavHide();
        }}
      >
        <span className="topbar-blur-stack" aria-hidden="true">
          <span className="topbar-blur-layer" />
          <span className="topbar-blur-layer" />
          <span className="topbar-blur-layer" />
          <span className="topbar-blur-layer" />
          <span className="topbar-blur-layer" />
          <span className="topbar-blur-layer" />
        </span>
        <button type="button" className="brand" onClick={goHome} aria-label="Lyrics home">
          <img src="/favicon.svg" alt="" />
        </button>
        <div className="topbar-actions">
          {discordAuth.user?.isReviewer && <GlassButton asChild size="sm" className="api-link" pull={false} icon={<AppIcon name="shield_person" size={14} />}><a href="/review">Review</a></GlassButton>}
          <GlassButton asChild size="sm" className="api-link" pull={false} icon={<AppIcon name="arrow_outward" size={14} />}>
            <a href="/api">API</a>
          </GlassButton>
        </div>
      </motion.header>
      <div className="topbar-reveal-zone" aria-hidden="true" onPointerEnter={revealNav} />

      <main>
        <AnimatePresence mode="wait" initial={false}>
          {page === "home" && (
            <motion.section key="home" className="home-view" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -2 }} transition={transition}>
              <div className="hero">
                <div className="hero-copy">
                  <h1>Search lyrics.</h1>
                  <p className="hero-description">Find lyrics by song, artist, or album.</p>
                </div>
                <SearchBox
                  onChange={handleSearchQueryChange}
                  onSelect={selectSong}
                  onSearch={(term, type) => runSearch(term, type, true)}
                  onBrowseAlbum={browseAlbum}
                  onBrowseArtist={browseArtist}
                />
              </div>

              {recent.length > 0 && (
                <section className="content-section recent-section">
                  <div className="section-heading"><h2>Recently opened</h2></div>
                  <div className="song-list">
                    <AnimatePresence initial={false}>
                      {recent.slice(0, 4).map((song, index) => <SongRow key={song.trackId || song.trackName + "-" + index} song={song} onSelect={selectSong} />)}
                    </AnimatePresence>
                  </div>
                </section>
              )}

              <section className="content-section popular-section">
                <div className="section-heading"><h2>Popular</h2></div>
                {topLoading ? (
                  <div className="song-list skeleton-list" role="status" aria-label="Loading popular music">
                    {Array.from({ length: 4 }, (_, index) => (
                      <div className="song-skeleton" aria-hidden="true" key={index}>
                        <span className="skeleton-artwork" />
                        <span className="skeleton-copy"><i /><i /></span>
                      </div>
                    ))}
                  </div>
                ) : popularSongs.length === 0 ? (
                  <div className="state-panel"><AppIcon name="album" size={25} /><h3>Popular music is unavailable</h3><p>{topError || "The music catalogue did not return chart entries."}</p></div>
                ) : (
                  <div className="song-list">
                    <AnimatePresence initial={false}>
                      {popularSongs.slice(0, 8).map((song, index) => <SongRow key={song.trackId || song.trackName + "-" + index} song={song} onSelect={selectSong} />)}
                    </AnimatePresence>
                  </div>
                )}
              </section>
            </motion.section>
          )}

          {page === "search" && (
            <motion.section key="search" className="search-view" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -2 }} transition={transition}>
              <div className="search-page-heading">
                <GlassButton size="sm" className="back-link" type="button" onClick={goHome} icon={<AppIcon name="arrow_back" size={14} />} iconPosition="start">Discover</GlassButton>
                <h1>{resultHeading}</h1>
                <p className="search-count">{searchBusy ? "Searching…" : results.length + (resultKind === "song" ? " songs" : resultKind === "album" ? " albums" : " artists") + (lastQuery ? " for “" + lastQuery + "”" : "")}</p>
              </div>
              <SearchBox
                compact
                onChange={handleSearchQueryChange}
                onSelect={selectSong}
                onSearch={(term, type) => runSearch(term, type, true)}
                onBrowseAlbum={browseAlbum}
                onBrowseArtist={browseArtist}
              />
              {searchError && (
                <div className="state-panel state-error">
                  <AppIcon name="search" size={25} />
                  <h3>Search didn’t work</h3>
                  <p>{searchError}</p>
                  {searchRetryRef.current && <button className="text-action" type="button" onClick={() => searchRetryRef.current?.()}>Try again <AppIcon name="arrow_outward" size={14} /></button>}
                </div>
              )}
              {searchBusy && <div className="loading-state" role="status" aria-label="Searching music"><AppLoader /></div>}
              {!searchBusy && !searchError && results.length === 0 && (
                <div className="state-panel"><AppIcon name="search" size={25} /><h3>No results found</h3><p>Try a different spelling or choose another search layer.</p></div>
              )}
              {!searchBusy && results.length > 0 && (
                <div className="results-panel">
                  <div className="song-list">
                    <AnimatePresence initial={false}>
                      {resultKind === "song"
                        ? results.map((song, index) => <SongRow key={song.trackId || song.trackName + "-" + index} song={song} onSelect={selectSong} />)
                        : results.map((item, index) => <CatalogRow key={(item.artistId || item.collectionId || item.id || catalogTitle(item, resultKind)) + "-" + index} item={item} type={resultKind} onSelect={resultKind === "artist" ? browseArtist : browseAlbum} />)}
                    </AnimatePresence>
                  </div>
                </div>
              )}
            </motion.section>
          )}

          {page === "not-found" && (
            <motion.section key="not-found" className="home-view" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -2 }} transition={transition}>
              <div className="state-panel">
                <AppIcon name="explore_off" size={30} />
                <h3>Page not found</h3>
                <p>There is nothing at <span className="not-found-path">{notFoundPath || "this address"}</span>. It may have moved, or the link may be mistyped.</p>
                <GlassButton className="not-found-home" size="sm" type="button" onClick={goHome} icon={<AppIcon name="arrow_back" size={14} />} iconPosition="start">Back to discover</GlassButton>
              </div>
            </motion.section>
          )}

          {page === "lyrics" && selectedSong && (
            <motion.section key="lyrics" className="lyrics-view" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -2 }} transition={transition}>
              <GlassButton size="sm" className="back-link lyrics-back" type="button" onClick={goBackToResults} icon={<AppIcon name="arrow_back" size={14} />} iconPosition="start">{returnPage === "search" ? "Back to results" : "Discover"}</GlassButton>
              <div className={`lyrics-layout${!lyricsBusy && !lyrics ? " lyrics-layout-empty" : ""}`}>
                <aside className="song-aside">
                  <div className="cover-shadow"><DynamicArtwork song={selectedSong} className="cover-art" size={800} animatedUrl={prefersReducedMotion ? "" : dynamicArtworkUrl} /></div>
                  <div className="song-details">
                    <h1>{selectedSong.trackName}</h1>
                    <p className="song-artist-large">{selectedSong.artistName}</p>
                    {selectedSong.collectionName && <p className="song-album">{selectedSong.collectionName}</p>}
                  </div>
                  {(selectedSong.trackTimeMillis > 0 || hasTimedSongLyrics) && (
                    <div className="song-duration-row">
                      {!hasTimedSongLyrics && selectedSong.trackTimeMillis > 0 && (
                        <span className="song-duration">{formatDuration(selectedSong.trackTimeMillis)}</span>
                      )}
                      <div ref={setPlaybackControlHost} className="song-playback-host" />
                    </div>
                  )}
                </aside>
                <motion.section
                  key={selectedSong.trackId || selectedSong.trackName}
                  className="lyrics-panel"
                  aria-label="Song lyrics"
                  initial={{ opacity: 0, scale: 0.99, y: 6 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  transition={transition}
                >
                  {lyricsBusy && <div className="lyrics-loading" role="status"><AppLoader /><p>Finding lyrics…</p></div>}
                  {!lyricsBusy && lyricsError && (lyricsSources.length > 0 || lyrics) && (
                    <div className="lyrics-source-toolbar">
                      <LyricsSourcePicker
                        sources={lyricsSources}
                        selectedSource={lyricsSource}
                        onSelect={source => loadLyrics(selectedSong, source)}
                      />
                    </div>
                  )}
                  {!lyricsBusy && lyricsError && lyrics && (
                    <p className="lyrics-inline-error" role="alert">
                      {lyricsError} Showing the previous lyrics.
                    </p>
                  )}
                  {!lyricsBusy && !lyrics && selectedSong && (
                    <div className={`lyrics-empty${lyricsError ? " lyrics-empty-error" : ""}`} role={lyricsError ? "alert" : "status"}>
                      <AppIcon name={lyricsError ? "error_outline" : "album"} size={30} />
                      <h3>{lyricsError ? "Lyrics unavailable" : "Lyrics aren’t available yet"}</h3>
                      <p>{lyricsError || "Be the first to add lyrics for this song."}</p>
                      <div className="lyrics-empty-actions">
                        {lyricsError && (
                          <GlassButton className="lyrics-empty-retry" size="sm" type="button" onClick={() => loadLyrics(selectedSong, lyricsSource)} icon={<AppIcon name="arrow_outward" size={14} />} iconPosition="end">
                            Try again
                          </GlassButton>
                        )}
                        <GlassButton className="lyrics-empty-submit" size="sm" type="button" onClick={() => setContributeOpen(true)} icon={<AppIcon name="add" size={14} />} iconPosition="start">Add community lyrics</GlassButton>
                      </div>
                    </div>
                  )}
                  {!lyricsBusy && lyrics && (
                    <motion.div
                      className="lyrics-body"
                      initial={{ opacity: 0, y: 12 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={transition}
                    >
                      <LyricsBody
                        key={selectedSong.trackId || selectedSong.trackName}
                        lyrics={lyrics}
                        song={selectedSong}
                        sources={lyricsSources}
                        selectedSource={lyricsSource}
                        onSourceSelect={(source, prefer) => loadLyrics(selectedSong, source, prefer)}
                        onContribute={() => setContributeOpen(true)}
                        playbackHost={playbackControlHost}
                        updateInterval={performanceProfile.lyricsUpdateInterval}
                      />
                    </motion.div>
                  )}
                  <GlassDialog open={contributeOpen} onOpenChange={setContributeOpen}>
                    <GlassDialogContent className="community-lyrics-dialog">
                      <div className="community-lyrics-dialog-scroll">
                        <div className="community-lyrics-heading">
                          <div className="community-lyrics-icon"><AppIcon name="lyrics" size={21} /></div>
                          <div>
                            <GlassDialogTitle>Add lyrics</GlassDialogTitle>
                            <GlassDialogDescription>Add the lyrics for this recording. Formatting and reference matches are checked before publication.</GlassDialogDescription>
                          </div>
                        </div>
                        <div className="community-lyrics-track">
                          <Artwork song={selectedSong} size={120} />
                          <div>
                            <strong>{selectedSong.trackName}</strong>
                            <span>{selectedSong.artistName}</span>
                          </div>
                        </div>
                        <form onSubmit={submitLyrics} className="community-lyrics-form">
                          <div className="community-lyrics-contributor">
                            <div className="community-lyrics-contributor-info">
                              {discordAuth.user ? (
                                <>
                                  <span className="community-lyrics-eyebrow">YOUR CONTRIBUTOR ID</span>
                                  <strong className="community-lyrics-permanent-name">@{discordAuth.user.username}</strong>
                                  <p>Your permanent Adi Lyrics username. It stays the same across submissions.</p>
                                </>
                              ) : (
                                <>
                                  <span className="community-lyrics-eyebrow">CONTRIBUTOR</span>
                                  <p>{discordAuth.loading
                                    ? "Checking your Discord sign-in…"
                                    : discordAuthMessage || (discordAuth.configured
                                      ? "Sign in with Discord to claim a permanent username and verified contributor badge."
                                      : "Discord sign-in is unavailable. You can still submit anonymously.")}</p>
                                </>
                              )}
                            </div>
                            {discordAuth.user ? (
                              <div className="community-lyrics-account">
                                <span className="community-lyrics-verified">
                                  <AppIcon name="verified" size={14} />
                                  Verified contributor
                                </span>
                                <GlassButton
                                  className="community-lyrics-auth-button community-lyrics-signout"
                                  size="sm"
                                  type="button"
                                  icon={<AppIcon name="logout" size={13} />}
                                  iconPosition="start"
                                  onClick={handleDiscordSignOut}
                                >
                                  Sign out
                                </GlassButton>
                              </div>
                            ) : (
                              <GlassButton
                                className="community-lyrics-auth-button"
                                size="sm"
                                type="button"
                                disabled={discordAuth.loading || !discordAuth.configured}
                                icon={<AppIcon name="login" size={14} />}
                                iconPosition="start"
                                onClick={beginDiscordSignIn}
                              >
                                Sign in with Discord
                              </GlassButton>
                            )}
                          </div>
                          <div className="community-lyrics-field-heading">
                            <label htmlFor="community-lyrics">Your lyrics</label>
                            <span className={`community-lyrics-format${contributionLyrics.trim() && contributionValidation.valid ? " is-detected" : ""}`}>
                              {contributionLyrics.trim() && contributionValidation.valid
                                ? `DETECTED · ${contributionValidation.format === "plain" ? "PLAIN TEXT" : contributionValidation.format.toUpperCase()}`
                                 : "AUTO-DETECT"}
                            </span>
                          </div>
                          <GlassCard className="community-lyrics-input-glass relative w-full rounded-[18px]">
                            <textarea
                              id="community-lyrics"
                              className="community-lyrics-textarea"
                              value={contributionLyrics}
                              onChange={event => { setContributionLyrics(event.target.value); setContributionMessage(""); }}
                              placeholder="Paste lyrics here…"
                              rows={6}
                              aria-invalid={Boolean(contributionLyrics.trim() && !contributionValidation.valid)}
                              required
                            />
                          </GlassCard>
                          <div className="community-lyrics-meta">
                            <span>{contributionLyrics.length.toLocaleString()} characters · {contributionLyrics.trim() ? contributionLyrics.trim().split(/\n+/).length : 0} lines</span><span>Plain text · LRC · TTML · SRT · VTT · JSON · YAML</span>
                          </div>
                          {contributionLyrics.trim() && !contributionValidation.valid && <p className="community-lyrics-validation" role="alert">{contributionValidation.message}</p>}
                          {contributionMessage && <p className="community-lyrics-message" role="status">{contributionMessage}</p>}
                          <GlassDialogFooter className="community-lyrics-footer">
                            <GlassDialogClose className="community-lyrics-cancel" type="button" onClick={() => setContributeOpen(false)}>Cancel</GlassDialogClose>
                            <GlassButton
                              className="community-lyrics-submit"
                              material="tinted"
                              size="md"
                              type="submit"
                              disabled={contributionBusy || !contributionValidation.valid}
                              icon={<AppIcon name="check" size={14} />}
                              iconPosition="start"
                            >
                              {contributionBusy ? "Saving…" : "Submit lyrics"}
                            </GlassButton>
                          </GlassDialogFooter>
                        </form>
                      </div>
                    </GlassDialogContent>
                  </GlassDialog>
                </motion.section>
              </div>
            </motion.section>
          )}
        </AnimatePresence>
      </main>

      <AnimatePresence>
        {!contributeOpen && contributionMessage && (
          <motion.div className="community-submit-toast" role="status" initial={{ opacity: 0, y: 14, scale: .98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 8, scale: .98 }} transition={smoothTransition}>
            <AppIcon name="check_circle" size={18} />
            <span>{contributionMessage}</span>
            <button type="button" aria-label="Dismiss notification" onClick={() => setContributionMessage("")}><AppIcon name="close" size={18} /></button>
          </motion.div>
        )}
      </AnimatePresence>
      <footer className="footer">
        <a href="https://github.com/adidotzip/lyrics" target="_blank" rel="noreferrer">Open source</a>
        <span>Made with &lt;3 adi</span>
      </footer>
    </div>
  );
}

export default App;