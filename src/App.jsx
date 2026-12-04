import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  ArrowLeft, ArrowUpRight, AudioLines, ChevronRight, Disc3, Moon,
  Music2, Search, Sun, X
} from "lucide-react";
import { GlassButton, GlassTabs } from "@/components/liquid-glass";
import { GlassSearch } from "@/components/liquid-glass/glass-search";
import {
  artworkUrl, getLyrics, getTopSongs, normalizeSong, readLyricsPayload,
  searchMusic, splitLrc
} from "@/lib/api";

const RECENT_KEY = "adi-lyrics-recent-v1";
const THEME_KEY = "adi-lyrics-theme-v1";
const spring = { type: "spring", stiffness: 360, damping: 33, bounce: 0 };

function getInitialTheme() {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === "light" || saved === "dark") return saved;
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  } catch { return "light"; }
}

function readRecent() {
  try {
    const value = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
    return Array.isArray(value) ? value.slice(0, 8) : [];
  } catch { return []; }
}

function formatDuration(milliseconds) {
  if (!milliseconds) return "";
  const total = Math.floor(milliseconds / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function formatDate(date) {
  if (!date) return "";
  const parsed = new Date(date);
  return Number.isNaN(parsed.getTime()) ? "" : parsed.getFullYear().toString();
}

function Artwork({ song, className = "", size = 600 }) {
  const source = artworkUrl(song?.artworkUrl100 || song?.artworkUrl, size);
  return source
    ? <img className={`artwork ${className}`} src={source} alt={`${song?.trackName || song?.track || "Song"} album artwork`} loading="lazy" />
    : <div className={`artwork artwork-placeholder ${className}`} aria-label="Artwork unavailable"><Music2 size={28} strokeWidth={1.5} /></div>;
}

function SongRow({ song: rawSong, onSelect }) {
  const song = normalizeSong(rawSong);
  const prefersReducedMotion = useReducedMotion();
  const rowTransition = prefersReducedMotion ? { duration: 0.01 } : spring;
  return (
    <motion.button layout initial={{ opacity: 0, y: prefersReducedMotion ? 0 : 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: prefersReducedMotion ? 0 : -5 }} transition={rowTransition} className="song-row" onClick={() => onSelect(song)} type="button">
      <Artwork song={song} className="row-artwork" size={200} />
      <span className="song-copy">
        <span className="song-main-line"><span className="song-title">{song.trackName}</span><span className="song-artist-inline">{song.artistName}</span></span>
        <span className="song-subtitle">{song.collectionName || "Single"}{formatDate(song.releaseDate) ? ` · ${formatDate(song.releaseDate)}` : ""}</span>
      </span>
      <span className="song-meta">{formatDuration(song.trackTimeMillis)}</span>
    </motion.button>
  );
}
function SearchBox({ onChange, onSelect, onSearch, compact = false }) {
  return (
    <div className={`search-box ${compact ? "search-box-compact" : ""}`} role="search">
      <GlassSearch
        label="Search music"
        placeholder="Search songs, artists or albums"
        className="w-full"
        material="tinted"
        limit={9}
        empty="No matching music"
        onQueryChange={onChange}
        onAction={item => {
          const result = JSON.parse(item.value);
          if (result.kind === "search") onSearch(result.query);
          else onSelect(result.song);
        }}
        layers={[{
          value: "music",
          label: "Music",
          search: async (term, signal) => {
            const value = term.trim();
            if (!value) return [];
            const data = await searchMusic(value, signal);
            const songs = (Array.isArray(data?.results) ? data.results : [])
              .map(normalizeSong)
              .filter(Boolean)
              .slice(0, 8)
              .map(song => ({
                value: JSON.stringify({ kind: "song", song }),
                label: song.trackName,
                description: song.artistName,
                keywords: [song.collectionName].filter(Boolean)
              }));
            return [
              {
                value: JSON.stringify({ kind: "search", query: value }),
                label: `Search all for “${value}”`,
                description: "View all matching songs",
                keywords: ["all results", "catalog"]
              },
              ...songs
            ];
          }
        }]}
      />
    </div>
  );
}
function LyricsBody({ lyrics, song }) {
  const elementRef = useRef(null);
  const lines = useMemo(() => splitLrc(lyrics?.syncedLyrics), [lyrics?.syncedLyrics]);
  const modes = useMemo(() => [
    ...(lyrics?.ttml ? [{ value: "timed", label: lyrics.syncLevel === "line" ? "Line sync" : "Word sync" }] : []),
    ...(lyrics?.syncedLyrics && lyrics?.syncLevel !== "line" ? [{ value: "line", label: "Line sync" }] : []),
    ...(lyrics?.plainLyrics ? [{ value: "plain", label: "Plain" }] : [])
  ], [lyrics]);
  const [mode, setMode] = useState(() => lyrics?.ttml ? "timed" : lyrics?.syncedLyrics ? "line" : "plain");

  useEffect(() => {
    if (!elementRef.current || !lyrics?.ttml || mode !== "timed") return;
    const element = elementRef.current;
    element.ttml = lyrics.ttml;
    element.setAttribute("song-title", song.trackName);
    element.setAttribute("song-artist", song.artistName);
    if (song.collectionName) element.setAttribute("song-album", song.collectionName);
    if (song.trackTimeMillis) element.setAttribute("song-duration", String(song.trackTimeMillis));
    element.setAttribute("autoscroll", "");
    element.setAttribute("interpolate", "");
  }, [lyrics, song, mode]);

  useEffect(() => {
    if (!modes.some(option => option.value === mode)) {
      setMode(lyrics?.ttml ? "timed" : lyrics?.syncedLyrics ? "line" : "plain");
    }
  }, [lyrics, mode, modes]);

  return (
    <>
      {modes.length > 1 && (
        <div className="lyrics-mode-control">
          <GlassTabs
            aria-label="Lyrics display mode"
            value={mode}
            onValueChange={setMode}
            options={modes}
            size="sm"
          />
        </div>
      )}
      {mode === "timed" && lyrics?.ttml ? (
        <div className="am-lyrics-wrap">
          <am-lyrics ref={elementRef} song-title={song.trackName} song-artist={song.artistName} autoscroll interpolate />
        </div>
      ) : mode === "line" && lines.length ? (
        <div className="fallback-lyrics">{lines.map(line => <p key={line.id}>{line.text}</p>)}</div>
      ) : mode === "plain" && lyrics?.plainLyrics ? (
        <div className="fallback-lyrics plain-lyrics">
          {lyrics.plainLyrics.split(/\r?\n/).map((line, index) => <p key={index}>{line || " "}</p>)}
        </div>
      ) : (
        <div className="lyrics-empty">
          <AudioLines size={34} strokeWidth={1.3} />
          <h3>Lyrics aren’t available yet</h3>
          <p>We couldn’t find a lyrics match for this recording. Try another edition or search for the song title.</p>
        </div>
      )}
    </>
  );
}

function App() {
  const prefersReducedMotion = useReducedMotion();
  const motionTransition = prefersReducedMotion ? { duration: 0.01 } : spring;
  const [theme, setTheme] = useState(getInitialTheme);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState([]);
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
  const [lastQuery, setLastQuery] = useState("");
  const searchAbort = useRef(null);
  const lyricsAbort = useRef(null);
  const debounce = useRef(null);
  const pendingSearch = useRef("");

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem(THEME_KEY, theme);
  }, [theme]);

  useEffect(() => {
    const controller = new AbortController();
    getTopSongs(controller.signal)
      .then(data => setTopSongs(Array.isArray(data?.results) ? data.results : []))
      .catch(error => { if (error.name !== "AbortError") setTopError(error.message); })
      .finally(() => { if (!controller.signal.aborted) setTopLoading(false); });
    return () => controller.abort();
  }, []);

  const runSearch = useCallback(async (term, updateUrl = false) => {
    const value = term.trim();
    if (!value) return;
    clearTimeout(debounce.current);
    pendingSearch.current = value;
    searchAbort.current?.abort();
    const controller = new AbortController();
    searchAbort.current = controller;
    setSearchBusy(true);
    setSearchError("");
    setResults([]);
    setPage("search");
    setLastQuery(value);
    if (updateUrl) {
      const params = new URLSearchParams({ q: value });
      window.history.pushState({ page: "search" }, "", `/?${params}`);
    }
    try {
      const data = await searchMusic(value, controller.signal);
      setResults(Array.isArray(data?.results) ? data.results.map(normalizeSong).filter(Boolean) : []);
      if (!Array.isArray(data?.results)) setSearchError("The music catalog returned an unexpected response.");
    } catch (error) {
      if (error.name !== "AbortError") setSearchError(error.message || "Search failed. Please try again.");
    } finally {
      if (!controller.signal.aborted) setSearchBusy(false);
    }
  }, []);

  useEffect(() => {
    if (page !== "search") return;
    if (!query.trim()) {
      setResults([]);
      setSearchBusy(false);
      return;
    }
    setSearchBusy(true);
    clearTimeout(debounce.current);
    debounce.current = setTimeout(() => {
      if (pendingSearch.current === query.trim()) {
        pendingSearch.current = "";
        return;
      }
      runSearch(query, false);
    }, 360);
    return () => clearTimeout(debounce.current);
  }, [query, page, runSearch]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const q = params.get("q");
    if (q) {
      setQuery(q);
      runSearch(q, false);
    }
    const handlePopState = () => {
      const next = new URLSearchParams(window.location.search);
      if (next.get("q")) {
        setQuery(next.get("q"));
        runSearch(next.get("q"), false);
      } else if (!next.get("track")) {
        setPage("home");
        setSelectedSong(null);
        setLyrics(null);
        setQuery("");
      }
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [runSearch]);

  const selectSong = useCallback(async song => {
    const normalized = normalizeSong(song);
    if (!normalized) return;
    lyricsAbort.current?.abort();
    const controller = new AbortController();
    lyricsAbort.current = controller;
    setSelectedSong(normalized);
    setLyrics(null);
    setLyricsError("");
    setLyricsBusy(true);
    setPage("lyrics");
    const params = new URLSearchParams({ track: normalized.trackName, artist: normalized.artistName });
    if (normalized.trackId) params.set("id", String(normalized.trackId));
    if (normalized.collectionName) params.set("album", normalized.collectionName);
    if (normalized.artworkUrl100) params.set("artwork", normalized.artworkUrl100);
    if (normalized.trackTimeMillis) params.set("duration", String(normalized.trackTimeMillis));
    window.history.pushState({ page: "lyrics" }, "", `/?${params}`);
    setRecent(previous => {
      const next = [normalized, ...previous.filter(item => item.trackId !== normalized.trackId || item.trackName !== normalized.trackName)].slice(0, 8);
      localStorage.setItem(RECENT_KEY, JSON.stringify(next));
      return next;
    });
    try {
      const data = await getLyrics(normalized, controller.signal);
      const match = readLyricsPayload(data);
      setLyrics(match);
      if (!match) setLyricsError("No lyrics provider returned a matching result for this recording.");
    } catch (error) {
      if (error.name !== "AbortError") setLyricsError(error.message || "Lyrics could not be loaded.");
    } finally {
      if (!controller.signal.aborted) setLyricsBusy(false);
    }
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const track = params.get("track");
    const artist = params.get("artist");
    if (!track || !artist) return;
    selectSong({
      trackName: track,
      artistName: artist,
      collectionName: params.get("album") || "",
      artworkUrl100: params.get("artwork") || "",
      trackId: params.get("id") || null,
      trackTimeMillis: Number(params.get("duration")) || null
    });
  }, [selectSong]);

  const goHome = () => {
    searchAbort.current?.abort();
    lyricsAbort.current?.abort();
    setPage("home");
    setSelectedSong(null);
    setLyrics(null);
    setLyricsError("");
    setQuery("");
    setResults([]);
    window.history.pushState({ page: "home" }, "", "/");
  };

  const goBackToSearch = () => {
    const value = lastQuery || query || [selectedSong?.trackName, selectedSong?.artistName].filter(Boolean).join(" ");
    setSelectedSong(null);
    setLyrics(null);
    setQuery(value);
    runSearch(value, true);
  };

  const submitSearch = event => {
    event.preventDefault();
    runSearch(query, true);
  };

  const topAsSongs = topSongs.map(item => normalizeSong({
    trackName: item.track,
    artistName: item.artist,
    collectionName: item.album || "",
    artworkUrl100: item.artworkUrl,
    trackId: item.id,
    releaseDate: item.releaseDate,
    trackViewUrl: item.url
  }));

  return (
    <div className="app-shell">
      <header className="topbar">
        <button type="button" className="brand" onClick={goHome} aria-label="Lyrics home">lyrics<span>.</span></button>
        <nav className="top-nav" aria-label="Main navigation">
          <button type="button" className={page === "home" ? "nav-active" : ""} onClick={goHome}>Discover</button>
          {recent.length > 0 && <button type="button" onClick={() => { setPage("home"); document.getElementById("recent")?.scrollIntoView({ behavior: "smooth" }); }}>Recently explored</button>}
        </nav>
        <div className="top-actions">
          <GlassButton
            size="md"
            material="tinted"
            className="theme-toggle w-10 !px-0"
            type="button"
            onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
            aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
            icon={theme === "dark" ? <Sun /> : <Moon />}
          />
          <a className="api-link" href="https://github.com/adidotzip/lyrics" target="_blank" rel="noreferrer">API <ArrowUpRight size={14} /></a>
        </div>
      </header>

      <motion.main layout transition={motionTransition}>
        <AnimatePresence initial={false}>
        {(searchBusy || lyricsBusy || searchError || lyricsError) && (
          <motion.div className="activity-island" layout initial={{ opacity: 0, y: prefersReducedMotion ? 0 : -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: prefersReducedMotion ? 0 : -6 }} transition={motionTransition} role="status" aria-live="polite">
            <AnimatePresence mode="wait" initial={false}>
              <motion.span key={lyricsBusy ? "lyrics-loading" : searchBusy ? "search-loading" : searchError ? "search-error" : lyricsError ? "lyrics-error" : lyrics ? "lyrics-ready" : "search-ready"} initial={{ opacity: 0, y: prefersReducedMotion ? 0 : 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: prefersReducedMotion ? 0 : -4 }} transition={motionTransition}>
                {lyricsBusy ? "Loading lyrics" : searchBusy ? "Searching music" : searchError ? "Search failed" : lyricsError ? "Lyrics unavailable" : lyrics ? "Lyrics ready" : `${results.length} songs found`}
              </motion.span>
            </AnimatePresence>
          </motion.div>
        )}
        {page === "home" && (
          <motion.section layout initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={motionTransition} className="home-view">
            <div className="hero">
              <SearchBox onChange={setQuery} onSelect={selectSong} onSearch={term => runSearch(term, true)} />
            </div>

            <section className="content-section chart-section">
              <div className="section-heading">
                <div><h2>Selected</h2></div>
              </div>
              {topLoading ? (
                <div className="skeleton-grid" aria-label="Loading music charts">
                  {Array.from({ length: 6 }, (_, index) => <div className="skeleton-card" key={index}><span /><i /><i /></div>)}
                </div>
              ) : topSongs.length === 0 ? (
                <div className="state-panel chart-empty"><Disc3 size={24} /><h3>Charts are unavailable</h3><p>{topError || "Apple Music did not return chart entries right now."}</p></div>
              ) : (
                <div className="song-list featured-song-list">
                  {topAsSongs.slice(0, 8).map((song, index) => <SongRow key={song.trackId || `${song.trackName}-${index}`} song={song} index={index} onSelect={selectSong} />)}
                </div>
              )}
            </section>


          </motion.section>
        )}

        {page === "search" && (
          <motion.section layout initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={motionTransition} className="search-view">
            <div className="search-page-heading">
              <button className="back-link" type="button" onClick={goHome}><ArrowLeft size={16} /> Discover</button>
              <p className="section-kicker">MUSIC CATALOG</p>
              <h1>Search results</h1>
              <p className="search-count">{searchBusy ? "Finding your music…" : results.length ? `${results.length} songs for “${lastQuery}”` : `Songs matching “${lastQuery}”`}</p>
            </div>
            <SearchBox compact onChange={setQuery} onSelect={selectSong} onSearch={term => runSearch(term, true)} />
            {searchError && <div className="state-panel state-error"><Disc3 size={24} /><h3>We couldn’t search right now</h3><p>{searchError}</p><button type="button" className="text-action" onClick={() => runSearch(query, false)}>Try again <ArrowUpRight size={14} /></button></div>}
            {searchBusy && results.length === 0 && <div className="song-list">{Array.from({ length: 5 }, (_, index) => <div className="song-skeleton" key={index}><span /><i /><i /></div>)}</div>}
            {!searchBusy && !searchError && results.length === 0 && <div className="state-panel"><Search size={27} /><h3>No songs found</h3><p>Try another spelling, a different artist, or a shorter search.</p></div>}
            {results.length > 0 && (
              <div className="results-panel">
                
                <div className="song-list">{results.map((song, index) => <SongRow key={song.trackId || `${song.trackName}-${index}`} song={song} index={index} onSelect={selectSong} />)}</div>
              </div>
            )}
            
          </motion.section>
        )}

        {page === "lyrics" && selectedSong && (
          <motion.section layout initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={motionTransition} className="lyrics-view">
            <button className="back-link lyrics-back" type="button" onClick={goBackToSearch}><ArrowLeft size={16} /> Back to results</button>
            <div className="lyrics-layout">
              <aside className="song-aside">
                <div className="cover-shadow"><Artwork song={selectedSong} className="cover-art" size={800} /></div>
                <div className="song-details">
                  <h1>{selectedSong.trackName}</h1>
                  <p className="song-artist-large">{selectedSong.artistName}</p>
                </div>
              </aside>
              <section className="lyrics-panel" aria-label="Song lyrics">
                {lyricsBusy && <div className="lyrics-loading"><span className="loader-orbit"><i /></span><p>Finding the words…</p></div>}
                {!lyricsBusy && lyricsError && <div className="state-panel state-error"><AudioLines size={28} /><h3>Lyrics unavailable</h3><p>{lyricsError}</p><button type="button" className="text-action" onClick={() => selectSong(selectedSong)}>Try again <ArrowUpRight size={14} /></button></div>}
                {!lyricsBusy && !lyricsError && lyrics && <LyricsBody lyrics={lyrics} song={selectedSong} />}
              </section>
              <div className="lyric-rail" aria-hidden="true">{Array.from({ length: 34 }, (_, index) => <span key={index} />)}</div>
            </div>
          </motion.section>
        )}
        </AnimatePresence>
      </motion.main>

      <footer className="footer">
        
        <div className="footer-links"><a href="https://github.com/adidotzip/lyrics" target="_blank" rel="noreferrer">Open source</a><a href="https://www.adi.rest/tos" target="_blank" rel="noreferrer">Terms</a><a href="https://www.adi.rest/privacy" target="_blank" rel="noreferrer">Privacy</a><a href="https://github.com/binimum/am-lyrics" target="_blank" rel="noreferrer">Lyrics renderer</a></div>
      </footer>
    </div>
  );
}

export default App;