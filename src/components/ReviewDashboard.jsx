import { useCallback, useEffect, useState } from "react";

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

  return (
    <div className="review-shell">
      <header className="review-header">
        <a className="review-back" href="/" aria-label="Back to Adi Lyrics">←</a>
        <div>
          <span className="review-eyebrow">ADI LYRICS · MODERATION</span>
          <h1>Review queue</h1>
          <p>Check community lyrics before they become public.</p>
        </div>
        <button className="review-refresh" type="button" onClick={() => loadQueue()} disabled={loading}>
          <span aria-hidden="true">↻</span> Refresh
        </button>
      </header>

      <section className="review-summary" aria-label="Queue summary">
        <div><strong>{submissions.length}</strong><span>Pending submissions</span></div>
        <p><span className="review-lock">◈</span> Private reviewer area · Actions are recorded</p>
      </section>

      {notice && <p className="review-notice" role="status">{notice}</p>}
      {error && <div className="review-error" role="alert"><strong>Unable to continue</strong><span>{error}</span>{error.includes("Access denied") && <a href="/api/auth/discord?return_to=%2Freview">Sign in with Discord</a>}</div>}
      {loading ? (
        <div className="review-empty" role="status">Loading secure review queue…</div>
      ) : !error && submissions.length === 0 ? (
        <div className="review-empty"><span aria-hidden="true">✓</span><strong>All caught up</strong><p>There are no submissions waiting for review.</p></div>
      ) : (
        <div className="review-list">
          {submissions.map(item => (
            <article className="review-card" key={item.submission_id}>
              <div className="review-card-heading">
                <div><h2>{item.track}</h2><p>{item.artist}{item.album ? " · " + item.album : ""}</p></div>
                <span className="review-confidence">{Math.round(Number(item.confidence || 0) * 100)}% confidence</span>
              </div>
              <div className="review-meta">
                <span>By @{item.contributor_name || "anonymous"}</span>
                <span>{item.created_at ? new Date(item.created_at + (item.created_at.endsWith("Z") ? "" : "Z")).toLocaleString() : "Date unavailable"}</span>
              </div>
              <div className="review-sources">
                <span>Compared sources</span>
                {(Array.isArray(item.matchedSources) ? item.matchedSources : []).length
                  ? item.matchedSources.map(source => <span className="review-source" key={source}>{source}</span>)
                  : <span className="review-source">No matching sources</span>}
              </div>
              <pre className="review-lyrics">{item.plain_lyrics}</pre>
              <div className="review-actions">
                <button type="button" className="review-reject" disabled={Boolean(busyId)} onClick={() => review(item.submission_id, "reject")}>
                  Reject
                </button>
                <button type="button" className="review-approve" disabled={Boolean(busyId)} onClick={() => review(item.submission_id, "approve")}>
                  {busyId === item.submission_id ? "Saving…" : "Approve lyrics"}
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
      <footer className="review-footer">Protected by Discord sign-in and server-side reviewer authorization.</footer>
    </div>
  );
}

export default ReviewDashboard;
