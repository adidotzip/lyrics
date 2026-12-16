import { useCallback, useEffect, useMemo, useState } from "react";

function formatDate(value) {
  if (!value) return "Date unavailable";
  const date = new Date(value.endsWith("Z") ? value : value + "Z");
  return Number.isNaN(date.getTime()) ? "Date unavailable" : new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short"
  }).format(date);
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
      const response = await fetch("/api/community-lyrics/review", {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        headers: { Accept: "application/json" },
        signal
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(response.status === 403
        ? "Access denied. This dashboard is restricted to the verified reviewer account."
        : payload.message || "Could not load the review queue.");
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
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ submissionId, action })
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(response.status === 403
        ? "Your reviewer session is not authorized. Sign in again."
        : payload.message || "That review action could not be completed.");
      setSubmissions(current => current.filter(item => item.submission_id !== submissionId));
      setNotice(action === "approve" ? "Lyrics approved and published." : "Submission rejected.");
    } catch (cause) {
      setError(cause.message || "That review action could not be completed.");
    } finally {
      setBusyId("");
    }
  };

  const pendingCount = submissions.length;
  const averageConfidence = useMemo(() => {
    if (!pendingCount) return null;
    return Math.round(submissions.reduce((sum, item) => sum + Number(item.confidence || 0), 0) / pendingCount * 100);
  }, [pendingCount, submissions]);

  return (
    <main className="review-shell">
      <header className="review-header">
        <a className="review-back" href="/" aria-label="Back to Adi Lyrics"><span aria-hidden="true">arrow_back</span></a>
        <div className="review-heading-copy">
          <span className="review-eyebrow"><span className="review-live-dot" /> PRIVATE WORKSPACE</span>
          <h1>Community review</h1>
          <p>Review contributions before they join the Adi Lyrics catalogue.</p>
        </div>
        <button className="review-refresh" type="button" onClick={() => loadQueue()} disabled={loading}>
          <span aria-hidden="true">refresh</span>{loading ? "Refreshing" : "Refresh"}
        </button>
      </header>

      <section className="review-summary" aria-label="Queue overview">
        <div className="review-summary-main">
          <span className="review-summary-label">WAITING FOR REVIEW</span>
          <strong>{pendingCount}</strong>
          <span>{pendingCount === 1 ? "submission" : "submissions"} in your queue</span>
        </div>
        <div className="review-summary-divider" />
        <div className="review-summary-side">
          <span className="review-summary-label">AVERAGE MATCH</span>
          <strong>{averageConfidence === null ? "—" : averageConfidence + "%"}</strong>
          <span>Reference-source similarity</span>
        </div>
        <div className="review-summary-secure"><span aria-hidden="true">verified_user</span><span>Owner-only access</span></div>
      </section>

      {notice && <p className="review-notice" role="status"><span aria-hidden="true">check_circle</span>{notice}</p>}
      {error && <div className="review-error" role="alert"><strong>Unable to continue</strong><span>{error}</span>{error.includes("Access denied") && <a href="/api/auth/discord?return_to=%2Freview">Sign in with Discord</a>}</div>}

      {loading ? (
        <div className="review-empty" role="status"><span className="review-loading-mark" /><strong>Loading submissions</strong><p>Connecting to the private review queue.</p></div>
      ) : !error && pendingCount === 0 ? (
        <div className="review-empty"><span className="review-empty-icon" aria-hidden="true">done_all</span><strong>You're all caught up</strong><p>New community contributions will appear here.</p></div>
      ) : (
        <section className="review-list" aria-label="Pending submissions">
          <div className="review-list-heading"><div><span className="review-eyebrow">INCOMING CONTRIBUTIONS</span><h2>Needs your attention</h2></div><span>{pendingCount} pending</span></div>
          {submissions.map(item => {
            const confidence = Math.max(0, Math.min(100, Math.round(Number(item.confidence || 0) * 100)));
            const sources = Array.isArray(item.matchedSources) ? item.matchedSources : [];
            return (
              <article className="review-card" key={item.submission_id}>
                <div className="review-card-heading">
                  <div className="review-track-copy"><span className="review-track-kicker">TRACK CONTRIBUTION</span><h3>{item.track}</h3><p>{item.artist}{item.album ? " · " + item.album : ""}</p></div>
                  <div className="review-confidence" data-confidence={confidence >= 90 ? "high" : confidence >= 65 ? "medium" : "low"}>
                    <strong>{confidence}%</strong><span>match score</span>
                  </div>
                </div>
                <div className="review-meta">
                  <span><span aria-hidden="true">person</span> @{item.contributor_name || "anonymous"}</span>
                  <span><span aria-hidden="true">schedule</span> {formatDate(item.created_at)}</span>
                </div>
                <div className="review-sources">
                  <span className="review-section-label">REFERENCE SOURCES</span>
                  <div>{sources.length ? sources.map(source => <span className="review-source" key={source}>{source}</span>) : <span className="review-source is-muted">No source match</span>}</div>
                </div>
                <details className="review-lyrics-details">
                  <summary><span>Submitted lyrics</span><span>View text <span aria-hidden="true">expand_more</span></span></summary>
                  <pre className="review-lyrics">{item.plain_lyrics}</pre>
                </details>
                <div className="review-actions">
                  <span className="review-action-hint">Check the text before publishing.</span>
                  <div>
                    <button type="button" className="review-reject" disabled={Boolean(busyId)} onClick={() => review(item.submission_id, "reject")}>
                      {busyId === item.submission_id ? "Saving…" : "Reject"}
                    </button>
                    <button type="button" className="review-approve" disabled={Boolean(busyId)} onClick={() => review(item.submission_id, "approve")}>
                      {busyId === item.submission_id ? "Saving…" : "Approve lyrics"}
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </section>
      )}
      <footer className="review-footer"><span aria-hidden="true">lock</span> Protected by Discord authentication and server-side reviewer authorization.</footer>
    </main>
  );
}

export default ReviewDashboard;
