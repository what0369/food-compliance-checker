import { useMemo, useState } from "react";
import type { SiteData } from "../lib/data";
import { formatTaipeiTime } from "../lib/period";
import { compact } from "../lib/text";
import type { NewsItem, OfficialItem } from "../lib/types";

type Tab = "central" | "local" | "daily" | "manual";
const PAGE = 100;

const officialText = (item: OfficialItem) => compact([item.kind, item.product, item.importItem, item.brand, item.company, item.manufacturer, item.authority, item.reason, item.media, item.action, item.city, ...(item.lots || [])].join(" "));
const newsText = (item: NewsItem) => compact([item.title, item.source, item.note, ...(item.products || []), ...(item.brands || []), ...(item.companies || []), ...(item.manufacturers || []), ...(item.importers || []), ...(item.suppliers || []), ...(item.retailers || []), ...(item.otherCompanies || []), ...(item.evidence || [])].join(" "));

function OfficialRow({ item, local, onCorrect }: { item: OfficialItem; local: boolean; onCorrect: (item: OfficialItem) => void }) {
  return <tr>
    <td data-label="類型／日期"><span className="database-kind">{item.kind}</span><small>{item.date}</small>{item.retainedFromPrevious && <small className="retained">沿用上次成功資料</small>}</td>
    <td data-label="商品"><strong>{item.product || "未提供"}</strong>{item.importItem && item.importItem !== item.product && <small>進口品項：{item.importItem}</small>}{item.brand && <small>品牌：{item.brand}</small>}{item.lots?.length ? <small>批號：{item.lots.join("、")}</small> : null}</td>
    <td data-label="業者"><strong>{item.company || "未提供"}</strong>{item.manufacturer && <small>製造／出口：{item.manufacturer}</small>}{item.correctionIssueUrl && <small className="correction-badge">✓ 人工核准修正</small>}</td>
    <td data-label="原因／處理"><span>{item.reason || "未提供"}</span><small>{[item.action, item.media].filter(Boolean).join("｜")}</small></td>
    <td data-label="來源"><small>{[item.authority, item.channel, item.city].filter(Boolean).join("｜")}</small>
      <a href={item.url} target="_blank" rel="noreferrer">開啟官方來源 ↗</a>
      {item.attachmentUrl && item.attachmentUrl.split("｜").map((url, index) => <a key={url} href={url} target="_blank" rel="noreferrer">附件 {index + 1} ↗</a>)}
      {local && <button className="correction-link correction-button" onClick={() => onCorrect(item)}>提出欄位修正</button>}
    </td>
  </tr>;
}

function NewsRow({ item, onCorrect }: { item: NewsItem; onCorrect: (item: NewsItem) => void }) {
  const roles: [string, string[] | undefined][] = [["製造商", item.manufacturers], ["進口商", item.importers], ["供應／來源", item.suppliers], ["販售／通路", item.retailers], ["其他", item.otherCompanies]];
  return <tr>
    <td data-label="日期／來源"><strong>{item.date}</strong><small>{item.source}</small></td>
    <td data-label="標題"><strong>{item.title}</strong>
      <div className="parse-badges"><span className={`parse-badge ${item.parseStatus === "parsed" ? "parsed" : "title-only"}`}>{item.parseStatus === "parsed" ? "內文已解析" : "僅取得標題"}</span>{item.correctionIssueUrl && <span className="parse-badge corrected">人工修正</span>}{item.eventSources && item.eventSources.length > 1 && <span className="parse-badge event">同事件 {item.eventSources.length} 個來源</span>}</div>
      {item.eventSources && item.eventSources.length > 1 && <details className="event-sources"><summary>其他來源</summary>{item.eventSources.filter((source) => source.url !== (item.articleUrl || item.url)).map((source) => <a key={source.url} href={source.url} target="_blank" rel="noreferrer">{source.date}｜{source.source}</a>)}</details>}
    </td>
    <td data-label="商品／品牌"><span>{item.products?.join("、") || "—"}</span>{item.brands?.length ? <small>品牌：{item.brands.join("、")}</small> : null}</td>
    <td data-label="業者角色"><div className="news-role-list">{roles.filter(([, values]) => values?.length).map(([label, values]) => <small key={label}><b>{label}</b>{values!.join("、")}</small>)}{!roles.some(([, values]) => values?.length) && <small>未解析出業者</small>}</div></td>
    <td data-label="證據句"><span>{item.evidence?.[0] || (item.parseStatus === "parsed" ? "未取得直接證據句" : "僅取得標題")}</span>{item.note && <small>說明：{item.note}</small>}</td>
    <td data-label="原文"><a href={item.articleUrl || item.url} target="_blank" rel="noreferrer">開啟原文 ↗</a>{item.issueUrl && <a href={item.issueUrl} target="_blank" rel="noreferrer">審核紀錄 ↗</a>}<button className="correction-link correction-button" onClick={() => onCorrect(item)}>回報解析修正</button></td>
  </tr>;
}

export function DatabasePage({ data, onCorrectLocal, onCorrectNews }: { data: SiteData; onCorrectLocal: (item: OfficialItem) => void; onCorrectNews: (item: NewsItem) => void }) {
  const [tab, setTab] = useState<Tab>("central");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const central = useMemo(() => [...data.official.ads, ...data.official.imports, ...data.official.recalls, ...data.official.testing].sort((a, b) => b.date.localeCompare(a.date)), [data]);
  const localMatchable = useMemo(() => data.local.records.filter((item) => item.matchable !== false), [data]);
  const localPending = useMemo(() => data.local.records.filter((item) => item.parseStatus === "failed"), [data]);
  const localNoEvidence = useMemo(() => data.local.records.filter((item) => item.matchable === false && item.parseStatus !== "failed"), [data]);
  const filtered = useMemo(() => {
    const q = compact(query);
    if (tab === "central" || tab === "local") {
      const items = tab === "central" ? central : localMatchable;
      return (q ? items.filter((item) => officialText(item).includes(q)) : items) as (OfficialItem | NewsItem)[];
    }
    const items = tab === "daily" ? data.news.items : data.manual.items;
    return (q ? items.filter((item) => newsText(item).includes(q)) : items) as (OfficialItem | NewsItem)[];
  }, [tab, query, central, localMatchable, data]);
  const tabs: { id: Tab; label: string; count: number; updated: string; sub: string }[] = [
    { id: "central", label: "中央官方", count: central.length, updated: data.official.updatedAt, sub: `違規廣告 ${data.official.ads.length}｜邊境 ${data.official.imports.length}｜回收公告 ${data.official.recalls.length}｜查核檢驗 ${data.official.testing.length}` },
    { id: "local", label: "地方衛生局", count: localMatchable.length, updated: data.local.updatedAt, sub: `原始 ${data.local.records.length}｜待確認 ${localPending.length}` },
    { id: "daily", label: "每日新聞", count: data.news.items.length, updated: data.news.updatedAt, sub: `${data.news.eventCount ?? "—"} 個事件` },
    { id: "manual", label: "人工核准新聞", count: data.manual.items.length, updated: data.manual.updatedAt, sub: "管理者核准後收錄" },
  ];
  return <section className="database-page-inline">
    <header className="page-head"><p className="eyebrow">COLLECTED DATA</p><h2>資料庫</h2><p>查核期間內目前收錄的紀錄。可搜尋商品、品牌、業者、批號或新聞關鍵字。</p></header>
    <div className="database-summary">{tabs.map((item) => <button key={item.id} className={tab === item.id ? "active" : ""} onClick={() => { setTab(item.id); setLimit(PAGE); }}>
      <strong>{item.count.toLocaleString()}</strong><span>{item.label}</span><small>{item.sub}</small><small>更新：{formatTaipeiTime(item.updated)}</small>
    </button>)}</div>
    {tab === "local" && <>
      <div className="local-count-panel four">
        <div><span>原始收錄</span><strong>{data.local.records.length.toLocaleString()}</strong><small>全部地方紀錄</small></div>
        <div><span>可查核</span><strong>{localMatchable.length.toLocaleString()}</strong><small>參與自動比對</small></div>
        <div><span>待確認</span><strong>{localPending.length.toLocaleString()}</strong><small>正文缺漏、附件損壞、掃描檔或原頁失效</small></div>
        <div><span>已解析但無可比對證據</span><strong>{localNoEvidence.length.toLocaleString()}</strong><small>公告已讀取，未發現不合格證據</small></div>
      </div>
      {localPending.length > 0 && <details className="source-pending"><summary>展開 {localPending.length} 筆待確認公告及失敗原因</summary>
        <p>待確認的資料不參與違規判定，也不代表沒有違規。連線逾時會自動重試；原頁失效只在官方來源、標題、日期一致且候選唯一時才更新網址（舊網址保留）。</p>
        <ul>{localPending.map((item, index) => <li key={`${item.url}-${index}`}><a href={item.url} target="_blank" rel="noreferrer">{item.city}｜{item.date}｜{item.media || item.product}</a><span>{item.reason}</span></li>)}</ul>
      </details>}
      <div className="city-table-wrap"><table className="city-table"><thead><tr><th>地方</th><th>收錄方式</th><th>直接收錄筆數</th><th>食藥署轉載筆數</th><th>涵蓋說明</th></tr></thead>
        <tbody>{data.local.cities.map((city) => <tr key={city.city}><td data-label="地方"><b>{city.city}</b></td><td data-label="收錄方式">{city.channels.join("＋")}</td><td data-label="直接">{city.directCount}</td><td data-label="轉載">{city.relayCount}</td><td data-label="說明"><small>{city.note || "—"}</small></td></tr>)}</tbody></table></div>
    </>}
    <div className="database-toolbar">
      <label htmlFor="database-search">搜尋</label>
      <input id="database-search" value={query} onChange={(event) => { setQuery(event.target.value); setLimit(PAGE); }} placeholder="商品、品牌、業者、批號或新聞關鍵字" />
      <span>找到 {filtered.length.toLocaleString()} 筆</span>
    </div>
    <div className="database-table-wrap"><table className="database-table">
      <thead>{tab === "central" || tab === "local" ? <tr><th>類型／日期</th><th>商品</th><th>業者</th><th>原因／處理</th><th>來源</th></tr> : <tr><th>日期／來源</th><th>標題</th><th>商品／品牌</th><th>業者角色</th><th>證據句</th><th>原文</th></tr>}</thead>
      <tbody>{filtered.slice(0, limit).map((item, index) => "product" in item ? <OfficialRow key={`${item.url}-${index}`} item={item} local={tab === "local"} onCorrect={onCorrectLocal} /> : <NewsRow key={`${item.url}-${index}`} item={item} onCorrect={onCorrectNews} />)}</tbody>
    </table>{!filtered.length && <div className="database-empty">沒有符合的資料。</div>}</div>
    {filtered.length > limit && <button className="secondary load-more" onClick={() => setLimit(limit + PAGE)}>顯示更多（目前 {limit}／{filtered.length}）</button>}
  </section>;
}
