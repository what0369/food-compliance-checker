import { useEffect, useRef, useState } from "react";
import { ACTIONS_URL, GITHUB_OWNER, GITHUB_REPO, GITHUB_TOKEN_URL } from "../config";
import { createReviewClient, KIND_LABEL, readableBody, reviewKind, submissionPayload, type ReviewIssue } from "../lib/review";

const SET_LABELS: Record<string, string> = { product: "商品", company: "業者", manufacturer: "製造商", products: "商品／產品", brands: "品牌", manufacturers: "製造商", importers: "進口商", suppliers: "供應商／來源", retailers: "販售商／通路", otherCompanies: "其他相關業者", evidence: "證據句" };

function SuggestedChange({ issue }: { issue: ReviewIssue }) {
  const payload = submissionPayload(issue.body);
  if (!payload) return <pre className="issue-body">{readableBody(issue.body)}</pre>;
  if (payload.type === "news") return <dl className="suggestion"><div><dt>新聞網址</dt><dd><a href={payload.url} target="_blank" rel="noreferrer">{payload.url}</a></dd></div><div><dt>補充說明</dt><dd>{payload.note || "（未填寫）"}</dd></div></dl>;
  const target = payload.target || {};
  return <dl className="suggestion">
    <div><dt>原始紀錄</dt><dd>{[target.date, target.title || target.product, target.company].filter(Boolean).join("｜")} <a href={target.url} target="_blank" rel="noreferrer">開啟原文 ↗</a></dd></div>
    {Object.entries(payload.set || {}).map(([key, value]) => <div key={key}><dt>{SET_LABELS[key] || key}</dt><dd>{Array.isArray(value) ? (value.length ? value.join("、") : "（清除）") : value}{target[key] ? <small>（目前：{target[key]}）</small> : null}</dd></div>)}
    <div><dt>理由</dt><dd>{payload.note || "（未填寫）"}</dd></div>
  </dl>;
}

export function AdminPage({ onExit }: { onExit: () => void }) {
  const [token, setToken] = useState("");
  const [user, setUser] = useState("");
  const [issues, setIssues] = useState<ReviewIssue[]>([]);
  const [selected, setSelected] = useState<number[]>([]);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [runUrl, setRunUrl] = useState("");
  // 內建瀏覽器會自動取消 window.confirm，改用頁面內確認。
  const [confirming, setConfirming] = useState<"approve" | "reject" | null>(null);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  const client = () => createReviewClient(token.trim());

  async function signIn() {
    setBusy(true); setError("");
    try {
      const login = await client().whoami();
      if (login.toLowerCase() !== GITHUB_OWNER.toLowerCase()) throw new Error(`此頁只接受管理者帳號 ${GITHUB_OWNER}。（核准流程在 GitHub 端也會再次驗證身分）`);
      setIssues(await client().listPending()); setUser(login);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "登入失敗"); }
    finally { setBusy(false); }
  }

  async function approve() {
    const chosen = issues.filter((issue) => selected.includes(issue.number));
    if (!chosen.length) { setError("請先勾選案件。"); return; }
    setConfirming(null);
    setBusy(true); setError(""); setRunUrl("");
    try {
      const startedAt = await client().approve(chosen.map((issue) => issue.number));
      setStatus("已啟動核准流程：寫入資料 → 發布網站 → 核對正式站。請保持此頁開啟（約 3–6 分鐘）。");
      for (let i = 0; i < 90 && alive.current; i += 1) {
        await new Promise((resolve) => window.setTimeout(resolve, 6_000));
        const run = await client().findRun(startedAt);
        if (!run) continue;
        setRunUrl(run.html_url);
        if (run.status !== "completed") { setStatus(`核准流程執行中（${run.status}）…`); continue; }
        if (run.conclusion === "success") {
          setStatus(`核准完成：${chosen.length} 件已寫入共用資料，網站已重新發布並通過正式站核對。`);
          setIssues(await client().listPending()); setSelected([]);
        } else setError(`核准流程結果：${run.conclusion}。案件仍保持開啟，請查看執行紀錄。`);
        return;
      }
      setStatus("核准流程仍在執行，可稍後重新整理或查看 GitHub Actions。");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "核准失敗"); }
    finally { setBusy(false); }
  }

  async function reject() {
    const chosen = issues.filter((issue) => selected.includes(issue.number));
    if (!chosen.length) { setError("請先勾選案件。"); return; }
    setConfirming(null);
    setBusy(true); setError("");
    const failed: string[] = [];
    for (const issue of chosen) {
      try { await client().reject(issue.number, reason); } catch (cause) { failed.push(`#${issue.number}：${cause instanceof Error ? cause.message : "失敗"}`); }
    }
    setIssues(await client().listPending().catch(() => issues));
    setSelected(failed.length ? selected : []);
    setReason("");
    setStatus(`已拒絕並關閉 ${chosen.length - failed.length} 件；未寫入資料，也未重新發布。`);
    if (failed.length) setError(failed.join("；"));
    setBusy(false);
  }

  function logout() { setToken(""); setUser(""); setIssues([]); setSelected([]); setStatus(""); setError(""); }

  return <section className="admin-inline">
    <header className="page-head"><p className="eyebrow">ADMIN REVIEW</p><h2>管理審核</h2><p>只有管理者可核准或拒絕。憑證只保存在此頁記憶體，離開或登出即清除。</p>
      <button className="secondary" onClick={() => { logout(); onExit(); }}>離開並清除憑證</button></header>
    {!user ? <div className="admin-login">
      <section>
        <h3>以 GitHub 憑證驗證管理者身分</h3>
        <label htmlFor="admin-token">GitHub fine-grained personal access token</label>
        <div className="admin-token-row">
          <input id="admin-token" type="password" autoComplete="off" spellCheck={false} value={token} onChange={(event) => { setToken(event.target.value); setError(""); }} onKeyDown={(event) => event.key === "Enter" && !busy && signIn()} placeholder="github_pat_..." />
          <button className="primary" disabled={!token.trim() || busy} onClick={signIn}>{busy ? "驗證中…" : "驗證"}</button>
        </div>
        {error && <p className="error">{error}</p>}
      </section>
      <aside><h3>憑證設定（一次）</h3><ol>
        <li>Repository access 只選 <b>{GITHUB_REPO}</b>。</li>
        <li>Permissions：<b>Issues</b> Read and write、<b>Actions</b> Read and write。</li>
        <li>設定到期日並存入密碼管理工具。</li>
        <li>這個憑證與匿名提交端點的憑證必須分開；提交端點只能有 Issues 權限。</li>
      </ol><a href={GITHUB_TOKEN_URL} target="_blank" rel="noreferrer">建立 GitHub 憑證 ↗</a></aside>
    </div> : <>
      <div className="admin-summary"><div><span>管理者</span><strong>{user}</strong></div><div><span>待審</span><strong>{issues.length}</strong></div><button onClick={logout}>登出</button></div>
      {status && <p className="admin-status">{status}{runUrl && <> <a href={runUrl} target="_blank" rel="noreferrer">查看執行紀錄 ↗</a></>}</p>}
      {error && <p className="error admin-message">{error}</p>}
      {issues.length > 0 && <div className="admin-select-tools"><button onClick={() => setSelected(issues.map((issue) => issue.number))}>全選</button><button onClick={() => setSelected([])}>清除選取</button><span>可多選後一次核准或拒絕</span></div>}
      <div className="admin-review-list">{issues.map((issue) => {
        const kind = reviewKind(issue);
        return <article key={issue.number} className={selected.includes(issue.number) ? "selected" : ""}>
          <label><input type="checkbox" checked={selected.includes(issue.number)} onChange={() => setSelected((items) => items.includes(issue.number) ? items.filter((n) => n !== issue.number) : [...items, issue.number])} />
            <span className={`review-kind ${kind}`}>{kind ? KIND_LABEL[kind] : ""}</span><span className="review-number">#{issue.number}</span></label>
          <h3>{issue.title}</h3>
          <SuggestedChange issue={issue} />
          <details><summary>檢視完整內文</summary><pre className="issue-body">{readableBody(issue.body)}</pre></details>
          <div><span>建立：{new Date(issue.created_at).toLocaleString("zh-TW", { timeZone: "Asia/Taipei", hour12: false })}{submissionPayload(issue.body) ? "（匿名表單）" : ""}</span><a href={issue.html_url} target="_blank" rel="noreferrer">GitHub 案件 ↗</a></div>
        </article>;
      })}{!issues.length && <div className="admin-empty"><strong>目前沒有待審案件</strong></div>}</div>
      {issues.length > 0 && <div className="admin-approve-bar">
        <div className="admin-selection-summary"><b>{selected.length ? `已選 ${selected.length} 件` : "請勾選案件"}</b><small>核准才寫入共用資料並發布；拒絕不寫入、不發布。</small></div>
        <label className="admin-reject-reason">拒絕原因（選填）<input value={reason} onChange={(event) => setReason(event.target.value)} placeholder="例如：非食品事件、重複提交" /></label>
        <button className="admin-reject" disabled={!selected.length || busy} onClick={() => setConfirming("reject")}>拒絕並關閉</button>
        <button className="primary" disabled={!selected.length || busy} onClick={() => setConfirming("approve")}>{busy ? "處理中…" : "核准並發布"}</button>
      </div>}
      {confirming && <div className="admin-confirm" role="alertdialog" aria-label="確認審核">
        <strong>{confirming === "approve" ? `確定已核對原文，並核准以下 ${selected.length} 件？核准後會寫入共用資料並重新發布網站。` : `確定拒絕並關閉以下 ${selected.length} 件？拒絕不會寫入資料，也不會重新發布網站。`}</strong>
        <ul>{issues.filter((issue) => selected.includes(issue.number)).map((issue) => <li key={issue.number}>#{issue.number} {issue.title}</li>)}</ul>
        {confirming === "reject" && <p>拒絕原因：{reason.trim() || "（未填寫）"}</p>}
        <div><button className="secondary" onClick={() => setConfirming(null)}>取消</button><button className={confirming === "approve" ? "primary" : "admin-reject"} onClick={confirming === "approve" ? approve : reject}>{confirming === "approve" ? "確認核准" : "確認拒絕"}</button></div>
      </div>}
      <p className="github-note">核准由 GitHub Actions「核准待審案件」流程執行，流程會再次確認觸發者是管理者，並在同一流程完成發布與正式站核對。<a href={ACTIONS_URL} target="_blank" rel="noreferrer">GitHub Actions ↗</a></p>
    </>}
  </section>;
}
