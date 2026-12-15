/**
 * 批次核准待審案件（由 .github/workflows/review-approve.yml 執行）。
 *
 * 安全原則：
 * - 只會由 workflow_dispatch 觸發，且 workflow 先驗證 triggering_actor 是管理者；
 *   匿名提交端點（Apps Script）的憑證只有 Issues 權限，無法觸發這個流程。
 * - 不以 Issue 作者帳號判斷是否核准（匿名提交可能用管理者憑證建立 Issue）。
 * - 只處理「開啟中」、未被標記拒絕、且標題前綴屬於三種審核類型的案件。
 */
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { dataFile } from "../lib/paths.mjs";
import { canonicalUrl } from "../lib/news-events.mjs";
import { enrichNewsItem } from "../update-data.mjs";
import { parseCorrectionIssue, approveLocalCorrection } from "../approve-local-correction.mjs";
import { parseNewsCorrectionIssue, approveNewsCorrection } from "../approve-news-correction.mjs";
import { taipeiToday } from "../lib/period.mjs";

export const PREFIX = { news: "新聞線索：", localCorrection: "資料欄位修正：", newsCorrection: "新聞解析修正：" };
const REJECTED_LABELS = new Set(["已拒絕", "rejected"]);

export function issueKind(issue) {
  const title = String(issue.title || "");
  return Object.entries(PREFIX).find(([, prefix]) => title.startsWith(prefix))?.[0] || null;
}

export function submissionPayload(body) {
  const match = String(body || "").match(/<!-- fcc-submission (\{[\s\S]*?\}) -->/);
  if (!match) return null;
  try { return JSON.parse(match[1].replace(/\\u002d/g, "-")); } catch { return null; }
}

function section(body, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return String(body || "").match(new RegExp(`## ${escaped}\\s*\\n([\\s\\S]*?)(?=\\n## |\\n---|$)`, "i"))?.[1]?.trim() || "";
}

/** 新格式讀 JSON；舊格式（v1 Issue 範本）讀段落。 */
export function newsSubmission(issue) {
  const payload = submissionPayload(issue.body);
  if (payload?.type === "news") return { url: payload.url, note: payload.note || "", title: "", date: "", region: "", source: "" };
  const url = section(issue.body, "新聞網址").split(/\s+/)[0];
  return { url, note: section(issue.body, "補充說明"), title: section(issue.body, "新聞標題"), date: section(issue.body, "發布日期"), region: section(issue.body, "地區／主管機關"), source: section(issue.body, "新聞來源") };
}

export function checkIssue(issue) {
  if (!issue || issue.pull_request) return "不是可審核的案件";
  if (issue.state !== "open") return "案件已關閉，不能核准";
  if ((issue.labels || []).some((label) => REJECTED_LABELS.has(typeof label === "string" ? label : label.name))) return "案件已標記拒絕";
  if (!issueKind(issue)) return "標題不是三種審核類型之一";
  return "";
}

export async function approveNews(issue, approvedBy, enrich = enrichNewsItem) {
  const submission = newsSubmission(issue);
  const url = canonicalUrl(submission.url);
  if (!/^https:\/\//.test(url)) throw new Error("新聞網址無效");
  const file = dataFile("manual-news.json");
  const current = JSON.parse(await readFile(file, "utf8").catch(() => '{"items":[]}'));
  const items = Array.isArray(current.items) ? current.items : [];
  const existing = items.findIndex((item) => [item.url, item.articleUrl, item.canonicalUrl].filter(Boolean).map(canonicalUrl).includes(url));
  const base = { title: submission.title, url, date: /^\d{4}-\d{2}-\d{2}$/.test(submission.date) ? submission.date : "", region: submission.region, source: submission.source || new URL(url).hostname, note: submission.note, manual: true, approvedAt: new Date().toISOString(), approvedBy, issueUrl: issue.html_url };
  const enriched = await enrich(base);
  const item = { ...enriched, canonicalUrl: url, title: enriched.title || `（未取得標題）${new URL(url).hostname}`, date: enriched.date || taipeiToday().iso, ...(enriched.date ? {} : { dateUnknown: true }) };
  if (existing >= 0) {
    // 同網址已收錄：保留原核准紀錄，只補上本次案件連結，不重複新增。
    items[existing] = { ...items[existing], relatedIssues: [...new Set([...(items[existing].relatedIssues || []), issue.html_url])] };
  } else items.unshift(item);
  const parsedCount = items.filter((entry) => entry.parseStatus === "parsed").length;
  await writeFile(file, JSON.stringify({ updatedAt: new Date().toISOString(), parsedCount, titleOnlyCount: items.length - parsedCount, items }, null, 2) + "\n");
  return existing >= 0 ? `網址已收錄，未重複新增（${item.title}）` : `已收錄：${item.title}（${item.parseStatus === "parsed" ? "內文解析成功" : "僅取得標題，每日更新會重試"}）`;
}

export async function approveIssue(issue, approvedBy, deps = {}) {
  const kind = issueKind(issue);
  if (kind === "news") return (deps.approveNews || approveNews)(issue, approvedBy);
  if (kind === "localCorrection") { parseCorrectionIssue(issue.body); const correction = await approveLocalCorrection(issue.body, issue.html_url); return `已套用地方資料修正（${Object.keys(correction.set).join("、")}）`; }
  if (kind === "newsCorrection") { parseNewsCorrectionIssue(issue.body); const correction = await approveNewsCorrection(issue.body, issue.html_url); return `已套用新聞解析修正（${Object.keys(correction.set).join("、")}）`; }
  throw new Error("未知的案件類型");
}

async function appendReviewLog(entries) {
  const file = dataFile("review-log.json");
  const current = JSON.parse(await readFile(file, "utf8").catch(() => '{"items":[]}'));
  const items = [...entries, ...(current.items || [])].slice(0, 2000);
  await writeFile(file, JSON.stringify({ updatedAt: new Date().toISOString(), items }, null, 2) + "\n");
}

async function github(path, init = {}) {
  const response = await fetch(`https://api.github.com${path}`, { ...init, headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, "X-GitHub-Api-Version": "2022-11-28", ...(init.headers || {}) } });
  if (!response.ok) throw new Error(`GitHub API ${path} HTTP ${response.status}`);
  return response.json();
}

export async function runApproval({ numbers, approvedBy, getIssue, deps = {} }) {
  const results = [];
  const log = [];
  for (const number of numbers) {
    try {
      const issue = await getIssue(number);
      const problem = checkIssue(issue);
      if (problem) { results.push({ number, ok: false, message: problem }); continue; }
      const message = await approveIssue(issue, approvedBy, deps);
      results.push({ number, ok: true, kind: issueKind(issue), message, url: issue.html_url });
      log.push({ issue: number, kind: issueKind(issue), title: issue.title, decision: "approved", by: approvedBy, at: new Date().toISOString(), message, url: issue.html_url });
    } catch (error) {
      results.push({ number, ok: false, message: error instanceof Error ? error.message.slice(0, 300) : String(error) });
    }
  }
  if (log.length) await appendReviewLog(log);
  return results;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const repo = process.env.GITHUB_REPOSITORY;
  const numbers = [...new Set(String(process.env.ISSUE_NUMBERS || "").split(/[\s,，]+/).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 50);
  if (!numbers.length) throw new Error("請提供要核准的案件編號");
  const results = await runApproval({ numbers, approvedBy: process.env.APPROVED_BY || "", getIssue: (number) => github(`/repos/${repo}/issues/${number}`) });
  await writeFile(process.env.RESULTS_FILE || "review-results.json", JSON.stringify(results, null, 2));
  for (const result of results) console.log(`#${result.number} ${result.ok ? "✓" : "✗"} ${result.message}`);
  if (!results.some((result) => result.ok)) { console.error("沒有任何案件核准成功"); process.exitCode = 1; }
}
