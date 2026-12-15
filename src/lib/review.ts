import { GITHUB_OWNER, GITHUB_REPO, REVIEW_WORKFLOW } from "../config";

export type ReviewKind = "news" | "localCorrection" | "newsCorrection";
export type ReviewIssue = { number: number; title: string; body: string | null; html_url: string; created_at: string; state: string; user?: { login?: string }; labels?: ({ name?: string } | string)[]; pull_request?: unknown };
type Fetcher = typeof fetch;

export const KIND_PREFIX: Record<ReviewKind, string> = { news: "新聞線索：", localCorrection: "資料欄位修正：", newsCorrection: "新聞解析修正：" };
export const KIND_LABEL: Record<ReviewKind, string> = { news: "新聞線索", localCorrection: "地方資料欄位修正", newsCorrection: "新聞解析修正" };

export function reviewKind(issue: Pick<ReviewIssue, "title">): ReviewKind | null {
  return (Object.entries(KIND_PREFIX) as [ReviewKind, string][]).find(([, prefix]) => issue.title.startsWith(prefix))?.[0] || null;
}

export function submissionPayload(body: string | null) {
  const match = String(body || "").match(/<!-- fcc-submission (\{[\s\S]*?\}) -->/);
  if (!match) return null;
  try { return JSON.parse(match[1].replace(/\\u002d/g, "-")) as { type: ReviewKind; url?: string; note?: string; target?: Record<string, string>; set?: Record<string, string | string[]>; submittedAt?: string }; } catch { return null; }
}

/** 給管理頁顯示的人可讀內文（去掉機器標記）。 */
export function readableBody(body: string | null) {
  return String(body || "").replace(/<!--[\s\S]*?-->/g, "").replace(/\n---\n[\s\S]*$/, "").trim();
}

export function createReviewClient(token: string, fetcher: Fetcher = (...args) => fetch(...args)) {
  const api = (path: string, init: RequestInit = {}) => fetcher(`https://api.github.com${path}`, {
    ...init,
    headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}`, "X-GitHub-Api-Version": "2022-11-28", ...(init.body ? { "Content-Type": "application/json" } : {}), ...(init.headers || {}) },
  });
  const repo = `/repos/${GITHUB_OWNER}/${GITHUB_REPO}`;
  return {
    async whoami() {
      const response = await api("/user");
      if (!response.ok) throw new Error("GitHub 憑證無效或已過期。");
      return (await response.json() as { login: string }).login;
    },
    async listPending() {
      const items: ReviewIssue[] = [];
      for (let page = 1; page <= 3; page += 1) {
        const response = await api(`${repo}/issues?state=open&per_page=100&page=${page}&sort=created&direction=desc`);
        if (!response.ok) throw new Error(response.status === 401 ? "GitHub 憑證無效或已過期。" : "目前無法讀取待審清單。");
        const batch = await response.json() as ReviewIssue[];
        items.push(...batch);
        if (batch.length < 100) break;
      }
      return items.filter((issue) => !issue.pull_request && reviewKind(issue));
    },
    /** 核准：觸發 review-approve 流程（需 Actions 寫入權限；流程內再次驗證管理者身分）。 */
    async approve(numbers: number[]) {
      const startedAt = new Date(Date.now() - 5_000).toISOString();
      const response = await api(`${repo}/actions/workflows/${REVIEW_WORKFLOW}/dispatches`, { method: "POST", body: JSON.stringify({ ref: "main", inputs: { issues: numbers.join(",") } }) });
      if (response.status === 403 || response.status === 404) throw new Error("這個憑證沒有 Actions 寫入權限，無法啟動核准流程。");
      if (!response.ok) throw new Error(`啟動核准流程失敗（HTTP ${response.status}）。`);
      return startedAt;
    },
    async findRun(startedAt: string) {
      const response = await api(`${repo}/actions/workflows/${REVIEW_WORKFLOW}/runs?event=workflow_dispatch&per_page=10`);
      if (!response.ok) return null;
      const { workflow_runs: runs } = await response.json() as { workflow_runs: { id: number; status: string; conclusion: string | null; created_at: string; html_url: string }[] };
      return runs.filter((run) => run.created_at >= startedAt).sort((a, b) => a.created_at.localeCompare(b.created_at))[0] || null;
    },
    /** 拒絕：只留言、加標籤、關閉；不寫入資料、不觸發任何發布流程。 */
    async reject(number: number, reason: string) {
      const body = reason.trim() ? `管理者審核結果：拒絕\n\n原因：${reason.trim()}\n\n此案件未寫入資料庫，亦未觸發網站重新發布。` : "管理者審核結果：拒絕。此案件未寫入資料庫，亦未觸發網站重新發布。";
      const comment = await api(`${repo}/issues/${number}/comments`, { method: "POST", body: JSON.stringify({ body }) });
      if (!comment.ok) throw new Error(comment.status === 403 ? "這個憑證沒有 Issues 寫入權限。" : `留言失敗（HTTP ${comment.status}）`);
      await api(`${repo}/issues/${number}/labels`, { method: "POST", body: JSON.stringify({ labels: ["已拒絕"] }) }).catch(() => null);
      const close = await api(`${repo}/issues/${number}`, { method: "PATCH", body: JSON.stringify({ state: "closed", state_reason: "not_planned" }) });
      if (!close.ok) throw new Error(`關閉案件失敗（HTTP ${close.status}）`);
    },
  };
}
