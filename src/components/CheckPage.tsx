import { useEffect, useMemo, useRef, useState } from "react";
import * as XLSX from "xlsx";
import { analyzeWorkbook, FIELD_DEFS, type ManualSheet, type Mapping, type SheetReport } from "../lib/excel";
import { checkRow, STATUS_ORDER, ADVISE_VERIFY } from "../lib/matching";
import { coverageWarnings, newsRecords, officialRecords, type SiteData } from "../lib/data";
import { checkPeriod } from "../lib/period";
import { clean } from "../lib/text";
import type { Evidence, FieldKey, Result, Status, UploadRow } from "../lib/types";
import { ARTICLE_28_URL, LAW_URL } from "../config";

const STORAGE_KEY = "food-compliance-check-v7";
const emptyRow = (patch: Partial<UploadRow>): UploadRow => ({ product: "", contents: "", supplier: "", brand: "", manufacturer: "", lot: "", taxId: "", adUrl: "", claimText: "", ...patch });
const SAMPLE_ROWS: UploadRow[] = [
  emptyRow({ product: "熬雞精", brand: "老協珍", supplier: "老協珍股份有限公司" }),
  emptyRow({ product: "麻辣鍋底", contents: "牛油、花椒、辣椒", supplier: "協發" }),
  emptyRow({ product: "純橄欖油", brand: "奧利塔" }),
];

const STATUS_CLASS: Record<Status, string> = {
  "同商品／同批次": "lot", "同商品，批次不明或不同": "product", "原料或供應鏈線索": "supply", "同業者或品牌的其他商品": "party",
  "一般新聞線索": "news", "目前收錄資料未發現相關紀錄": "clear", "資料不足": "insufficient",
};

const LEGEND: { status: Status; text: string }[] = [
  { status: "同商品／同批次", text: "商品與批號都相符，須立即核對該批次" },
  { status: "同商品，批次不明或不同", text: "商品相符，但批號不明或不同" },
  { status: "原料或供應鏈線索", text: "同業者有相關原料紀錄，建議加強查證" },
  { status: "同業者或品牌的其他商品", text: "只列為品牌追蹤，建議加強查證" },
  { status: "一般新聞線索", text: "新聞僅供人工查證，非官方認定" },
  { status: "目前收錄資料未發現相關紀錄", text: "不等於保證合格，請看來源覆蓋" },
];

export function searchUrl(kind: "official" | "news", query: string) {
  const exact = query || "食品";
  if (kind === "news") return `https://news.google.com/search?q=${encodeURIComponent(`${exact} 違規 OR 裁罰 OR 不合格 OR 回收`)}&hl=zh-TW&gl=TW&ceid=TW:zh-Hant`;
  return `https://www.google.com/search?q=${encodeURIComponent(`site:gov.tw ${exact} 食品 不合格 OR 違規 OR 回收`)}`;
}

function SheetMapper({ report, onApply, onSkip }: { report: SheetReport; onApply: (mapping: Mapping, headerRowIndex: number) => void; onSkip: () => void }) {
  const [mapping, setMapping] = useState<Mapping>(() => ({ ...report.mapping }));
  const [headerRow, setHeaderRow] = useState(Math.max(0, report.headerRowIndex));
  const options = report.headers.map((header, index) => ({ index, label: header || `第 ${index + 1} 欄` }));
  const ambiguousFields = new Map(report.ambiguous.map((item) => [item.field, item.columns]));
  const hasIdentity = FIELD_DEFS.some((def) => def.identity && mapping[def.key] !== undefined);
  return <div className="sheet-mapper">
    <p>請指定「{report.name}」的欄位：{report.reason}</p>
    <label className="header-row">表頭在第 <input type="number" min={1} value={headerRow + 1} onChange={(event) => setHeaderRow(Math.max(0, Number(event.target.value) - 1))} /> 列</label>
    <div className="mapper-grid">
      {FIELD_DEFS.map((def) => <label key={def.key} className={ambiguousFields.has(def.key) ? "ambiguous" : ""}>
        <span>{def.label}{def.identity || def.label.includes("選填") ? "" : "（選填）"}{ambiguousFields.has(def.key) ? "｜有歧義" : ""}</span>
        <select value={mapping[def.key] ?? ""} onChange={(event) => setMapping({ ...mapping, [def.key]: event.target.value === "" ? undefined : Number(event.target.value) })}>
          <option value="">不使用</option>
          {options.map((option) => <option key={option.index} value={option.index}>{option.label}{ambiguousFields.get(def.key)?.includes(option.index) ? "（候選）" : ""}</option>)}
        </select>
      </label>)}
    </div>
    <div className="mapper-actions">
      <button className="secondary" disabled={!hasIdentity} onClick={() => onApply(Object.fromEntries(Object.entries(mapping).filter(([, value]) => value !== undefined)) as Mapping, headerRow)}>套用欄位並讀取</button>
      <button className="text-btn" onClick={onSkip}>略過這張工作表</button>
    </div>
    <small>{hasIdentity ? "" : "要讀取這張工作表，至少指定商品、品牌、供應商或製造商其中一欄；不需要的話按「略過這張工作表」。"}</small>
  </div>;
}

function EvidenceDetail({ evidence, onClose }: { evidence: Evidence; onClose: () => void }) {
  const isNews = evidence.relation === "news";
  const rows: [string, string | undefined][] = [
    [isNews ? "新聞標題" : "官方紀錄商品", evidence.recordProduct || evidence.title],
    ["官方紀錄業者", evidence.recordCompany], ["品牌", evidence.recordBrand], ["進口品項", evidence.importItem],
    ["批號／批次", evidence.lots?.length ? evidence.lots.join("、") : isNews ? undefined : "官方紀錄未載明批號"],
    ["日期", evidence.date], ["來源／機關", evidence.source], ["違規原因／檢出", evidence.reason], ["處理情形", evidence.action], ["刊播媒體／公告", evidence.media],
    ["內文解析商品", evidence.parsedProducts?.join("、")], ["內文解析業者", evidence.parsedCompanies?.join("、")], ["新聞證據句", evidence.evidenceSentence],
  ];
  return <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
    <section className="review-modal evidence-modal" role="dialog" aria-modal="true" aria-label="證據詳情">
      <button className="close" onClick={onClose} aria-label="關閉">×</button>
      <p className="eyebrow">EVIDENCE DETAIL</p>
      <h2>{evidence.kind}</h2>
      <div className="relation-box"><strong>比對原因</strong><p>{evidence.basis}</p></div>
      <dl className="evidence-detail">{rows.filter(([, value]) => value).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      {evidence.otherSources?.length ? <div className="other-sources"><strong>同一事件的其他報導</strong>{evidence.otherSources.map((source) => <a key={source.url} href={source.url} target="_blank" rel="noreferrer">{source.date}｜{source.source}｜{source.title}</a>)}</div> : null}
      <div className="evidence-links">
        <a className="source-link" href={evidence.url} target="_blank" rel="noreferrer">{isNews ? "開啟新聞原文 ↗" : "開啟官方原始證據 ↗"}</a>
        {evidence.attachmentUrl && evidence.attachmentUrl.split("｜").map((url, index) => <a key={url} className="source-link secondary-link" href={url} target="_blank" rel="noreferrer">附件 {index + 1} ↗</a>)}
      </div>
    </section>
  </div>;
}

export function CheckPage({ data, loading, onSubmitNews }: { data: SiteData | null; loading: boolean; onSubmitNews: () => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [keyword, setKeyword] = useState("");
  const [rows, setRows] = useState<UploadRow[]>([]);
  const [fileName, setFileName] = useState("");
  const [workbook, setWorkbook] = useState<XLSX.WorkBook | null>(null);
  const [manual, setManual] = useState<Record<string, ManualSheet>>({});
  const [reports, setReports] = useState<SheetReport[]>([]);
  const [results, setResults] = useState<Result[]>(() => {
    try { return (JSON.parse(localStorage.getItem(STORAGE_KEY) || "null")?.results as Result[]) || []; } catch { return []; }
  });
  const [checkedName, setCheckedName] = useState("");
  const [filter, setFilter] = useState<"all" | Status>("all");
  const [selected, setSelected] = useState<Evidence | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const period = checkPeriod();
  const warnings = useMemo(() => data ? coverageWarnings(data) : [], [data]);
  const shown = useMemo(() => filter === "all" ? results : results.filter((item) => item.status === filter), [results, filter]);
  const counts = useMemo(() => Object.fromEntries(STATUS_ORDER.map((status) => [status, results.filter((item) => item.status === status).length])) as Record<Status, number>, [results]);

  function readWorkbook(book: XLSX.WorkBook, manualMap: typeof manual) {
    const toAoa = (sheet: unknown) => XLSX.utils.sheet_to_json<unknown[]>(sheet as XLSX.WorkSheet, { header: 1, defval: "", blankrows: true, raw: false });
    const analyzed = analyzeWorkbook(book as never, toAoa, manualMap);
    setReports(analyzed.reports); setRows(analyzed.rows);
    if (!analyzed.rows.length && !analyzed.reports.some((report) => report.status === "needsMapping")) setError("沒有可查核的資料列，請確認工作表內有商品、品牌或業者名稱。");
  }

  async function readFile(file: File) {
    setError(""); setResults([]);
    try {
      if (file.size > 15 * 1024 * 1024) throw new Error("檔案超過 15 MB 上限。");
      // Excel 只在瀏覽器本機解析，不會上傳到任何伺服器。
      const book = XLSX.read(await file.arrayBuffer(), { type: "array", cellDates: true });
      setWorkbook(book); setManual({}); setFileName(file.name);
      readWorkbook(book, {});
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Excel 讀取失敗。"); }
  }

  function applyMapping(sheet: string, setting: ManualSheet) {
    if (!workbook) return;
    const next = { ...manual, [sheet]: setting };
    setManual(next); readWorkbook(workbook, next);
  }

  const [queued, setQueued] = useState<{ rows: UploadRow[]; name: string } | null>(null);
  // 資料載入完成後，自動執行載入期間按下的查核。
  useEffect(() => { if (data && queued) { const job = queued; setQueued(null); run(job.rows, job.name); } }, [data, queued]); // eslint-disable-line react-hooks/exhaustive-deps

  function run(target: UploadRow[], name: string) {
    if (!data) { setQueued({ rows: target, name }); setError(""); return; }
    setBusy(true); setError(""); setFilter("all");
    // 讓按鈕狀態先更新，再進行比對。
    window.setTimeout(() => {
      const official = officialRecords(data); const news = newsRecords(data);
      const checked = target.map((row) => checkRow(row, official, news, data.aliases));
      setResults(checked); setCheckedName(name); setBusy(false);
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ name, results: checked, at: new Date().toISOString() })); } catch { /* 容量不足時不保存 */ }
      document.getElementById("results")?.scrollIntoView({ behavior: "smooth" });
    }, 30);
  }

  function runKeyword() {
    const value = clean(keyword);
    if (value.length < 2) { setError("請輸入至少 2 個字的商品、品牌或供應商名稱（可用簡稱）。"); return; }
    run([emptyRow({ keyword: value })], `關鍵字：${value}`);
  }

  function exportResults() {
    const sheet = XLSX.utils.json_to_sheet(results.map((item) => ({
      "工作表": item.sheet || "", "列號": item.rowNumber || "", "關鍵字": item.keyword || "", "商品": item.product, "品牌": item.brand, "供應商": item.supplier, "製造商／進口商": item.manufacturer, "批號": item.lot, "統編（選填）": item.taxId,
      "查核結果": item.status, "命中筆數": item.count, "最新日期": item.latest, "候選名稱": item.candidates.map((c) => `${c.name}（${c.matchType === "alias" ? "別名" : "簡稱"}）`).join("｜"),
      "比對原因": item.evidence.map((e) => e.basis).join("｜"), "紀錄商品": item.evidence.map((e) => e.recordProduct || e.title).join("｜"), "紀錄業者": item.evidence.map((e) => e.recordCompany || "").join("｜"),
      "批號／批次": item.evidence.map((e) => (e.lots || []).join("、")).join("｜"), "處理情形": item.evidence.map((e) => e.action || "").join("｜"), "證據連結": item.evidence.map((e) => e.url).join("｜"), "備註": item.note,
    })));
    const book = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(book, sheet, "查核結果");
    const coverage = XLSX.utils.aoa_to_sheet([["查核期間", period.label], ["資料時間", data?.manifest?.generatedAt || ""], ["覆蓋缺口", warnings.join("\n") || "無"]]);
    XLSX.utils.book_append_sheet(book, coverage, "查核範圍");
    XLSX.writeFile(book, `食安合規查核結果_${period.end}.xlsx`);
  }

  function downloadTemplate() {
    const sheet = XLSX.utils.aoa_to_sheet([["商品名稱", "品牌", "供應商名稱", "製造商／進口商名稱", "內容物／原料", "批號", "統一編號（選填）", "商品／廣告網址（選填）"], ["熬雞精", "老協珍", "老協珍股份有限公司", "", "雞", "", "", ""]]);
    const book = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(book, sheet, "查詢清單"); XLSX.writeFile(book, "食安合規查核_範本.xlsx");
  }

  const readCount = reports.filter((report) => report.status === "read").length;

  return <>
    <section className="hero" id="top">
      <div className="hero-copy">
        <p className="eyebrow">FOOD SAFETY COMPLIANCE CHECK</p>
        <h1>商品、品牌、供應商<br /><em>官方紀錄一次查核</em></h1>
        <p className="lead">查詢 {period.label}（台灣時間）的食藥署違規廣告、邊境查驗不合格、回收與食安公告、地方衛生局資料，以及值得人工查證的新聞。新聞只作線索，不等同官方認定。</p>
        <div className="source-chips"><span>官方資料優先</span><span>簡稱／別名只列候選</span><span>Excel 本機解析不上傳</span><span>批號層級判讀</span></div>
      </div>
      <div className="upload-card">
        <div className="step-label"><span>1</span>單筆關鍵字或 Excel 批次</div>
        <div className="quick-search">
          <label htmlFor="quick-keyword">商品名、品牌、供應商名稱或簡稱</label>
          <div>
            <input id="quick-keyword" value={keyword} onChange={(event) => { setKeyword(event.target.value); setError(""); }} onKeyDown={(event) => event.key === "Enter" && !busy && runKeyword()} placeholder="例如：協發、老協珍、Olitalia" />
            <button disabled={!keyword.trim() || busy} onClick={runKeyword}>{queued ? "等待中…" : "查核"}</button>
          </div>
          <small>簡稱或品牌相符只會列為候選，不會直接認定為同一法人、商品或批次。</small>
        </div>
        <div className="or-divider"><span>或上傳原本的 Excel（可多個工作表）</span></div>
        <button className={`dropzone ${fileName ? "has-file" : ""}`} onClick={() => inputRef.current?.click()} onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); const file = event.dataTransfer.files[0]; if (file) readFile(file); }}>
          <input ref={inputRef} type="file" accept=".xlsx,.xls,.xlsm,.csv" hidden onChange={(event) => { const file = event.target.files?.[0]; if (file) readFile(file); event.target.value = ""; }} />
          <span className="file-icon">{fileName ? "✓" : "XL"}</span>
          <strong>{fileName || "拖曳 Excel 到這裡，或點擊選擇"}</strong>
          <small>{fileName ? `讀取 ${readCount}/${reports.length} 張工作表，共 ${rows.length} 筆` : "自動辨識表頭與常見欄名；統編、網址為選填"}</small>
        </button>
        {reports.length > 0 && <details className="sheet-report" open={reports.some((report) => report.status === "needsMapping")} key={reports.map((report) => report.status).join()}>
          <summary>工作表讀取情形（{readCount} 張讀取、{reports.length - readCount} 張略過或待指定）</summary>
          <ul>{reports.map((report) => <li key={report.name} className={report.status}>
            <b>{report.status === "read" ? "✓ 已讀取" : report.status === "needsMapping" ? "⚠ 待指定欄位" : "— 略過"}</b>
            <span>{report.name}{report.status === "read" ? `｜${report.rowCount} 筆｜表頭第 ${report.headerRowIndex + 1} 列｜${(Object.entries(report.mapping) as [FieldKey, number][]).map(([field, column]) => `${FIELD_DEFS.find((def) => def.key === field)?.label}＝${report.headers[column]}`).join("、")}` : ""}</span>
            <small>{report.reason}</small>
            {(report.status === "needsMapping" || (report.status === "read" && report.ambiguous.length > 0)) && <SheetMapper key={JSON.stringify(manual[report.name] || {})} report={report} onApply={(mapping, headerRowIndex) => applyMapping(report.name, { mapping, headerRowIndex })} onSkip={() => applyMapping(report.name, { skip: true })} />}
            {report.status === "skipped" && manual[report.name]?.skip && <button className="text-btn" onClick={() => applyMapping(report.name, {})}>改回讀取這張工作表</button>}
          </li>)}</ul>
        </details>}
        {queued && <p className="progress">資料下載中，完成後會自動查核「{queued.name}」…</p>}
        {error && <p className="error">{error}</p>}
        <div className="upload-actions">
          <button className="text-btn" onClick={downloadTemplate}>↓ 下載簡易範本</button>
          <button className="text-btn" onClick={() => { setRows(SAMPLE_ROWS); setFileName("範例清單"); setReports([]); }}>使用範例資料</button>
        </div>
        <button className="primary" disabled={!rows.length || busy} onClick={() => run(rows, fileName)}>{busy ? <><span className="spinner" />查核中…</> : `批次查核${rows.length ? `（${rows.length} 筆）` : ""}`}</button>
        <p className="privacy">{loading ? "官方與新聞資料下載中（首次約數秒，之後使用快取）…" : "Excel 在瀏覽器本機解析，不上傳到 GitHub 或其他服務；查核結果只保存在此裝置。"}</p>
      </div>
    </section>

    <section className="content" id="results">
      <div className="section-head">
        <div>
          <p className="eyebrow">CHECK RESULTS</p>
          <h2>查核結果</h2>
          <p>{results.length ? `${checkedName || "上次查核"}：${results.length} 筆。命中結果仍需人工核對同一性與批號。` : "輸入關鍵字或上傳清單後開始查核。"}</p>
        </div>
        <div className="section-actions">
          <button className="submit-news" onClick={onSubmitNews}>＋ 提交新聞線索</button>
          {results.length > 0 && <button className="export" onClick={exportResults}>↓ 匯出 Excel</button>}
        </div>
      </div>
      {warnings.length > 0 && <details className="warning-box coverage-warning"><summary>資料覆蓋不完整（{warnings.length} 項）：未命中不代表沒有紀錄，展開查看</summary><ul>{warnings.map((item) => <li key={item}>{item}</li>)}</ul></details>}
      <div className="result-legend six">{LEGEND.map((item) => <button key={item.status} className={`level-${STATUS_CLASS[item.status]} ${filter === item.status ? "active" : ""}`} onClick={() => setFilter(filter === item.status ? "all" : item.status)}>
        <b>{item.status}</b><strong>{counts[item.status] || 0}</strong><small>{item.text}</small>
      </button>)}</div>
      <div className="result-panel">{shown.length ? <div className="table-wrap"><table className="result-table">
        <thead><tr><th>查核結果</th><th>查核對象</th><th>證據（來源｜日期｜紀錄名稱｜比對原因）</th><th>人工補查</th></tr></thead>
        <tbody>{shown.map((item, index) => <tr key={`${item.sheet}-${item.rowNumber}-${item.keyword}-${index}`}>
          <td data-label="查核結果"><span className={`status status-${STATUS_CLASS[item.status]}`}>{item.status}</span><small className="date">最新：{item.latest}</small>{ADVISE_VERIFY.includes(item.status) && <small className="advise">建議加強查證</small>}</td>
          <td data-label="查核對象"><strong>{item.keyword || item.product || item.brand || item.supplier}</strong>
            <small>{item.keyword ? "關鍵字（同時比對商品、品牌、業者）" : [item.brand, item.supplier, item.manufacturer].filter(Boolean).join("｜")}</small>
            {item.lot && <small>批號：{item.lot}</small>}
            {item.sheet && <small className="optional">{item.sheet} 第 {item.rowNumber} 列</small>}
            {item.candidates.length > 0 && <small className="candidates">候選：{item.candidates.map((c) => `${c.name}（${c.matchType === "alias" ? "別名" : "簡稱"}，${c.count} 筆）`).join("、")}</small>}
          </td>
          <td data-label="證據">{item.evidence.length ? <div className="evidence-list">{item.evidence.slice(0, 4).map((evidence, i) => <button key={`${evidence.url}-${i}`} onClick={() => setSelected(evidence)}>
            <b>{evidence.kind}｜{evidence.source}</b>
            <span>{evidence.date}｜{evidence.recordProduct || evidence.title}{evidence.recordCompany ? `｜${evidence.recordCompany}` : ""}</span>
            {evidence.lots?.length ? <span className="lot">批號：{evidence.lots.join("、")}</span> : null}
            {evidence.action && <span className="action">處理：{evidence.action}</span>}
            <small>{evidence.basis}</small>
            {evidence.otherSources?.length ? <small>同事件另有 {evidence.otherSources.length} 則報導</small> : null}
            <em>查看完整紀錄 →</em>
          </button>)}{item.evidence.length > 4 && <small>另有 {item.evidence.length - 4} 筆，請匯出 Excel 查看</small>}</div>
            : <small>{item.note}{warnings.length ? "（部分來源未完整取得，見上方覆蓋說明）" : ""}</small>}</td>
          <td data-label="人工補查"><div className="search-actions"><a href={searchUrl("official", item.query)} target="_blank" rel="noreferrer">查官方 ↗</a><a href={searchUrl("news", item.query)} target="_blank" rel="noreferrer">查新聞 ↗</a></div><small className="note">{item.evidence.length ? item.note : ""}</small></td>
        </tr>)}</tbody>
      </table></div> : <div className="empty"><div className="radar"><i /><i /><i /></div><h3>{results.length ? "此分類沒有結果" : "尚未查核"}</h3><p>{results.length ? "點選上方其他分類，或再次點選取消篩選。" : "輸入關鍵字，或上傳 Excel 後開始查核。"}</p></div>}</div>
      <div className="method">
        <div><span className="method-icon">i</span><div><strong>判讀原則</strong><p>官方紀錄為主要依據；誇大不實以主管機關公告或裁處資料為準，不自動搜尋購物網站。簡稱或品牌相符只列候選；同業者其他商品或原料線索屬「建議加強查證」，不代表本商品違規。</p></div></div>
        <div className="law-links"><a href={ARTICLE_28_URL} target="_blank" rel="noreferrer">食安法第 28 條 ↗</a><a href={LAW_URL} target="_blank" rel="noreferrer">廣告認定準則 ↗</a></div>
      </div>
    </section>
    {selected && <EvidenceDetail evidence={selected} onClose={() => setSelected(null)} />}
  </>;
}
