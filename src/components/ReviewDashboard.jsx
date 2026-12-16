import { useCallback, useEffect, useMemo, useState } from "react";
import { GlassButton } from "@/components/liquid-glass";

function formatDate(value) {
  if (!value) return "Date unavailable";
  const date = new Date(value.endsWith("Z") ? value : value + "Z");
  return Number.isNaN(date.getTime()) ? "Date unavailable" : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function Symbol({ children, className = "" }) {
  return <span aria-hidden="true" className={`review-symbol ${className}`}>{children}</span>;
}

function ReviewDashboard() {
  const [submissions, setSubmissions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState("");
  const [notice, setNotice] = useState("");

  const loadQueue = useCallback(async signal => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/community-lyrics/review", { credentials: "same-origin", cache: "no-store", headers: { Accept: "application/json" }, signal });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(response.status === 403 ? "This workspace is restricted to verified reviewers." : payload.message || "Could not load the review queue.");
      setSubmissions(Array.isArray(payload.submissions) ? payload.submissions : []);
    } catch (cause) {
      if (cause.name !== "AbortError") setError(cause.message || "Could not load the review queue.");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    loadQueue(controller.signal);
    return () => controller.abort();
  }, [loadQueue]);

  const review = async (submissionId, action) => {
    if (busyId) return;
    if (action === "reject" && !window.confirm("Reject this lyrics submission?")) return;
    setBusyId(submissionId);
    setNotice("");
    setError("");
    try {
      const response = await fetch("/api/community-lyrics/review", {
        method: "POST", credentials: "same-origin", cache: "no-store",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ submissionId, action })
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(response.status === 403 ? "Your reviewer session is no longer authorized. Sign in again." : payload.message || "That action could not be completed.");
      setSubmissions(current => current.filter(item => item.submission_id !== submissionId));
      setNotice(action === "approve" ? "Lyrics approved and published." : "Submission rejected.");
    } catch (cause) {
      setError(cause.message || "That action could not be completed.");
    } finally {
      setBusyId("");
    }
  };

  const averageConfidence = useMemo(() => submissions.length
    ? Math.round(submissions.reduce((sum, item) => sum + Number(item.confidence || 0), 0) / submissions.length * 100)
    : null, [submissions]);

  return (
    <main className="review-shell">
      <div className="review-ambient" aria-hidden="true" />
      <header className="review-topbar">
        <a className="review-brand" href="/" aria-label="Adi Lyrics home">
          <span className="review-brand-mark"><Symbol>music_note</Symbol></span>
          <span>adi lyrics</span>
        </a>
        <span className="review-topbar-divider" />
        <span className="review-topbar-section">Studio</span>
        <a className="review-home-link" href="/"><Symbol>arrow_back</Symbol><span>Back to lyrics</span></a>
      </header>

      <section className="review-intro">
        <div>
          <span className="review-overline"><span className="review-status-dot" /> PRIVATE WORKSPACE</span>
          <h1>Community review</h1>
          <p>Give every contribution a careful listen, then decide what belongs in the catalogue.</p>
        </div>
        <GlassButton className="review-refresh-glass" material="regular" size="sm" type="button" onClick={() => loadQueue()} disabled={loading} icon={<Symbol>refresh</Symbol>} iconPosition="start">
          {loading ? "Refreshing" : "Refresh"}
        </GlassButton>
      </section>

      <section className="review-overview" aria-label="Review overview">
        <div className="review-overview-primary">
          <span className="review-stat-label">AWAITING REVIEW</span>
          <strong>{submissions.length.toLocaleString()}</strong>
          <span>{submissions.length === 1 ? "contribution" : "contributions"} in your queue</span>
        </div>
        <div className="review-overview-separator" />
        <div className="review-overview-stat">
          <span className="review-stat-label">AVERAGE MATCH</span>
          <strong>{averageConfidence === null ? "—" : averageConfidence + "%"}</strong>
          <span>Across pending submissions</span>
        </div>
        <div className="review-overview-protected"><Symbol>verified_user</Symbol><span>Reviewer access verified</span></div>
      </section>

      {notice && <div className="review-feedback is-success" role="status"><Symbol>check_circle</Symbol>{notice}</div>}
      {error && <div className="review-feedback is-error" role="alert"><strong>Something went wrong</strong><span>{error}</span>{error.includes("restricted") && <a href="/api/auth/discord?return_to=%2Freview">Continue with Discord</a>}</div>}

      {loading ? (
        <div className="review-state"><span className="review-spinner" /><strong>Preparing your queue</strong><p>Fetching the latest community contributions.</p></div>
      ) : !error && submissions.length === 0 ? (
        <div className="review-state review-state-empty"><span className="review-state-icon"><Symbol>done_all</Symbol></span><strong>All caught up</strong><p>There are no contributions waiting for review.</p></div>
      ) : (
        <section className="review-queue" aria-label="Pending submissions">
          <div className="review-queue-heading">
            <div><span className="review-overline">THE INBOX</span><h2>Needs your attention</h2></div>
            <span className="review-queue-count">{submissions.length} pending</span>
          </div>
          {submissions.map(item => {
            const confidence = Math.max(0, Math.min(100, Math.round(Number(item.confidence || 0) * 100)));
            const sources = Array.isArray(item.matchedSources) ? item.matchedSources : [];
            return (
              <article className="review-submission" key={item.submission_id}>
                <div className="review-submission-head">
                  <div className="review-song-info">
                    <span className="review-song-kicker">LYRICS CONTRIBUTION</span>
                    <h3>{item.track || "Untitled track"}</h3>
                    <p>{item.artist || "Unknown artist"}{item.album ? " · " + item.album : ""}</p>
                  </div>
                  <div className={`review-score review-score-${confidence >= 90 ? "high" : confidence >= 65 ? "mid" : "low"}`}>
                    <strong>{confidence}%</strong><span>match score</span>
                  </div>
                </div>
                <div className="review-submission-meta">
                  <span><Symbol>person</Symbol>@{item.contributor_name || "anonymous"}</span>
                  <span><Symbol>schedule</Symbol>{formatDate(item.created_at)}</span>
                </div>
                <div className="review-reference">
                  <span className="review-stat-label">REFERENCE SOURCES</span>
                  <div>{sources.length ? sources.map(source => <span className="review-source-chip" key={source}>{source}</span>) : <span className="review-source-chip is-muted">No source match</span>}</div>
                </div>
                <details className="review-lyrics-panel">
                  <summary><span>Submitted lyrics</span><span>Inspect text <Symbol>expand_more</Symbol></span></summary>
                  <pre>{item.plain_lyrics || "No plain-text lyrics were provided."}</pre>
                </details>
                <div className="review-submission-actions">
                  <span>Check the lyrics before publishing.</span>
                  <div>
                    <GlassButton className="review-reject-button" material="regular" size="sm" type="button" disabled={Boolean(busyId)} onClick={() => review(item.submission_id, "reject")}>
                      {busyId === item.submission_id ? "Saving…" : "Reject"}
                    </GlassButton>
                    <GlassButton className="review-approve-button" material="tinted" size="sm" type="button" disabled={Boolean(busyId)} onClick={() => review(item.submission_id, "approve")} icon={<Symbol>check</Symbol>} iconPosition="start">
                      {busyId === item.submission_id ? "Saving…" : "Approve lyrics"}
                    </GlassButton>
                  </div>
                </div>
              </article>
            );
          })}
        </section>
      )}
      <footer className="review-security"><Symbol>lock</Symbol>Private reviewer workspace · Secured with Discord authentication</footer>
    </main>
  );
}

export default ReviewDashboard;
