import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import Kawarp from "@kawarp/react";
import {
  Album, ArrowLeft, ArrowUpRight, ChevronRight, Disc3, Moon, Music2,
  FastForward, Pause, Play, Rewind, RotateCcw, Search, Sun, UserRound
} from "lucide-react";
import { GlassButton, GlassTabs } from "@/components/liquid-glass";
import { GlassSearch } from "@/components/liquid-glass/glass-search";
import {
  artworkUrl, getAlbumTracks, getArtistAlbums, getLyrics, getTopSongs,
  normalizeSong, readLyricsPayload, searchMusic, splitLrc
} from "@/lib/api";

const RECENT_KEY = "adi-lyrics-recent-v1";
const THEME_KEY = "adi-lyrics-theme-v1";
const spring = { type: "spring", stiffness: 360, damping: 34, bounce: 0 };

function getStoredTheme() {
  try {
    const value = localStorage.getItem(THEME_KEY);
    return value === "light" || value === "dark" ? value : null;
  } catch {
    return null;
  }
}

function getInitialTheme() {
  const stored = getStoredTheme();
  if (stored) return stored;
  try {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  } catch {
    return "light";
  }
}

function readRecent() {
  try {
    const value = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
    return Array.isArray(value) ? value.slice(0, 6) : [];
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

function Artwork({ song, className = "", size = 600 }) {
  const source = artworkUrl(song?.artworkUrl100 || song?.artworkUrl, size);
  return source
    ? <img className={"artwork " + className} src={source} alt={(song?.trackName || song?.track || "Song") + " artwork"} loading="lazy" />
    : <div className={"artwork artwork-placeholder " + className} role="img" aria-label="Artwork unavailable"><Music2 size={25} strokeWidth={1.5} /></div>;
}

function SongRow({ song: rawSong, onSelect }) {
  const song = normalizeSong(rawSong);
  const prefersReducedMotion = useReducedMotion();
  return (
    <motion.button
      layout
      initial={{ opacity: 0, y: prefersReducedMotion ? 0 : 7 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0 }}
      transition={prefersReducedMotion ? { duration: 0.01 } : spring}
      className="song-row"
      onClick={() => onSelect(song)}
      type="button"
    >
      <Artwork song={song} className="row-artwork" size={180} />
      <span className="song-copy">
        <span className="song-title">{song.trackName}</span>
        <span className="song-subtitle">{song.artistName}{song.collectionName ? " · " + song.collectionName : ""}</span>
      </span>
      <span className="song-meta">{formatDuration(song.trackTimeMillis)}</span>
      <ChevronRight className="row-chevron" size={16} />
    </motion.button>
  );
}

function CatalogRow({ item, type, onSelect }) {
  const title = catalogTitle(item, type);
  const subtitle = type === "artist" ? "Artist · Browse albums" : catalogArtist(item);
  const artwork = {
    trackName: title,
    artistName: catalogArtist(item),
    artworkUrl100: item?.artworkUrl100 || item?.artworkUrl
  };
  return (
    <motion.button layout initial={{ opacity: 0, y: 7 }} animate={{ opacity: 1, y: 0 }} transition={spring} className="song-row" onClick={() => onSelect(item)} type="button">
      <Artwork song={artwork} className="row-artwork" size={180} />
      <span className="song-copy">
        <span className="song-title">{title}</span>
        <span className="song-subtitle">{subtitle}</span>
      </span>
      <span className="song-meta">{type === "artist" ? "Artist" : "Album"}</span>
      <ChevronRight className="row-chevron" size={16} />
    </motion.button>
  );
}

function SearchBox({ onChange, onSelect, onSearch, onBrowseAlbum, onBrowseArtist, compact = false }) {
  async function searchLayer(type, term, signal) {
    const value = term.trim();
    if (!value) return [];
    const data = await searchMusic(value, signal, type);
    const records = Array.isArray(data?.results) ? data.results.slice(0, 7) : [];
    const label = type === "song" ? "songs" : type === "album" ? "albums" : "artists";
    const suggestions = records.map(raw => {
      const item = type === "song" ? normalizeSong(raw) : raw;
      return {
        value: JSON.stringify({ kind: type, item }),
        label: type === "song" ? item.trackName : catalogTitle(item, type),
        description: type === "song" ? item.artistName : type === "album" ? catalogArtist(item) : "Browse albums and tracks",
        keywords: [item?.collectionName, item?.album, item?.artist, item?.artistName].filter(Boolean)
      };
    });
    return [
      {
        value: JSON.stringify({ kind: "search", query: value, type }),
        label: "See all " + label + " for “" + value + "”",
        description: "Open the full " + label + " results"
      },
      ...suggestions
    ];
  }

  return (
    <div className={"search-box" + (compact ? " search-box-compact" : "")} role="search">
      <GlassSearch
        label="Search music"
        placeholder="Search songs, artists or albums"
        className="w-full"
        material="tinted"
        limit={12}
        empty="No matching music"
        onQueryChange={onChange}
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
          { value: "song", label: "Songs", icon: <Music2 size={16} />, search: (term, signal) => searchLayer("song", term, signal) },
          { value: "artist", label: "Artists", icon: <UserRound size={16} />, search: (term, signal) => searchLayer("artist", term, signal) },
          { value: "album", label: "Albums", icon: <Album size={16} />, search: (term, signal) => searchLayer("album", term, signal) }
        ]}
      />
    </div>
  );
}

function LyricsBody({ lyrics, song }) {
  const lyricsElement = useRef(null);
  const playheadRef = useRef(0);
  const lines = useMemo(() => splitLrc(lyrics?.syncedLyrics), [lyrics?.syncedLyrics]);
  const modes = useMemo(() => [
    ...(lyrics?.ttml ? [{ value: "timed", label: lyrics.syncLevel === "line" ? "Synced" : "Word sync" }] : []),
    ...(lyrics?.syncedLyrics ? [{ value: "line", label: "Line sync" }] : []),
    ...(lyrics?.plainLyrics ? [{ value: "plain", label: "Plain" }] : [])
  ], [lyrics]);
  const initialMode = lyrics?.ttml ? "timed" : lyrics?.syncedLyrics ? "line" : "plain";
  const [mode, setMode] = useState(initialMode);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playhead, setPlayhead] = useState(0);
  const lastLineTime = lines.reduce((maximum, line) => Number.isFinite(line.time) ? Math.max(maximum, line.time * 1000) : maximum, 0);
  const reportedDuration = Number(lyrics?.duration) > 0 ? Number(lyrics.duration) * 1000 : 0;
  const duration = song.trackTimeMillis || reportedDuration || (lastLineTime ? lastLineTime + 8000 : 180000);
  const canPreview = Boolean(lyrics?.ttml || lines.some(line => Number.isFinite(line.time)));

  const seek = useCallback(value => {
    const next = Math.max(0, Math.min(duration, Number(value) || 0));
    playheadRef.current = next;
    setPlayhead(next);
    if (lyricsElement.current) lyricsElement.current.currentTime = next;
  }, [duration]);

  useEffect(() => {
    if (!modes.some(option => option.value === mode)) setMode(initialMode);
  }, [initialMode, mode, modes]);

  useEffect(() => {
    if (!lyricsElement.current || !lyrics?.ttml || mode !== "timed") return;
    const element = lyricsElement.current;
    element.ttml = lyrics.ttml;
    element.currentTime = playheadRef.current;
    element.setAttribute("song-title", song.trackName);
    element.setAttribute("song-artist", song.artistName);
    if (song.collectionName) element.setAttribute("song-album", song.collectionName);
    if (song.trackTimeMillis) element.setAttribute("song-duration", String(song.trackTimeMillis));
    element.setAttribute("autoscroll", "");
    element.setAttribute("interpolate", "");
  }, [lyrics, mode, song]);

  useEffect(() => {
    if (!isPlaying) return undefined;
    let lastTick = performance.now();
    let frame = 0;
    let lastPaint = 0;
    const tick = now => {
      const next = Math.min(duration, playheadRef.current + now - lastTick);
      lastTick = now;
      playheadRef.current = next;
      if (lyricsElement.current && mode === "timed") lyricsElement.current.currentTime = next;
      if (now - lastPaint > 75 || next >= duration) {
        setPlayhead(next);
        lastPaint = now;
      }
      if (next >= duration) {
        setIsPlaying(false);
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [duration, isPlaying, mode]);

  useEffect(() => {
    const element = lyricsElement.current;
    if (!element || mode !== "timed") return undefined;
    const handleLineClick = event => {
      const timestamp = Number(event.detail?.timestamp);
      if (!Number.isFinite(timestamp)) return;
      seek(timestamp);
      setIsPlaying(true);
    };
    element.addEventListener("line-click", handleLineClick);
    return () => element.removeEventListener("line-click", handleLineClick);
  }, [mode, seek]);

  const togglePreview = () => {
    if (isPlaying) {
      setIsPlaying(false);
      return;
    }
    if (playheadRef.current >= duration) seek(0);
    setIsPlaying(true);
  };

  const activeLine = lines.reduce((current, line, index) => {
    return Number.isFinite(line.time) && line.time * 1000 <= playhead ? index : current;
  }, -1);

  return (
    <>
      {modes.length > 1 && (
        <div className="lyrics-mode-control">
          <GlassTabs aria-label="Lyrics display mode" value={mode} onValueChange={value => { setIsPlaying(false); setMode(value); }} options={modes} size="sm" />
        </div>
      )}

      {canPreview && mode !== "plain" && (
        <section className="lyrics-player" aria-label="Timed lyrics preview">
          <div className="player-heading">
            <div className="player-heading-copy">
              <span className="player-kicker">LYRICS PREVIEW</span>
              <span className="player-sync-type">{mode === "timed" ? "Word-by-word sync" : "Line-by-line sync"}</span>
            </div>
            <span className={"player-status" + (isPlaying ? " is-playing" : "")}>{isPlaying ? "Playing" : "Paused"}</span>
          </div>
          <div className="player-controls">
            <div className="player-transport">
              <button className="player-skip" type="button" onClick={() => seek(playheadRef.current - 10000)} aria-label="Back ten seconds" title="Back 10 seconds">
                <Rewind size={17} />
              </button>
              <GlassButton
                size="lg"
                material="tinted"
                className="preview-toggle"
                type="button"
                onClick={togglePreview}
                aria-label={isPlaying ? "Pause lyrics preview" : "Play lyrics preview"}
                aria-pressed={isPlaying}
                icon={isPlaying ? <Pause size={20} /> : <Play size={20} />}
              />
              <button className="player-skip" type="button" onClick={() => seek(playheadRef.current + 10000)} aria-label="Forward ten seconds" title="Forward 10 seconds">
                <FastForward size={17} />
              </button>
            </div>
            <div className="preview-timeline">
              <input
                type="range"
                min="0"
                max={duration}
                step="100"
                value={Math.min(playhead, duration)}
                onChange={event => seek(event.target.value)}
                aria-label="Seek through lyric preview"
              />
              <div className="preview-times">
                <span>{formatDuration(playhead)}</span>
                <span>{formatDuration(duration)}</span>
              </div>
            </div>
          </div>
          <p className="player-footnote">Move through the lyrics without playing audio. Select any synced line to jump to it.</p>
        </section>
      )}

      {mode === "timed" && lyrics?.ttml ? (
        <div className="am-lyrics-wrap">
          <am-lyrics ref={lyricsElement} song-title={song.trackName} song-artist={song.artistName} autoscroll interpolate />
        </div>
      ) : mode === "line" && lines.length ? (
        <div className="fallback-lyrics">
          {lines.map((line, index) => {
            const isTimed = Number.isFinite(line.time);
            const className = "lyric-line" + (index === activeLine ? " is-current" : "") + (isTimed && index < activeLine ? " is-past" : "");
            return isTimed
              ? <button className={className} type="button" key={line.id} onClick={() => { seek(line.time * 1000); setIsPlaying(true); }}>{line.text}</button>
              : <p className={className} key={line.id}>{line.text}</p>;
          })}
        </div>
      ) : mode === "plain" && lyrics?.plainLyrics ? (
        <div className="fallback-lyrics plain-lyrics">
          {lyrics.plainLyrics.split(/\r?\n/).map((line, index) => <p key={index}>{line || "\u00a0"}</p>)}
        </div>
      ) : (
        <div className="lyrics-empty">
          <Disc3 size={30} strokeWidth={1.4} />
          <h3>Lyrics aren’t available yet</h3>
          <p>Try another recording or search using the song title and artist.</p>
        </div>
      )}
      {!canPreview && lyrics?.plainLyrics && <p className="preview-unavailable">Playback preview needs timed lyrics for this track.</p>}
    </>
  );
}

function AlbumBackdrop({ song, prefersReducedMotion }) {
  const source = artworkUrl(song?.artworkUrl100 || song?.artworkUrl, 1200);
  if (!source) return null;

  return (
    <div className="ambient-background" aria-hidden="true">
      <Kawarp
        src={source}
        autoPlay={!prefersReducedMotion}
        warpIntensity={0.68}
        blurPasses={20}
        animationSpeed={0.38}
        transitionDuration={1100}
        saturation={1.22}
        tintIntensity={0.18}
        dithering={0.006}
        className="ambient-kawarp"
        style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }}
      />
      <div className="ambient-background-wash" />
    </div>
  );
}

function App() {
  const prefersReducedMotion = useReducedMotion();
  const transition = prefersReducedMotion ? { duration: 0.01 } : spring;
  const [theme, setTheme] = useState(getInitialTheme);
  const [manualTheme, setManualTheme] = useState(() => getStoredTheme() !== null);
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
  const [lyrics, setLyrics] = useState(null);
  const [lyricsBusy, setLyricsBusy] = useState(false);
  const [lyricsError, setLyricsError] = useState("");
  const [page, setPage] = useState("home");
  const [returnPage, setReturnPage] = useState("home");
  const [lastQuery, setLastQuery] = useState("");
  const pageRef = useRef("home");
  const searchAbort = useRef(null);
  const lyricsAbort = useRef(null);

  useEffect(() => {
    pageRef.current = page;
  }, [page]);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
    try {
      if (manualTheme) localStorage.setItem(THEME_KEY, theme);
      else localStorage.removeItem(THEME_KEY);
    } catch {}
  }, [manualTheme, theme]);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const updateFromSystem = event => {
      if (!manualTheme) setTheme(event.matches ? "dark" : "light");
    };
    media.addEventListener?.("change", updateFromSystem);
    return () => media.removeEventListener?.("change", updateFromSystem);
  }, [manualTheme]);

  useEffect(() => {
    const controller = new AbortController();
    getTopSongs(controller.signal)
      .then(data => setTopSongs(Array.isArray(data?.results) ? data.results : []))
      .catch(error => { if (error.name !== "AbortError") setTopError(error.message || "Could not load popular songs."); })
      .finally(() => { if (!controller.signal.aborted) setTopLoading(false); });
    return () => controller.abort();
  }, []);

  const runSearch = useCallback(async (term, type = "song", updateUrl = false) => {
    const value = term.trim();
    if (!value) return;
    const safeType = ["song", "album", "artist"].includes(type) ? type : "song";
    searchAbort.current?.abort();
    const controller = new AbortController();
    searchAbort.current = controller;
    setPage("search");
    setQuery(value);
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
      setResults(safeType === "song" ? data.results.map(normalizeSong).filter(Boolean) : data.results);
    } catch (error) {
      if (error.name !== "AbortError" && !controller.signal.aborted) setSearchError(error.message || "Search failed. Please try again.");
    } finally {
      if (!controller.signal.aborted) setSearchBusy(false);
    }
  }, []);

  const browseArtist = useCallback(async artist => {
    const id = artist?.artistId || artist?.id;
    if (!id) {
      setSearchError("This artist does not have a catalogue ID.");
      setPage("search");
      return;
    }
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
    setQuery(name);
    window.history.pushState({ page: "search" }, "", "/?q=" + encodeURIComponent(name) + "&type=album");
    try {
      const data = await getArtistAlbums(id, controller.signal);
      const albums = (Array.isArray(data?.results) ? data.results : []).filter(item => item?.collectionId || item?.collectionName || item?.album);
      setResults(albums);
    } catch (error) {
      if (error.name !== "AbortError" && !controller.signal.aborted) setSearchError(error.message || "Could not load this artist’s albums.");
    } finally {
      if (!controller.signal.aborted) setSearchBusy(false);
    }
  }, []);

  const browseAlbum = useCallback(async album => {
    const id = album?.collectionId || album?.id;
    if (!id) {
      setSearchError("This album does not have a catalogue ID.");
      setPage("search");
      return;
    }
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
    setQuery(name);
    window.history.pushState({ page: "search" }, "", "/?q=" + encodeURIComponent(name) + "&type=song");
    try {
      const data = await getAlbumTracks(id, controller.signal);
      const songs = (Array.isArray(data?.results) ? data.results : []).filter(item => item?.trackId || item?.trackName || item?.track);
      setResults(songs.map(normalizeSong).filter(Boolean));
    } catch (error) {
      if (error.name !== "AbortError" && !controller.signal.aborted) setSearchError(error.message || "Could not load this album’s tracks.");
    } finally {
      if (!controller.signal.aborted) setSearchBusy(false);
    }
  }, []);

  const selectSong = useCallback(async (song, updateUrl = true) => {
    const normalized = normalizeSong(song);
    if (!normalized) return;
    if (pageRef.current !== "lyrics") setReturnPage(pageRef.current === "search" ? "search" : "home");
    lyricsAbort.current?.abort();
    const controller = new AbortController();
    lyricsAbort.current = controller;
    setSelectedSong(normalized);
    setLyrics(null);
    setLyricsError("");
    setLyricsBusy(true);
    setPage("lyrics");
    if (updateUrl) {
      const params = new URLSearchParams({ track: normalized.trackName, artist: normalized.artistName });
      if (normalized.trackId) params.set("id", String(normalized.trackId));
      if (normalized.collectionName) params.set("album", normalized.collectionName);
      if (normalized.artworkUrl100) params.set("artwork", normalized.artworkUrl100);
      if (normalized.trackTimeMillis) params.set("duration", String(normalized.trackTimeMillis));
      window.history.pushState({ page: "lyrics" }, "", "/?" + params.toString());
    }
    setRecent(previous => {
      const next = [normalized, ...previous.filter(item => item.trackId !== normalized.trackId || item.trackName !== normalized.trackName)].slice(0, 6);
      try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)); } catch {}
      return next;
    });
    try {
      const data = await getLyrics(normalized, controller.signal);
      const match = readLyricsPayload(data);
      setLyrics(match);
      if (!match) setLyricsError("No lyrics provider returned a matching result for this recording.");
    } catch (error) {
      if (error.name !== "AbortError" && !controller.signal.aborted) setLyricsError(error.message || "Lyrics could not be loaded.");
    } finally {
      if (!controller.signal.aborted) setLyricsBusy(false);
    }
  }, []);

  useEffect(() => {
    const openFromLocation = () => {
      const params = new URLSearchParams(window.location.search);
      const track = params.get("track");
      const artist = params.get("artist");
      if (track && artist) {
        selectSong({
          trackName: track,
          artistName: artist,
          collectionName: params.get("album") || "",
          artworkUrl100: params.get("artwork") || "",
          trackId: params.get("id") || null,
          trackTimeMillis: Number(params.get("duration")) || null
        }, false);
      } else if (params.get("q")) {
        runSearch(params.get("q"), params.get("type") || "song", false);
      } else {
        searchAbort.current?.abort();
        lyricsAbort.current?.abort();
        setPage("home");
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
    setPage("home");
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
    trackTimeMillis: item.trackTimeMillis
  })).filter(Boolean);

  const toggleTheme = () => {
    setManualTheme(true);
    setTheme(current => current === "dark" ? "light" : "dark");
  };

  const backgroundSong = selectedSong || recent[0] || popularSongs[0];

  return (
    <div className="app-shell">
      <AlbumBackdrop song={backgroundSong} prefersReducedMotion={prefersReducedMotion} />
      <header className="topbar">
        <button type="button" className="brand" onClick={goHome} aria-label="Lyrics home">lyrics<span>.</span></button>
        <div className="top-actions">
          <GlassButton
            size="md"
            material="tinted"
            className="theme-toggle"
            type="button"
            onClick={toggleTheme}
            aria-label={theme === "dark" ? "Switch to light appearance" : "Switch to dark appearance"}
            title={theme === "dark" ? "Light appearance" : "Dark appearance"}
            icon={theme === "dark" ? <Sun size={17} /> : <Moon size={17} />}
          />
          <a className="api-link" href="https://github.com/adidotzip/lyrics" target="_blank" rel="noreferrer">API <ArrowUpRight size={14} /></a>
        </div>
      </header>

      <main>
        <AnimatePresence mode="wait" initial={false}>
          {page === "home" && (
            <motion.section key="home" className="home-view" initial={{ opacity: 0, y: prefersReducedMotion ? 0 : 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={transition}>
              <div className="hero">
                <SearchBox
                  onChange={setQuery}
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
                    {recent.slice(0, 4).map((song, index) => <SongRow key={song.trackId || song.trackName + "-" + index} song={song} onSelect={selectSong} />)}
                  </div>
                </section>
              )}

              <section className="content-section popular-section">
                <div className="section-heading"><h2>Popular</h2></div>
                {topLoading ? (
                  <div className="loading-state" role="status" aria-label="Loading popular music"><img className="app-loader" src="/loading.svg" alt="" width="48" height="48" /></div>
                ) : popularSongs.length === 0 ? (
                  <div className="state-panel"><Disc3 size={25} /><h3>Popular music is unavailable</h3><p>{topError || "The music catalogue did not return chart entries."}</p></div>
                ) : (
                  <div className="song-list">
                    {popularSongs.slice(0, 8).map((song, index) => <SongRow key={song.trackId || song.trackName + "-" + index} song={song} onSelect={selectSong} />)}
                  </div>
                )}
              </section>
            </motion.section>
          )}

          {page === "search" && (
            <motion.section key="search" className="search-view" initial={{ opacity: 0, y: prefersReducedMotion ? 0 : 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={transition}>
              <div className="search-page-heading">
                <button className="back-link" type="button" onClick={goHome}><ArrowLeft size={16} /> Discover</button>
                <h1>{resultHeading}</h1>
                <p className="search-count">{searchBusy ? "Searching…" : results.length + (resultKind === "song" ? " songs" : resultKind === "album" ? " albums" : " artists") + (lastQuery ? " for “" + lastQuery + "”" : "")}</p>
              </div>
              <SearchBox
                compact
                onChange={setQuery}
                onSelect={selectSong}
                onSearch={(term, type) => runSearch(term, type, true)}
                onBrowseAlbum={browseAlbum}
                onBrowseArtist={browseArtist}
              />
              {searchError && (
                <div className="state-panel state-error">
                  <Search size={25} />
                  <h3>Search didn’t work</h3>
                  <p>{searchError}</p>
                  <button className="text-action" type="button" onClick={() => runSearch(lastQuery || query, searchType, false)}>Try again <ArrowUpRight size={14} /></button>
                </div>
              )}
              {searchBusy && <div className="loading-state" role="status" aria-label="Searching music"><img className="app-loader" src="/loading.svg" alt="" width="48" height="48" /></div>}
              {!searchBusy && !searchError && results.length === 0 && (
                <div className="state-panel"><Search size={25} /><h3>No results found</h3><p>Try a different spelling or choose another search layer.</p></div>
              )}
              {!searchBusy && results.length > 0 && (
                <div className="results-panel">
                  <div className="song-list">
                    {resultKind === "song"
                      ? results.map((song, index) => <SongRow key={song.trackId || song.trackName + "-" + index} song={song} onSelect={selectSong} />)
                      : results.map((item, index) => <CatalogRow key={(item.artistId || item.collectionId || item.id || catalogTitle(item, resultKind)) + "-" + index} item={item} type={resultKind} onSelect={resultKind === "artist" ? browseArtist : browseAlbum} />)}
                  </div>
                </div>
              )}
            </motion.section>
          )}

          {page === "lyrics" && selectedSong && (
            <motion.section key="lyrics" className="lyrics-view" initial={{ opacity: 0, y: prefersReducedMotion ? 0 : 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={transition}>
              <button className="back-link lyrics-back" type="button" onClick={goBackToResults}><ArrowLeft size={16} /> {returnPage === "search" ? "Back to results" : "Discover"}</button>
              <div className="lyrics-layout">
                <aside className="song-aside">
                  <div className="cover-shadow"><Artwork song={selectedSong} className="cover-art" size={800} /></div>
                  <div className="song-details">
                    <h1>{selectedSong.trackName}</h1>
                    <p className="song-artist-large">{selectedSong.artistName}</p>
                    {selectedSong.collectionName && <p className="song-album">{selectedSong.collectionName}</p>}
                    {selectedSong.trackTimeMillis > 0 && <span className="song-duration">{formatDuration(selectedSong.trackTimeMillis)}</span>}
                  </div>
                </aside>
                <section className="lyrics-panel" aria-label="Song lyrics">
                  <div className="lyrics-panel-heading">
                    <h2>Lyrics</h2>
                    <span className="lyrics-source">Timed display when available</span>
                  </div>
                  {lyricsBusy && <div className="lyrics-loading" role="status"><img className="app-loader" src="/loading.svg" alt="" width="48" height="48" /><p>Finding lyrics…</p></div>}
                  {!lyricsBusy && lyricsError && (
                    <div className="state-panel state-error">
                      <Disc3 size={26} />
                      <h3>Lyrics unavailable</h3>
                      <p>{lyricsError}</p>
                      <button className="text-action" type="button" onClick={() => selectSong(selectedSong, false)}>Try again <ArrowUpRight size={14} /></button>
                    </div>
                  )}
                  {!lyricsBusy && !lyricsError && lyrics && <LyricsBody key={selectedSong.trackId || selectedSong.trackName} lyrics={lyrics} song={selectedSong} />}
                </section>
              </div>
            </motion.section>
          )}
        </AnimatePresence>
      </main>

      <footer className="footer">
        <a href="https://github.com/adidotzip/lyrics" target="_blank" rel="noreferrer">Open source</a>
        <span>Lyrics, without the clutter.</span>
      </footer>
    </div>
  );
}

export default App;