import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { canonicalUrl } from "./lib/news-events.mjs";

// 以 Apps Script 相同的「全域腳本」方式載入（不是 ES module）。
const sandbox = { module: { exports: {} }, JSON, Date, Math, String, Object, Array, RegExp, decodeURIComponent };
vm.runInNewContext(readFileSync(new URL("../apps-script/IntakeCore.js", import.meta.url), "utf8"), sandbox);
const core = sandbox.module.exports;

test("匿名新聞提交：只有網址必填，說明選填", () => {
  const ok = core.validateSubmission({ type: "news", url: "https://news.example.com/a/1?utm_source=line&id=3" });
  assert.equal(ok.ok, true);
  assert.equal(ok.data.url, "https://news.example.com/a/1?id=3");
  assert.equal(ok.data.url, canonicalUrl("https://news.example.com/a/1?utm_source=line&id=3"), "Apps Script 與更新程式的網址標準化一致");
  assert.equal(core.validateSubmission({ type: "news", url: "javascript:alert(1)" }).ok, false);
  assert.equal(core.validateSubmission({ type: "news", url: "https://a.example/x", website: "spam" }).spam, true);
  assert.equal(core.validateSubmission({ type: "approve", url: "https://a.example/x" }).ok, false, "公開端點不接受核准類操作");
});

test("新聞重複提交：已收錄提示已有紀錄，待審中提示已有待審案件", () => {
  const data = core.validateSubmission({ type: "news", url: "https://news.example.com/a/1?fbclid=zz" }).data;
  assert.equal(core.findDuplicate(data, ["https://news.example.com/a/1"], []).status, "existing");
  const issue = core.buildIssue(data, "2026-12-15T00:00:00Z");
  const pending = core.findDuplicate(data, [], [{ number: 12, title: issue.title, body: issue.body }]);
  assert.equal(pending.status, "pending");
  assert.equal(pending.issueNumber, 12);
  const other = core.validateSubmission({ type: "news", url: "https://news.example.com/a/2" }).data;
  assert.equal(core.findDuplicate(other, ["https://news.example.com/a/1"], [{ number: 12, title: issue.title, body: issue.body }]), null);
});

test("頻率限制：同一內容 10 分鐘內只能送一次、同一使用者 10 分鐘 5 次", () => {
  const memory = new Map();
  const store = { get: (key) => memory.get(key) || null, put: (key, value) => memory.set(key, value) };
  const now = Date.now();
  assert.equal(core.checkRateLimit(store, { clientId: "c1", target: "t1" }, now).ok, true);
  assert.equal(core.checkRateLimit(store, { clientId: "c1", target: "t1" }, now + 1000).rule, "target");
  for (let i = 2; i <= 5; i += 1) assert.equal(core.checkRateLimit(store, { clientId: "c1", target: `t${i}` }, now).ok, true);
  assert.equal(core.checkRateLimit(store, { clientId: "c1", target: "t9" }, now).rule, "client");
  assert.equal(core.checkRateLimit(store, { clientId: "c1", target: "t9" }, now + 601_000).ok, true);
});

test("修正提交產生的內文可被既有核准解析器讀取", async () => {
  const { parseCorrectionIssue } = await import("./approve-local-correction.mjs");
  const { parseNewsCorrectionIssue } = await import("./approve-news-correction.mjs");
  const local = core.validateSubmission({ type: "localCorrection", target: { url: "https://www.fda.gov.tw/tc/csmnewsContent.aspx?mid=267&id=t1", date: "2026-08-19", product: "舊商品", company: "舊業者" }, fields: { company: "信義鄉農會" }, note: "第二段" });
  const parsedLocal = parseCorrectionIssue(core.buildIssue(local.data, "x").body);
  assert.deepEqual(parsedLocal.set, { company: "信義鄉農會" });
  assert.equal(parsedLocal.match.product, "舊商品");
  const news = core.validateSubmission({ type: "newsCorrection", target: { url: "https://a.example/1", title: "標題", date: "2026-08-01" }, fields: { brands: "協億\n協億", evidence: "原文句子" } });
  const parsedNews = parseNewsCorrectionIssue(core.buildIssue(news.data, "x").body.replace("（未填寫）", "見原文"));
  assert.deepEqual(parsedNews.set, { brands: ["協億"], evidence: ["原文句子"] });
});

test("Apps Script 程式碼不含核准、發布或關閉案件的操作", async () => {
  const { readFile } = await import("node:fs/promises");
  const code = await readFile(new URL("../apps-script/Code.js", import.meta.url), "utf8") + await readFile(new URL("../apps-script/IntakeCore.js", import.meta.url), "utf8");
  assert.doesNotMatch(code, /\/dispatches|\/comments|state["']?\s*:\s*["']closed|\/merges|\/contents\//);
  assert.doesNotMatch(code, /method:\s*["'](patch|put|delete)["']/i);
});
