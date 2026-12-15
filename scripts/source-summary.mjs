// 在 GitHub Actions 摘要列出各來源狀態（Markdown）。
import { readFile } from "node:fs/promises";
import { dataFile } from "./lib/paths.mjs";

const manifest = JSON.parse(await readFile(dataFile("manifest.json"), "utf8"));
const rows = manifest.sources.map((s) => `| ${s.ok ? "✅" : "⚠️"} ${s.name || s.id} | ${s.channel || ""} | ${s.status} | ${s.recordCount} | ${s.lastSuccessAt || "—"} | ${(s.coverage?.note || "").replace(/\|/g, "／")} | ${(s.message || "").replace(/\|/g, "／").slice(0, 160)} |`);
console.log([`## 資料更新 ${manifest.generatedAt}（查核期間 ${manifest.period.start} 至 ${manifest.period.end}）`, "", "| 來源 | 收錄方式 | 狀態 | 筆數 | 最後成功 | 涵蓋 | 說明 |", "|---|---|---|---|---|---|---|", ...rows, "", `筆數：${JSON.stringify(manifest.counts)}`].join("\n"));
