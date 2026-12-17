// 維護用：列出 PDF 附件的文字座標與重建後的表格，協助調整名冊解析。
import { extractPdfItems, tableFromPdfItems } from "./update-local-announcements.mjs";

for (const url of process.argv.slice(2)) {
  const pages = await extractPdfItems(url);
  console.log(`=== ${url}（${pages.length} 頁）`);
  pages.slice(0, 2).forEach((items, index) => {
    console.log(`--- 第 ${index + 1} 頁，${items.length} 個文字塊`);
    for (const item of [...items].sort((a, b) => b.y - a.y || a.x - b.x).slice(0, 160)) console.log(`${item.y}\t${Math.round(item.x)}\t${Math.round(item.width)}\t${item.value}`);
  });
  console.log("--- 重建表格");
  console.log(JSON.stringify(tableFromPdfItems(pages).slice(0, 6), null, 1));
}
