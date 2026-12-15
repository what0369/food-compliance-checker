export const GITHUB_OWNER = "what0369";
export const GITHUB_REPO = "food-compliance-checker";
export const ISSUES_URL = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/issues`;
export const ACTIONS_URL = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/actions`;
export const GITHUB_TOKEN_URL = "https://github.com/settings/personal-access-tokens/new";
/** 匿名提交端點（Google Apps Script 網頁應用程式）。更新 Apps Script 時請「管理部署作業 → 編輯 → 新版本」，網址不變。 */
export const INTAKE_URL = "https://script.google.com/macros/s/AKfycbz1VZ1mwm4Q-6r6DdXcaR0kp51iGLmg-0PjmXv98Ok02uDaz_uxhy5B-ND66l0w5XM/exec";
export const REVIEW_WORKFLOW = "review-approve.yml";
export const LAW_URL = "https://www.fda.gov.tw/TC/newsContent.aspx?cid=3&id=30551";
export const ARTICLE_28_URL = "https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=L0040001&flno=28";
export const VERSION_LABEL = `v${__APP_VERSION__}`;
export const BUILD_LABEL = __BUILD_ID__ === "local" ? "本機預覽" : __BUILD_ID__;
