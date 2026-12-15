import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

// 測試時可用 DATA_DIR 指向暫存資料夾，避免改動正式資料。
export function dataFile(name) {
  const dir = process.env.DATA_DIR ? pathToFileURL(resolve(process.env.DATA_DIR) + "/") : new URL("../../public/data/", import.meta.url);
  return new URL(name, dir);
}
