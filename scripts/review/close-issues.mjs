// 資料寫入並推送成功後，才在 Issue 留下核准結果並關閉（失敗的案件保持開啟）。
import { readFile } from "node:fs/promises";

const repo = process.env.GITHUB_REPOSITORY;
const sha = process.env.DATA_SHA || "";
const results = JSON.parse(await readFile(process.env.RESULTS_FILE || "review-results.json", "utf8"));

async function github(path, init = {}) {
  const response = await fetch(`https://api.github.com${path}`, { ...init, headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, "X-GitHub-Api-Version": "2022-11-28", "Content-Type": "application/json", ...(init.headers || {}) } });
  if (!response.ok) console.warn(`GitHub API ${path} HTTP ${response.status}`);
  return response;
}

for (const result of results) {
  if (result.ok) {
    await github(`/repos/${repo}/issues/${result.number}/comments`, { method: "POST", body: JSON.stringify({ body: `管理者審核結果：核准（${process.env.APPROVED_BY}）\n\n${result.message}\n\n資料提交：${sha}。網站會在同一個流程中重新發布並驗證正式站。` }) });
    await github(`/repos/${repo}/issues/${result.number}/labels`, { method: "POST", body: JSON.stringify({ labels: ["已核准"] }) });
    await github(`/repos/${repo}/issues/${result.number}`, { method: "PATCH", body: JSON.stringify({ state: "closed", state_reason: "completed" }) });
  } else {
    await github(`/repos/${repo}/issues/${result.number}/comments`, { method: "POST", body: JSON.stringify({ body: `核准未完成：${result.message}\n\n案件保持開啟，未寫入資料。` }) });
  }
}
