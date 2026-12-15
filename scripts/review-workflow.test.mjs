import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";

const dir = await mkdtemp(join(tmpdir(), "fcc-review-"));
process.env.DATA_DIR = dir;
const { runApproval, checkIssue, newsSubmission } = await import("./review/approve-issues.mjs");

const workflows = Object.fromEntries(await Promise.all((await readdir(new URL("../.github/workflows/", import.meta.url))).map(async (name) => [name, parse(await readFile(new URL(`../.github/workflows/${name}`, import.meta.url), "utf8"))])));
const triggers = (wf) => Object.keys(wf.on || wf[true] || {});

test("拒絕案件不寫入、不重新發布：沒有任何流程由 Issue 開關或留言觸發", () => {
  for (const [name, wf] of Object.entries(workflows)) {
    assert.ok(!triggers(wf).includes("issues"), `${name} 不應由 issues 事件觸發`);
    assert.ok(!triggers(wf).includes("issue_comment"), `${name} 不應由留言觸發`);
    assert.ok(!triggers(wf).includes("workflow_run"), `${name} 不應依其他流程結果觸發`);
  }
});

test("核准只能由管理者手動觸發，並獨立驗證觸發者", () => {
  const wf = workflows["review-approve.yml"];
  assert.deepEqual(triggers(wf), ["workflow_dispatch"]);
  assert.match(wf.jobs.approve.if, /triggering_actor/);
  assert.match(wf.jobs.approve.if, /ADMIN_LOGINS/);
  assert.equal(wf.jobs.deploy.uses, "./.github/workflows/deploy-pages.yml");
  assert.equal(wf.jobs.deploy.needs, "approve");
});

test("每日更新保存後直接呼叫發布，部署剛提交的版本並驗證正式站", () => {
  const update = workflows["update-data.yml"];
  assert.equal(update.jobs.deploy.uses, "./.github/workflows/deploy-pages.yml");
  assert.match(update.jobs.deploy.with.ref, /needs\.update\.outputs\.sha/);
  const deploy = workflows["deploy-pages.yml"];
  assert.ok(triggers(deploy).includes("workflow_call"));
  const steps = deploy.jobs.deploy.steps;
  assert.match(steps[0].with.ref, /inputs\.ref/);
  assert.ok(steps.some((step) => /verify-live/.test(step.run || "")), "部署後必須讀取正式站資料");
});

const issue = (patch) => ({ number: 1, state: "open", labels: [], html_url: "https://github.com/x/y/issues/1", title: "新聞線索：news.example.com", body: "## 新聞網址\nhttps://news.example.com/a\n\n<!-- fcc-submission {\"v\":2,\"type\":\"news\",\"url\":\"https://news.example.com/a\",\"note\":\"\"} -->", ...patch });

test("已關閉或標記拒絕的案件不會被核准，也不寫入任何資料", async () => {
  assert.match(checkIssue(issue({ state: "closed" })), /已關閉/);
  assert.match(checkIssue(issue({ labels: [{ name: "已拒絕" }] })), /拒絕/);
  const results = await runApproval({ numbers: [1, 2], approvedBy: "what0369", getIssue: async (n) => n === 1 ? issue({ state: "closed" }) : issue({ number: 2, labels: ["已拒絕"] }) });
  assert.equal(results.filter((r) => r.ok).length, 0);
  await assert.rejects(readFile(join(dir, "manual-news.json")), "未寫入人工新聞");
  await assert.rejects(readFile(join(dir, "review-log.json")), "未寫入審核紀錄");
});

test("核准新聞：只有網址也能收錄；同網址再次核准不重複新增，並保留審核紀錄", async () => {
  assert.equal(newsSubmission(issue({})).url, "https://news.example.com/a");
  const enrich = async (item) => ({ ...item, title: "某品牌果醬回收", date: "2026-12-01", parseStatus: "parsed" });
  const approveNews = async (target, by) => (await import("./review/approve-issues.mjs")).approveNews(target, by, enrich);
  const first = await runApproval({ numbers: [1], approvedBy: "what0369", getIssue: async () => issue({}), deps: { approveNews } });
  assert.equal(first[0].ok, true);
  const second = await runApproval({ numbers: [3], approvedBy: "what0369", getIssue: async () => issue({ number: 3, html_url: "https://github.com/x/y/issues/3", body: issue({}).body.replace("https://news.example.com/a\n", "https://news.example.com/a?utm_source=line\n") }), deps: { approveNews } });
  assert.match(second[0].message, /未重複新增/);
  const manual = JSON.parse(await readFile(join(dir, "manual-news.json"), "utf8"));
  assert.equal(manual.items.length, 1);
  assert.equal(manual.items[0].approvedBy, "what0369");
  const log = JSON.parse(await readFile(join(dir, "review-log.json"), "utf8"));
  assert.equal(log.items.length, 2);
});
