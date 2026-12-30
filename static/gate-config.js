// 公開設定（不是密碼）：安全性靠 Firebase 登入與資料庫規則。由 tools/build.py 從 config.json 產生，不要手改。
export const CFG = {
 "web": {
  "apiKey": "AIzaSyAjYSBp43_8dRpGrhuTscdvbEktzogqO9o",
  "authDomain": "gratitude-wall-ad184.firebaseapp.com",
  "projectId": "gratitude-wall-ad184",
  "databaseURL": "https://gratitude-wall-ad184-default-rtdb.asia-southeast1.firebasedatabase.app/",
  "appId": "1:790216418295:web:82ec771a3cb990ef39c4f2"
 },
 "instance": "empowerment-docs-ad184",
 "docsDb": "https://empowerment-docs-ad184.asia-southeast1.firebasedatabase.app",
 "login": {
  "allowed_domains": [
   "roche.com",
   "external.roche.com",
   "contractors.roche.com"
  ],
  "mail_from": "noreply@gratitude-wall-ad184.firebaseapp.com",
  "resend_cooldown_sec": 60
 },
 "emulator": null
};
