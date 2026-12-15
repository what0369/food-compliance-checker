/**
 * Google Apps Script 網頁應用程式：匿名提交入口。
 * 指令碼屬性（專案設定 → 指令碼屬性）：
 *   GITHUB_TOKEN  細部權限 PAT，只授權 what0369/food-compliance-checker 的 Issues: Read and write（不要給 Contents、Actions 權限）
 *   GITHUB_REPO   what0369/food-compliance-checker
 *   SITE_URL      https://what0369.github.io/food-compliance-checker/
 * 本端點只能「建立待審 Issue」；沒有任何核准、發布、關閉或留言的程式碼。
 */
function doGet() {
  return jsonOut({ ok: true, service: "food-compliance-intake", version: INTAKE_VERSION });
}

function doPost(e) {
  var input;
  try { input = JSON.parse((e && e.postData && e.postData.contents) || "{}"); }
  catch (err) { return jsonOut({ ok: false, status: "invalid", message: "格式錯誤" }); }
  var checked = validateSubmission(input);
  if (!checked.ok) return jsonOut({ ok: false, status: checked.spam ? "rejected" : "invalid", message: checked.error });
  var data = checked.data;
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return jsonOut({ ok: false, status: "busy", message: "目前提交人數較多，請稍後再試。" });
  try {
    // 先檢查重複（已收錄／已有待審），讓同事看到明確提示；之後才計算頻率限制。
    var duplicate = findDuplicate(data, loadUrlIndex(), listOpenIssues());
    if (duplicate) return jsonOut({ ok: true, status: duplicate.status, message: duplicate.message, issueNumber: duplicate.issueNumber || null });
    var rate = checkRateLimit(CacheService.getScriptCache(), { clientId: data.clientId, target: submissionMarker(data) }, Date.now());
    if (!rate.ok) return jsonOut({ ok: false, status: "rate_limited", message: rate.rule === "target" ? "這筆內容剛剛已送出，請勿重複提交。" : "提交太頻繁，請 " + rate.retryAfter + " 秒後再試。" });
    var issue = buildIssue(data, new Date().toISOString());
    var created = createIssue(issue);
    return jsonOut({ ok: true, status: "created", message: "已送出，進入待審。管理者核准後才會納入資料庫。", issueNumber: created.number });
  } catch (err) {
    console.error(err);
    return jsonOut({ ok: false, status: "error", message: "暫時無法送出，請稍後再試。" });
  } finally { lock.releaseLock(); }
}

function jsonOut(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}

function props() { return PropertiesService.getScriptProperties(); }

function github(path, options) {
  var response = UrlFetchApp.fetch("https://api.github.com" + path, {
    method: (options && options.method) || "get",
    contentType: "application/json",
    payload: options && options.payload ? JSON.stringify(options.payload) : undefined,
    headers: { Authorization: "Bearer " + props().getProperty("GITHUB_TOKEN"), Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
    muteHttpExceptions: true,
  });
  return { status: response.getResponseCode(), body: JSON.parse(response.getContentText() || "null") };
}

function loadUrlIndex() {
  var base = props().getProperty("SITE_URL") || "https://what0369.github.io/food-compliance-checker/";
  try {
    var response = UrlFetchApp.fetch(base + "data/url-index.json?ts=" + Date.now(), { muteHttpExceptions: true });
    if (response.getResponseCode() === 200) return JSON.parse(response.getContentText()).urls || [];
  } catch (err) { console.warn("url-index 讀取失敗", err); }
  return [];
}

function listOpenIssues() {
  var repo = props().getProperty("GITHUB_REPO");
  var all = [];
  for (var page = 1; page <= 3; page += 1) {
    var result = github("/repos/" + repo + "/issues?state=open&per_page=100&page=" + page, {});
    if (result.status !== 200 || !result.body.length) break;
    all = all.concat(result.body.filter(function (issue) { return !issue.pull_request; }));
  }
  return all;
}

function createIssue(issue) {
  var repo = props().getProperty("GITHUB_REPO");
  var result = github("/repos/" + repo + "/issues", { method: "post", payload: issue });
  // 標籤不存在或權限不足時，改為不帶標籤建立（核准程式以標題前綴與內文 JSON 判斷，不依賴標籤）。
  if (result.status === 422 || result.status === 403) result = github("/repos/" + repo + "/issues", { method: "post", payload: { title: issue.title, body: issue.body } });
  if (result.status !== 201) throw new Error("GitHub 建立案件失敗 HTTP " + result.status);
  return result.body;
}
