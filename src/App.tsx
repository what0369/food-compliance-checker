import { useEffect, useMemo, useState } from "react";
import { BUILD_LABEL, VERSION_LABEL } from "./config";
import { CheckPage } from "./components/CheckPage";
import { DatabasePage } from "./components/DatabasePage";
import { SourcesPage } from "./components/SourcesPage";
import { AdminPage } from "./components/AdminPage";
import { LocalCorrectionModal, NewsCorrectionModal, NewsSubmitModal } from "./components/SubmitModals";
import { loadSiteData, type SiteData } from "./lib/data";
import { checkPeriod, formatTaipeiTime } from "./lib/period";
import { canonicalUrl } from "./lib/submit";
import type { NewsItem, OfficialItem } from "./lib/types";

type Route = "check" | "database" | "sources" | "admin";
const ROUTES: Record<string, Route> = { "#/database": "database", "#/sources": "sources", "#/admin-review": "admin" };
const routeFromHash = () => ROUTES[window.location.hash] || "check";

export default function App() {
  const [route, setRoute] = useState<Route>(routeFromHash);
  const [data, setData] = useState<SiteData | null>(null);
  const [loadError, setLoadError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [localFix, setLocalFix] = useState<OfficialItem | null>(null);
  const [newsFix, setNewsFix] = useState<NewsItem | null>(null);
  const period = checkPeriod();

  useEffect(() => {
    const sync = () => { setRoute(routeFromHash()); window.scrollTo({ top: 0 }); };
    window.addEventListener("hashchange", sync);
    loadSiteData().then(setData).catch((error) => setLoadError(error instanceof Error ? error.message : "資料載入失敗"));
    return () => window.removeEventListener("hashchange", sync);
  }, []);

  const knownUrls = useMemo(() => new Set([...(data?.news.items || []), ...(data?.manual.items || [])].flatMap((item) => [item.url, item.articleUrl, item.canonicalUrl]).filter((url): url is string => Boolean(url)).map((url) => canonicalUrl(url) || url)), [data]);
  const go = (hash: string) => { window.location.hash = hash; };
  const nav: [Route, string, string][] = [["check", "查核", "#/"], ["database", "資料庫", "#/database"], ["sources", "資料來源", "#/sources"], ["admin", "管理審核", "#/admin-review"]];

  return <main>
    <header className="topbar">
      <a className="brand" href="#/"><span>查</span><div><b>食品安全合規查核</b><small>FOOD SAFETY CHECK <span>{VERSION_LABEL}</span></small></div></a>
      <nav className="top-actions" aria-label="主要頁面">
        {nav.map(([id, label, hash]) => <button key={id} className={`database-link ${route === id ? "current" : ""} ${id === "admin" ? "admin-entry" : ""}`} onClick={() => go(hash)}>{label}</button>)}
        <div className="period"><i />查核期間 {period.label}</div>
      </nav>
    </header>
    {loadError && <p className="warning-box page-warning">資料載入失敗：{loadError}</p>}
    {route === "check" && <CheckPage data={data} loading={!data} onSubmitNews={() => setSubmitting(true)} />}
    {route !== "check" && <div className="subpage">
      {!data && route !== "admin" ? <div className="database-loading"><span className="spinner" />資料載入中…</div>
        : route === "database" && data ? <DatabasePage data={data} onCorrectLocal={setLocalFix} onCorrectNews={setNewsFix} />
          : route === "sources" && data ? <SourcesPage data={data} />
            : route === "admin" ? <AdminPage onExit={() => go("#/")} /> : null}
    </div>}
    {submitting && <NewsSubmitModal knownUrls={knownUrls} onClose={() => setSubmitting(false)} />}
    {localFix && <LocalCorrectionModal item={localFix} onClose={() => setLocalFix(null)} />}
    {newsFix && <NewsCorrectionModal item={newsFix} onClose={() => setNewsFix(null)} />}
    <footer>
      <span>食品安全合規查核 · 官方紀錄為主、新聞為輔的初篩工具</span>
      <span>資料更新：{formatTaipeiTime(data?.manifest?.generatedAt)}</span>
      <span className="version-label">版本 {VERSION_LABEL} · {BUILD_LABEL}</span>
    </footer>
  </main>;
}
