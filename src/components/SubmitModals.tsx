import { useState } from "react";
import { canonicalUrl, submitToIntake, type SubmitResult } from "../lib/submit";
import type { NewsItem, OfficialItem } from "../lib/types";

function ResultBox({ result }: { result: SubmitResult | null }) {
  if (!result) return null;
  const tone = result.status === "created" ? "ok" : result.status === "existing" || result.status === "pending" ? "info" : "error";
  return <div className={`submit-result ${tone}`} role="status">
    <b>{result.status === "created" ? "已送出，進入待審" : result.status === "existing" ? "已有紀錄" : result.status === "pending" ? "已有待審案件" : result.ok ? "已送出" : "未送出"}</b>
    <span>{result.message}{result.issueNumber && !result.message.includes(`#${result.issueNumber}`) ? `（案件 #${result.issueNumber}）` : ""}</span>
  </div>;
}

function Modal({ title, eyebrow, onClose, children, wide }: { title: string; eyebrow: string; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  return <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
    <section className={`review-modal ${wide ? "correction-modal" : "news-modal"}`} role="dialog" aria-modal="true" aria-label={title}>
      <button className="close" onClick={onClose} aria-label="關閉">×</button>
      <p className="eyebrow">{eyebrow}</p>
      <h2>{title}</h2>
      {children}
    </section>
  </div>;
}

export function NewsSubmitModal({ knownUrls, onClose }: { knownUrls: Set<string>; onClose: () => void }) {
  const [url, setUrl] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<SubmitResult | null>(null);
  async function submit() {
    const canonical = canonicalUrl(url);
    if (!canonical) { setError("請輸入完整的 http 或 https 新聞網址。"); return; }
    if (knownUrls.has(canonical)) { setResult({ ok: true, status: "existing", message: "這則新聞已收錄在資料庫中，不需要再提交。" }); return; }
    setBusy(true); setError(""); setResult(null);
    try { setResult(await submitToIntake({ type: "news", url: canonical, note })); }
    catch { setError("目前無法連線到提交入口，請稍後再試。"); }
    finally { setBusy(false); }
  }
  return <Modal title="提交新聞線索" eyebrow="NEWS SUBMISSION" onClose={onClose}>
    <p className="modal-intro">只要貼上新聞網址即可，不需要登入。管理者核准後，系統才會解析商品、品牌、業者角色與證據句並納入資料庫。</p>
    <div className="news-form">
      <label>新聞網址（必填）<input type="url" inputMode="url" value={url} onChange={(event) => { setUrl(event.target.value); setError(""); setResult(null); }} placeholder="https://..." /></label>
      <label>補充說明（選填）<textarea value={note} maxLength={1500} onChange={(event) => setNote(event.target.value)} placeholder="例如：奧利塔就是 Olitalia；2 款橄欖油含礦物油。" /></label>
    </div>
    {error && <p className="error modal-error">{error}</p>}
    <button className="primary analyze" disabled={!url.trim() || busy} onClick={submit}>{busy ? "送出中…" : "送出審核（免登入）"}</button>
    <ResultBox result={result} />
    <p className="github-note">送出後只會建立「待審」案件；管理者核准前不會出現在查核結果中。</p>
  </Modal>;
}

const CLEAR_HINT = "要移除錯誤內容請填「清除」";

export function LocalCorrectionModal({ item, onClose }: { item: OfficialItem; onClose: () => void }) {
  const [fields, setFields] = useState({ product: "", company: "", manufacturer: "" });
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<SubmitResult | null>(null);
  async function submit() {
    const changed = Object.fromEntries(Object.entries(fields).filter(([key, value]) => value.trim() && value.trim() !== (item as Record<string, unknown>)[key]));
    if (!Object.keys(changed).length) { setError(`請至少填寫一個與目前資料不同的欄位；${CLEAR_HINT}。`); return; }
    setBusy(true); setError("");
    try { setResult(await submitToIntake({ type: "localCorrection", target: { url: item.url, date: item.date, product: item.product, company: item.company, manufacturer: item.manufacturer || "", authority: item.authority }, fields: changed, note })); }
    catch { setError("目前無法連線到提交入口，請稍後再試。"); }
    finally { setBusy(false); }
  }
  return <Modal title="提出欄位修正" eyebrow="CORRECTION REQUEST" onClose={onClose} wide>
    <p className="modal-intro">只填需要修改的欄位，不需要登入。管理者核對官方來源後才會套用；原始官方資料仍保留。</p>
    <div className="correction-current">
      <div><span>目前商品</span><strong>{item.product || "未提供"}</strong></div>
      <div><span>目前業者</span><strong>{item.company || "未提供"}</strong></div>
      <div><span>目前製造商</span><strong>{item.manufacturer || "未提供"}</strong></div>
      <div><span>主管機關／日期</span><strong>{[item.authority, item.date].filter(Boolean).join("｜")}</strong></div>
    </div>
    <a className="correction-source" href={item.url} target="_blank" rel="noreferrer">先開啟官方來源核對 ↗</a>
    <div className="correction-form">
      <label>正確商品名稱<input value={fields.product} onChange={(event) => setFields({ ...fields, product: event.target.value })} placeholder={`不修改請留空；${CLEAR_HINT}`} /></label>
      <label>正確業者名稱<input value={fields.company} onChange={(event) => setFields({ ...fields, company: event.target.value })} placeholder={`不修改請留空；${CLEAR_HINT}`} /></label>
      <label>正確製造商<input value={fields.manufacturer} onChange={(event) => setFields({ ...fields, manufacturer: event.target.value })} placeholder={`不修改請留空；${CLEAR_HINT}`} /></label>
      <label>修改理由或原文位置（選填）<textarea value={note} onChange={(event) => setNote(event.target.value)} placeholder="例如：公告第二段的業者是受託製造商。" /></label>
    </div>
    {error && <p className="error modal-error">{error}</p>}
    <button className="primary" disabled={busy} onClick={submit}>{busy ? "送出中…" : "送出審核（免登入）"}</button>
    <ResultBox result={result} />
  </Modal>;
}

const NEWS_FIELDS: [keyof NewsItem & string, string][] = [["products", "商品／產品"], ["brands", "品牌"], ["manufacturers", "製造商"], ["importers", "進口商"], ["suppliers", "供應商／來源業者"], ["retailers", "販售商／通路"], ["otherCompanies", "其他相關業者"], ["evidence", "證據句"]];

export function NewsCorrectionModal({ item, onClose }: { item: NewsItem; onClose: () => void }) {
  const [fields, setFields] = useState<Record<string, string>>({});
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<SubmitResult | null>(null);
  async function submit() {
    const changed = Object.fromEntries(Object.entries(fields).filter(([, value]) => value.trim()).map(([key, value]) => [key, value.trim() === "清除" ? [] : value.split(/\n/).map((line) => line.trim()).filter(Boolean)]));
    if (!Object.keys(changed).length) { setError(`請至少填寫一項；${CLEAR_HINT}。`); return; }
    setBusy(true); setError("");
    try { setResult(await submitToIntake({ type: "newsCorrection", target: { url: item.url, title: item.title, date: item.date, articleUrl: item.articleUrl || "" }, fields: changed, note })); }
    catch { setError("目前無法連線到提交入口，請稍後再試。"); }
    finally { setBusy(false); }
  }
  return <Modal title="回報新聞解析修正" eyebrow="NEWS PARSING CORRECTION" onClose={onClose} wide>
    <div className="news-correction-source">
      <span>{item.date}｜{item.source}</span>
      <strong>{item.title}</strong>
      <a href={item.articleUrl || item.url} target="_blank" rel="noreferrer">先開啟新聞原文核對 ↗</a>
    </div>
    <div className="correction-form news-correction-form">
      {NEWS_FIELDS.map(([key, label]) => <label key={key}>{label}（每行一項）
        <small className="current-value">目前：{(item[key] as string[] | undefined)?.join("、") || "未提供"}</small>
        <textarea value={fields[key] || ""} onChange={(event) => setFields({ ...fields, [key]: event.target.value })} placeholder={`不修改請留空；${CLEAR_HINT}`} />
      </label>)}
      <label>修改理由或原文位置（選填）<textarea value={note} onChange={(event) => setNote(event.target.value)} /></label>
    </div>
    {error && <p className="error modal-error">{error}</p>}
    <button className="primary" disabled={busy} onClick={submit}>{busy ? "送出中…" : "送出審核（免登入）"}</button>
    <ResultBox result={result} />
    <p className="github-note">核准後，人工修正會在每日自動更新後繼續套用；原始解析結果保留可追溯。</p>
  </Modal>;
}
