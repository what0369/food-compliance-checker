/**
 * 部署後讀取「正式網站」上的資料，確認正式站已使用這次更新的資料：
 * 1. manifest.json 的 generatedAt 與本次建置相同（或與 EXPECTED_GENERATED_AT 相同）
 * 2. 各資料檔的實際筆數與 manifest 記載一致
 * 3. 首頁載入的 JS 檔與本次建置相同
 * GitHub Pages 有快取，最多重試約 10 分鐘。
 */
import { readFile } from "node:fs/promises";

const site = (process.argv[2] || process.env.SITE_URL || "").replace(/\/?$/, "/");
if (!/^https:\/\//.test(site)) throw new Error("請提供正式網站網址");
const built = JSON.parse(await readFile(new URL("../dist/data/manifest.json", import.meta.url), "utf8"));
const expected = process.env.EXPECTED_GENERATED_AT || built.generatedAt;
const builtIndex = await readFile(new URL("../dist/index.html", import.meta.url), "utf8");
const builtScript = builtIndex.match(/assets\/index-[^"']+\.js/)?.[0];
const bust = () => `ts=${Date.now()}`;
const get = async (path, type = "json") => {
  const response = await fetch(`${site}${path}${path.includes("?") ? "&" : "?"}${bust()}`, { headers: { "Cache-Control": "no-cache" } });
  if (!response.ok) throw new Error(`${path} HTTP ${response.status}`);
  return type === "json" ? response.json() : response.text();
};

let lastError = "";
for (let attempt = 1; attempt <= 40; attempt += 1) {
  try {
    const [manifest, official, local, news, manual, index] = await Promise.all([get("data/manifest.json"), get("data/official.json"), get("data/local-official.json"), get("data/news.json"), get("data/manual-news.json"), get("", "text")]);
    const actual = {
      ads: official.ads?.length || 0, imports: official.imports?.length || 0, recalls: official.recalls?.length || 0, testing: official.testing?.length || 0,
      localRaw: local.records?.length || 0, news: news.items?.length || 0, manual: manual.items?.length || 0,
    };
    const problems = [];
    if (manifest.generatedAt !== expected) problems.push(`manifest 時間 ${manifest.generatedAt} ≠ 預期 ${expected}`);
    for (const [key, count] of Object.entries(actual)) if (manifest.counts[key] !== count) problems.push(`${key} 筆數 ${count} ≠ manifest ${manifest.counts[key]}`);
    if (builtScript && !index.includes(builtScript)) problems.push(`首頁尚未載入本次建置 ${builtScript}`);
    if (!problems.length) {
      console.log(["## 正式站驗證通過", "", `- 網址：${site}`, `- 資料時間：${manifest.generatedAt}`, `- 版本：v${manifest.version}`, `- 筆數：${Object.entries(actual).map(([k, v]) => `${k} ${v}`).join("、")}`, `- 來源成功：${manifest.sources.filter((s) => s.ok).length}/${manifest.sources.length}`].join("\n"));
      process.exit(0);
    }
    lastError = problems.join("；");
  } catch (error) { lastError = error instanceof Error ? error.message : String(error); }
  console.error(`第 ${attempt} 次檢查未通過：${lastError}`);
  await new Promise((resolve) => setTimeout(resolve, 15_000));
}
console.log(`## 正式站驗證失敗\n\n${lastError}`);
process.exit(1);
