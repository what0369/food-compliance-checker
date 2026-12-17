// 維護用：列出 PDF 附件的文字座標與重建後的表格，協助調整名冊解析。
import { extractPdfItems, ocrPdfItems, tableFromPdfItems } from "./update-local-announcements.mjs";
import { readSource } from "./source-fetch.mjs";

for (const url of process.argv.slice(2)) {
  let pages;
  try { pages = await extractPdfItems(url); }
  catch (error) {
    console.log(`文字擷取失敗：${error.message}；直接測試文字辨識`);
    try { pages = await ocrPdfItems(await readSource(url, { binary: true, timeout: 30_000 })); pages.ocr = true; }
    catch (ocrError) { console.log(`文字辨識失敗：${ocrError.message}`); continue; }
  }
  console.log(`=== ${url}（${pages.length} 頁）`);
  pages.slice(0, 2).forEach((items, index) => {
    console.log(`--- 第 ${index + 1} 頁，${items.length} 個文字塊`);
    for (const item of [...items].sort((a, b) => b.y - a.y || a.x - b.x).slice(0, 160)) console.log(`${item.y}\t${Math.round(item.x)}\t${Math.round(item.width)}\t${item.value}`);
  });
  console.log("--- 重建表格");
  console.log(JSON.stringify(tableFromPdfItems(pages, { tolerance: pages.ocr ? 6 : 2 }).slice(0, 6), null, 1));
}
