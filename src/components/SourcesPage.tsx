import type { SiteData } from "../lib/data";
import { formatTaipeiTime } from "../lib/period";
import type { SourceStatus } from "../lib/types";

const METHOD: Record<string, { how: string; frequency: string }> = {
  "central-ads": { how: "下載食藥署開放資料（資料集 6949）ZIP/JSON，保留處分或刊播日期在查核期間內者", frequency: "每日" },
  "central-imports": { how: "下載食藥署開放資料（資料集 6133）JSON；記錄進口品項、牌名、進口商、製造廠、原因、處置與批號（如有）", frequency: "每日" },
  "central-recalls": { how: "以食藥署「新聞 API 服務」查詢回收、下架、不合格、檢出等關鍵字，篩選食品相關新聞，從全文抽取業者、商品與批號", frequency: "每日" },
  "central-testing": { how: "逐頁讀取食藥署「食品查核及檢驗資訊平台」（每頁 10 筆、依月份分段），只收錄不合格、列為加強管理或有裁罰的案件；證據連結以業者、產品與稽查日期重新查詢平台", frequency: "每日（檢查各月份筆數，有變動才重讀；首次分批回補）" },
  "local-fda-relay": { how: "逐頁讀取食藥署「國內衛生局新聞」，篩選標題含風險事件詞者，再讀取內文抽取業者、商品與處理方式", frequency: "每日（首次回補至前一年度 1 月 1 日）" },
  "news-daily": { how: "Google 新聞 RSS 關鍵字搜尋；解碼原始文章網址並去除追蹤參數，盡量讀取內文分欄解析，同網址只留一筆，同事件多來源合併", frequency: "每日（每次最多解析 60 篇新文章）" },
  "news-manual": { how: "同事免登入提交網址，管理者核准後解析並收錄；人工修正於每日更新後持續套用", frequency: "核准後立即" },
};

function methodOf(source: SourceStatus) {
  if (METHOD[source.id]) return METHOD[source.id];
  if (/announcements/.test(source.id)) return { how: "讀取地方衛生局公告清單、正文與 PDF 附件並逐篇解析；缺正文、附件損壞或掃描檔列為待確認", frequency: "每日" };
  if (/dataset/.test(source.id)) return { how: "讀取地方政府開放資料（CSV/JSON，每季或每年一份）；主要連結失敗時改用同一資源的官方 CSV", frequency: "每日檢查；官方約每季或每年發布" };
  return { how: "—", frequency: "每日" };
}

export function SourcesPage({ data }: { data: SiteData }) {
  const sources = data.manifest?.sources || [];
  const groups: [string, SourceStatus[]][] = [
    ["中央官方", sources.filter((source) => source.group === "central")],
    ["地方衛生局", sources.filter((source) => source.group === "local")],
    ["新聞", sources.filter((source) => source.group === "news" || source.group === "manual")],
  ];
  return <section className="sources-inline">
    <header className="page-head"><p className="eyebrow">DATA SOURCES</p><h2>資料來源</h2>
      <p>查核期間：{data.manifest?.period.start} 至 {data.manifest?.period.end}（台灣時間，前一年度 1 月 1 日至今）。資料產生時間：{formatTaipeiTime(data.manifest?.generatedAt)}。GitHub Actions 每天台灣時間約 08:20 自動更新（排程可能延遲），更新成功後自動發布並核對正式站資料。</p>
    </header>
    <div className="source-priority"><strong>判讀優先順序</strong><p><b>官方紀錄</b>是主要依據；<b>新聞</b>只作人工查證線索。來源失敗時保留上次成功資料與原擷取時間，並在此頁與查核結果標示。</p></div>
    {groups.map(([title, items]) => <section className="source-group" key={title}>
      <h3>{title}</h3>
      <div className="source-table-wrap"><table className="source-table">
        <thead><tr><th>來源</th><th>狀態</th><th>筆數</th><th>最後成功更新</th><th>涵蓋範圍</th><th>蒐集方式／頻率</th></tr></thead>
        <tbody>{items.map((source) => <tr key={source.id}>
          <td data-label="來源"><b>{source.name}</b><small>{source.channel}</small>{source.url && <a href={source.url} target="_blank" rel="noreferrer">官方頁面 ↗</a>}</td>
          <td data-label="狀態"><span className={`source-state ${source.ok ? "ok" : "warn"}`}>{source.status}</span>{source.message && <small>{source.message}</small>}
            {source.failures && source.failures.length > 0 && <details><summary>失敗明細 {source.failures.length} 筆</summary><ul>{source.failures.map((failure, index) => <li key={`${failure.url}-${index}`}><a href={failure.url} target="_blank" rel="noreferrer">{failure.label}</a></li>)}</ul></details>}</td>
          <td data-label="筆數">{source.recordCount.toLocaleString()}</td>
          <td data-label="最後成功">{formatTaipeiTime(source.lastSuccessAt || undefined)}</td>
          <td data-label="涵蓋"><small>{source.coverage?.note || (source.coverage?.from ? `${source.coverage.from} 至 ${source.coverage.to}` : "—")}</small></td>
          <td data-label="方式"><small>{methodOf(source).how}</small><small>頻率：{methodOf(source).frequency}</small></td>
        </tr>)}</tbody>
      </table></div>
    </section>)}
    <section className="source-group"><h3>地方衛生局收錄方式</h3>
      <div className="source-table-wrap"><table className="source-table"><thead><tr><th>地方</th><th>直接收錄</th><th>食藥署轉載</th><th>說明</th></tr></thead>
        <tbody>{data.local.cities.map((city) => <tr key={city.city}><td data-label="地方"><b>{city.city}</b></td><td data-label="直接收錄">{city.directStatus}（{city.directCount} 筆）</td><td data-label="轉載">{city.relayCount} 筆</td><td data-label="說明"><small>{city.note || "—"}</small></td></tr>)}</tbody></table></div>
    </section>
    <section className="source-group"><h3>使用限制</h3>
      <ul className="source-notes">
        <li>簡稱、品牌或別名相符只用來找候選，不能直接認定為同一法人、商品或批次。</li>
        <li>食品誇大不實以主管機關公告或裁處資料為主，不自動搜尋購物網站。</li>
        <li>新聞內文無法讀取時標為「僅取得標題」；無法確認的欄位留空，不猜測業者身分。</li>
        <li>「目前收錄資料未發現相關紀錄」不代表沒有違規；來源失敗或官方尚未公布的期間會在查核結果標示。</li>
      </ul>
    </section>
  </section>;
}
