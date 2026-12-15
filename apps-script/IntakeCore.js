/**
 * 匿名提交（免登入）核心邏輯：只負責驗證輸入、檢查重複、組成「待審」Issue。
 * 本檔不含任何核准、發布、關閉案件的程式；Apps Script 的 GitHub 憑證也只需要 Issues 權限。
 * 純函式設計，可在 Node 測試（scripts/apps-script-intake.test.mjs）。
 */
var INTAKE_VERSION = "2.0.0";
var TITLE_PREFIX = { news: "新聞線索：", localCorrection: "資料欄位修正：", newsCorrection: "新聞解析修正：" };
var KIND_LABEL = { news: "新聞線索", localCorrection: "地方資料修正", newsCorrection: "新聞解析修正" };
var LIMITS = { urlLength: 2000, note: 1500, field: 300, list: 20 };
var TRACKING = /^(utm_[a-z]+|fbclid|gclid|dclid|msclkid|yclid|igshid|mc_cid|mc_eid|ocid|cmpid|ref|ref_src|ref_url|from|feature|share|shared|spm|_ga|outputType|amp|output|s_cid|cid|srcid|track|tracking|campaign)$/i;

function intakeText(value, max) {
  return String(value == null ? "" : value).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").replace(/\r\n?/g, "\n").trim().slice(0, max);
}

/** 與 scripts/lib/news-events.mjs canonicalUrl 相同規則（Apps Script 無 URL 類別，故自行解析）。 */
function intakeCanonicalUrl(input) {
  var raw = intakeText(input, LIMITS.urlLength);
  var match = raw.match(/^(https?):\/\/([^\/?#\s]+)([^?#\s]*)(\?[^#\s]*)?(#\S*)?$/i);
  if (!match) return null;
  var host = match[2].toLowerCase().replace(/^(m\.|amp\.)/, "");
  if (!/^[a-z0-9.\-]+(:\d+)?$/.test(host) || host.indexOf(".") < 0) return null;
  var path = (match[3] || "/").replace(/\/amp\/?$/i, "/").replace(/\/+$/, "") || "/";
  if (/news\.google\.com$/.test(host)) return "https://" + host + path;
  var params = (match[4] || "").replace(/^\?/, "").split("&").filter(function (pair) {
    if (!pair) return false;
    var key = decodeURIComponentSafe(pair.split("=")[0]);
    return !TRACKING.test(key);
  }).sort(function (a, b) { return a.split("=")[0] < b.split("=")[0] ? -1 : a.split("=")[0] > b.split("=")[0] ? 1 : 0; });
  return "https://" + host + path + (params.length ? "?" + params.join("&") : "");
}

function decodeURIComponentSafe(value) { try { return decodeURIComponent(value); } catch (e) { return value; } }

function intakeList(value) {
  var items = Array.isArray(value) ? value : String(value == null ? "" : value).split(/\n|｜/);
  var seen = {}; var out = [];
  for (var i = 0; i < items.length && out.length < LIMITS.list; i += 1) {
    var item = intakeText(items[i], LIMITS.field);
    if (item && !seen[item]) { seen[item] = true; out.push(item); }
  }
  return out;
}

/** 驗證匿名提交。回傳 { ok, error, data }。 */
function validateSubmission(input) {
  if (!input || typeof input !== "object") return { ok: false, error: "格式錯誤" };
  if (intakeText(input.website, 200)) return { ok: false, error: "提交未通過檢查", spam: true }; // 隱藏欄位（防機器人）
  var type = String(input.type || "news");
  if (!TITLE_PREFIX[type]) return { ok: false, error: "不支援的提交類型" };
  var note = intakeText(input.note, LIMITS.note);
  var clientId = intakeText(input.clientId, 64).replace(/[^a-zA-Z0-9\-]/g, "");
  if (type === "news") {
    var url = intakeCanonicalUrl(input.url);
    if (!url) return { ok: false, error: "請輸入完整的 http 或 https 新聞網址" };
    return { ok: true, data: { type: type, url: url, originalUrl: intakeText(input.url, LIMITS.urlLength), note: note, clientId: clientId } };
  }
  var target = input.target || {};
  if (type === "localCorrection") {
    var sourceUrl = intakeCanonicalUrl(target.url);
    if (!sourceUrl) return { ok: false, error: "找不到要修正紀錄的官方來源網址" };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(intakeText(target.date, 10))) return { ok: false, error: "要修正的紀錄缺少日期" };
    var set = {};
    ["product", "company", "manufacturer"].forEach(function (key) { var v = intakeText((input.fields || {})[key], LIMITS.field); if (v) set[key] = v; });
    if (!Object.keys(set).length) return { ok: false, error: "請至少填寫一個要修正的欄位" };
    return { ok: true, data: { type: type, url: intakeText(target.url, LIMITS.urlLength), canonical: sourceUrl, target: { url: intakeText(target.url, LIMITS.urlLength), date: intakeText(target.date, 10), product: intakeText(target.product, LIMITS.field), company: intakeText(target.company, LIMITS.field), manufacturer: intakeText(target.manufacturer, LIMITS.field), authority: intakeText(target.authority, LIMITS.field) }, set: set, note: note, clientId: clientId } };
  }
  var newsUrl = intakeCanonicalUrl(target.url);
  if (!newsUrl) return { ok: false, error: "找不到要修正的新聞網址" };
  if (!intakeText(target.title, 300) || !/^\d{4}-\d{2}-\d{2}$/.test(intakeText(target.date, 10))) return { ok: false, error: "要修正的新聞缺少標題或日期" };
  var fields = {}; var source = input.fields || {};
  ["products", "brands", "manufacturers", "importers", "suppliers", "retailers", "otherCompanies", "evidence"].forEach(function (key) {
    if (source[key] === undefined || source[key] === "") return;
    fields[key] = intakeList(source[key]);
  });
  if (!Object.keys(fields).length) return { ok: false, error: "請至少填寫一項要修正的內容" };
  return { ok: true, data: { type: type, url: intakeText(target.url, LIMITS.urlLength), canonical: newsUrl, target: { url: intakeText(target.url, LIMITS.urlLength), title: intakeText(target.title, 300), date: intakeText(target.date, 10), articleUrl: intakeText(target.articleUrl, LIMITS.urlLength) }, set: fields, note: note, clientId: clientId } };
}

/**
 * 重複檢查：新聞網址已收錄 → existing；有相同網址的待審案件 → pending。
 * urlIndex：正式站 data/url-index.json 的 urls；openIssues：目前開啟中的 Issue（title, body, number, html_url）。
 */
function findDuplicate(data, urlIndex, openIssues) {
  var key = data.type === "news" ? data.url : data.canonical;
  if (data.type === "news" && (urlIndex || []).indexOf(key) >= 0) return { status: "existing", message: "這則新聞已收錄在資料庫中，不需要再提交。" };
  var marker = submissionMarker(data);
  for (var i = 0; i < (openIssues || []).length; i += 1) {
    var issue = openIssues[i];
    if (String(issue.title || "").indexOf(TITLE_PREFIX[data.type]) !== 0) continue;
    var body = String(issue.body || "");
    if (body.indexOf(marker) >= 0 || (data.type === "news" && body.indexOf(key) >= 0)) return { status: "pending", message: "已有相同內容的待審案件（#" + issue.number + "），管理者審核後會更新。", issueNumber: issue.number };
  }
  return null;
}

/** 同一內容的穩定標記（不含提交時間），用於比對待審案件是否重複。 */
function submissionMarker(data) {
  var basis = data.type === "news" ? data.url : data.type + "|" + data.canonical + "|" + (data.target.date || "") + "|" + (data.target.title || data.target.product || "") + "|" + JSON.stringify(data.set);
  var hash = 0;
  for (var i = 0; i < basis.length; i += 1) hash = ((hash << 5) - hash + basis.charCodeAt(i)) | 0;
  return "fcc-key:" + data.type + ":" + (hash >>> 0).toString(16);
}

function bulletList(values) { return values && values.length ? values.join("｜") : "清除"; }

/** 組成待審 Issue。內文同時保留人可讀段落與機器可讀 JSON（核准程式只讀 JSON）。 */
function buildIssue(data, submittedAt) {
  var title; var lines;
  var shown = function (v) { return v || "未提供"; };
  if (data.type === "news") {
    var host = (data.url.match(/^https:\/\/([^\/]+)/) || [])[1] || "新聞";
    title = TITLE_PREFIX.news + host + (data.note ? "｜" + data.note.replace(/\s+/g, " ").slice(0, 40) : "");
    lines = ["## 新聞網址", data.url, "", "## 補充說明", data.note || "（未填寫）"];
  } else if (data.type === "localCorrection") {
    title = TITLE_PREFIX.localCorrection + (data.target.product || data.target.company || "地方衛生局紀錄").slice(0, 45);
    lines = ["## 官方來源", data.target.url, "", "## 目前網站資料", "- 日期：" + data.target.date, "- 商品：" + shown(data.target.product), "- 業者：" + shown(data.target.company), "- 製造商：" + shown(data.target.manufacturer), "- 主管機關：" + shown(data.target.authority),
      "", "## 請填寫正確內容", "- 商品：" + (data.set.product || ""), "- 業者：" + (data.set.company || ""), "- 製造商：" + (data.set.manufacturer || ""), "", "## 修正理由或原文位置", data.note || "（未填寫）"];
  } else {
    title = TITLE_PREFIX.newsCorrection + data.target.title.replace(/\s+-\s+[^-]+$/, "").slice(0, 55);
    var labels = [["products", "商品／產品"], ["brands", "品牌"], ["manufacturers", "製造商"], ["importers", "進口商"], ["suppliers", "供應商／來源業者"], ["retailers", "販售商／通路"], ["otherCompanies", "其他相關業者"], ["evidence", "證據句"]];
    lines = ["## 新聞來源資料", "- 日期：" + data.target.date, "- 標題：" + data.target.title, "- 新聞網址：" + data.target.url, "- 原文網址：" + (data.target.articleUrl || data.target.url), "", "## 請填寫正確內容"];
    labels.forEach(function (pair) { if (data.set[pair[0]] !== undefined) lines.push("- " + pair[1] + "：" + bulletList(data.set[pair[0]])); });
    lines.push("", "## 修正理由或原文位置", data.note || "（未填寫）");
  }
  var payload = { v: 2, type: data.type, url: data.url, target: data.target || null, set: data.set || null, note: data.note, submittedAt: submittedAt };
  lines.push("", "---", "此案件由網站匿名表單建立，狀態為「待審」。只有管理者在管理審核頁核准後才會寫入資料並發布；建立者帳號不代表已核准。",
    "<!-- " + submissionMarker(data) + " -->",
    "<!-- fcc-submission " + JSON.stringify(payload).replace(/--/g, "\\u002d\\u002d") + " -->");
  return { title: title.slice(0, 120), body: lines.join("\n"), labels: ["待審", KIND_LABEL[data.type]] };
}

/** 頻率限制：store 為 { get(key), put(key, value, seconds) }。 */
function checkRateLimit(store, keys, now) {
  var rules = [{ key: "global", limit: 30, seconds: 600 }, { key: "client:" + (keys.clientId || "anon"), limit: 5, seconds: 600 }, { key: "target:" + keys.target, limit: 1, seconds: 600 }];
  for (var i = 0; i < rules.length; i += 1) {
    var rule = rules[i];
    var record = JSON.parse(store.get("rate:" + rule.key) || "null");
    if (!record || now - record.start > rule.seconds * 1000) record = { start: now, count: 0 };
    if (record.count >= rule.limit) return { ok: false, retryAfter: Math.ceil((record.start + rule.seconds * 1000 - now) / 1000), rule: rule.key.split(":")[0] };
    rules[i].record = record;
  }
  rules.forEach(function (rule) { rule.record.count += 1; store.put("rate:" + rule.key, JSON.stringify(rule.record), rule.seconds); });
  return { ok: true };
}

if (typeof module !== "undefined") module.exports = { validateSubmission: validateSubmission, findDuplicate: findDuplicate, buildIssue: buildIssue, checkRateLimit: checkRateLimit, intakeCanonicalUrl: intakeCanonicalUrl, submissionMarker: submissionMarker, TITLE_PREFIX: TITLE_PREFIX, INTAKE_VERSION: INTAKE_VERSION };
