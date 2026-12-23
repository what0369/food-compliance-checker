import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = await mkdtemp(join(tmpdir(), "fcc-data-"));
process.env.DATA_DIR = dir;
const { updateOfficial, updateNews } = await import("./update-data.mjs");
const { buildManifest } = await import("./manifest.mjs");
const { fdaNewsRecords, isFoodRiskNews } = await import("./update-fda-news.mjs");
const { taipeiPeriod } = await import("./lib/period.mjs");

const now = new Date("2026-12-15T01:00:00Z");
const period = taipeiPeriod(now);
const read = async (name) => JSON.parse(await readFile(join(dir, name), "utf8"));

test("中央來源部分失敗：成功者先收錄，失敗者保留上次資料與原擷取時間", async () => {
  await writeFile(join(dir, "official.json"), JSON.stringify({
    updatedAt: "2026-12-10T00:00:00.000Z",
    sources: [{ id: "central-imports", lastSuccessAt: "2026-12-10T00:00:00.000Z", coverage: { from: "2020-01-01", to: "2026-12-09" } }],
    ads: [{ kind: "違規食品廣告", product: "舊廣告", date: "2026-01-01" }],
    imports: [{ kind: "邊境查驗不合格", product: "花椒粉", company: "香料進口有限公司", date: "2026-05-01" }, { kind: "邊境查驗不合格", product: "過期資料", date: "2024-05-01" }],
  }));
  const output = await updateOfficial(now, period, {
    ads: async () => ({ records: [{ kind: "違規食品廣告", product: "新廣告", date: "2026-12-01" }], coverage: { from: "2010-01-01", to: "2026-12-12" } }),
    imports: async () => { throw Object.assign(new Error("timeout"), { name: "TimeoutError" }); },
    recalls: async () => ({ records: [], failures: [{ url: "x", label: "HTTP 500" }], coverage: null }),
    testing: async () => ({ records: [], failures: [], coverage: null, backfilling: true, note: "回補中：已讀完 1/24 個月" }),
  });
  assert.deepEqual(output.ads.map((item) => item.product), ["新廣告"]);
  assert.deepEqual(output.imports.map((item) => item.product), ["花椒粉"], "查核期間外的舊資料不保留");
  assert.equal(output.imports[0].retainedFromPrevious, true);
  assert.equal(output.imports[0].lastRetrievedAt, "2026-12-10T00:00:00.000Z");
  const status = Object.fromEntries(output.sources.map((item) => [item.id, item]));
  assert.equal(status["central-ads"].ok, true);
  assert.equal(status["central-imports"].status, "本次更新失敗");
  assert.equal(status["central-imports"].lastSuccessAt, "2026-12-10T00:00:00.000Z");
  assert.match(status["central-imports"].message, /連線逾時/);
  assert.equal(status["central-recalls"].status, "部分內容取得失敗");
  assert.equal(output.importsAvailable, false);
  assert.equal(status["central-testing"].status, "已連線（回補中）");
});

test("新聞部分查詢失敗仍收錄成功者；同網址只留一筆並保留舊解析", async () => {
  await writeFile(join(dir, "news.json"), JSON.stringify({ items: [{ title: "協發行胡椒粉不合格下架 - A報", url: "https://a.example/n/1", date: "2026-12-01", source: "A報", parseStatus: "parsed", parseVersion: 5, products: ["白胡椒粉"] }] }));
  await writeFile(join(dir, "news-corrections.json"), JSON.stringify({ items: [] }));
  let calls = 0;
  const fetcher = async (query) => {
    calls += 1;
    if (query.includes("裁罰")) throw new Error("fetch failed");
    return [{ title: "協發行胡椒粉不合格下架 - A報", url: "https://a.example/n/1?utm_source=rss", date: "2026-12-01", source: "A報" }, { title: "某品牌果醬回收 - B報", url: "https://b.example/2", date: "2026-12-02", source: "B報" }];
  };
  const result = await updateNews(now, period.since, fetcher, async (item) => ({ ...item, parseStatus: "titleOnly", parseVersion: 5 }));
  assert.ok(calls >= 2);
  assert.equal(result.status, "部分內容取得失敗");
  assert.equal(result.items.length, 2);
  assert.deepEqual(result.items.find((item) => item.source === "A報").products, ["白胡椒粉"]);
});

test("食藥署新聞 API：辨識食品回收新聞並抽出業者、批號", () => {
  const row = { 標題: "食藥署接獲業者通報「大豆沙拉油」檢驗異常 啟動下架回收", 內容: "中聯油脂股份有限公司供應之大豆沙拉油，批號：315-1150404，檢出苯駢芘超標，已要求下架回收。", 附檔連結: "https://www.fda.gov.tw/TC/includes/GetFile.ashx?id=t408957,", 發布日期: "2026/07/01" };
  assert.equal(isFoodRiskNews(row.標題, row.內容), true);
  assert.equal(isFoodRiskNews("食藥署公告藥品回收", "某藥品批號異常回收"), false);
  const records = fdaNewsRecords(row);
  assert.ok(records.some((item) => item.company.includes("中聯油脂")));
  assert.ok(records[0].lots.includes("315-1150404"));
  assert.equal(records[0].date, "2026-07-01");
  assert.match(records[0].url, /DataAction\?keyword=/);
});

test("manifest 彙整來源狀態與筆數，供正式站驗證", async () => {
  await writeFile(join(dir, "local-official.json"), JSON.stringify({ records: [{ matchable: true }, { matchable: false, parseStatus: "failed" }], sources: [], cities: [] }));
  await writeFile(join(dir, "manual-news.json"), JSON.stringify({ items: [] }));
  const manifest = await buildManifest(now, period, ["local"]);
  assert.equal(manifest.counts.ads, 1);
  assert.equal(manifest.counts.localPending, 1);
  assert.equal(manifest.generatedAt, now.toISOString());
  assert.equal(manifest.allSourcesOk, false);
});
