# AI Trading Dashboard — របៀបដំឡើង

## អ្វីដែលមានក្នុង Project
- `server.js` — Backend Server, Login, API, command queue
- `public/` — Responsive Web Dashboard សម្រាប់ iPhone, Android និងកុំព្យូទ័រ
- `mt5/TradingBridgeEA.mq5` — EA starter សម្រាប់ភ្ជាប់ MT5 ទៅ Server
- `.env.example` — ការកំណត់សម្ងាត់គំរូ

## 1) តម្រូវការ
ដំឡើង Node.js 18 ឬថ្មីជាងនេះ និង MetaTrader 5 លើ Windows PC/VPS។
បើក Terminal/Command Prompt នៅក្នុង folder project។

## 2) ដំឡើង Server
1. ចម្លង `.env.example` ទៅជា `.env`
2. កែ `LOGIN_USERNAME`, `ACCESS_CODE` និង `BRIDGE_TOKEN`។ `LOGIN_USERNAME` ជា username Login; `ACCESS_CODE` ជា password Login។ កុំផ្ញើ token/password ទៅអ្នកដទៃ។
3. ទុក `ALLOW_LIVE_TRADING=false` ជាមុន។
4. រត់៖
   ```bash
   npm install
   npm start
   ```
5. បើក `http://localhost:3000` នៅលើកុំព្យូទ័រ។

## 3) ប្រើលើទូរស័ព្ទ
- ទូរស័ព្ទ និងកុំព្យូទ័រត្រូវភ្ជាប់ Wi-Fi ដូចគ្នា។
- រក IP address របស់កុំព្យូទ័រ (ឧ. `192.168.1.20`)។
- បើក `http://192.168.1.20:3000` លើ Browser ទូរស័ព្ទ។
- អនុញ្ញាត Port 3000 ក្នុង Firewall សម្រាប់បណ្ដាញក្នុងផ្ទះតែប៉ុណ្ណោះ។
- កុំបើក Port ឬ expose Server ទៅ Internet ដោយផ្ទាល់។ ប្រើ HTTPS, VPN/reverse proxy និង firewall ត្រឹមត្រូវជាមុន។

## 4) ភ្ជាប់ MT5
1. បើក MetaEditor ក្នុង MT5។
2. បើក `mt5/TradingBridgeEA.mq5` ហើយ Compile។
3. ក្នុង MT5: Tools → Options → Expert Advisors → Enable `Allow WebRequest for listed URL`។
4. បន្ថែម URL របស់ Server ឧ. `http://127.0.0.1:3000` ប្រសិនបើ EA និង Server នៅលើ PC ដូចគ្នា។
5. កែ `BridgeToken` ក្នុង EA ឱ្យដូច `BRIDGE_TOKEN` ក្នុង `.env`។
6. ដាក់ EA លើ Chart នៃគណនី Demo។ ទុក `AllowTrading=false` រហូតដល់ពិនិត្យកូដ និងសាកល្បងរួច។
7. ប្រសិនបើ Server និង MT5 នៅលើម៉ាស៊ីនផ្សេង ត្រូវប្រើ URL/IP ដែលអាចចូលដល់គ្នា និង HTTPS/VPN សមស្រប។

## 5) កម្រិតសមត្ថភាព និងសុវត្ថិភាព
- Project នេះមាន Login/API/Server/MT5 bridge queue និង OpenAI-compatible AI provider integration។
- AI Analysis ត្រូវភ្ជាប់ AI API និង market feed; កុំប្រើសញ្ញាចៃដន្យ។
- `Auto mode` វិភាគ market snapshot, ទទួល AI signal និង queue order តាម confidence/cooldown rules។
- ការភ្ជាប់ទៅ Broker ពិតធ្វើតាម platform-specific bridge/API។ មិនមានវិធីភ្ជាប់ “គ្រប់កម្មវិធី Trading ទាំងអស់” ដោយកូដតែមួយទេ។
- `ALLOW_LIVE_TRADING=false` ជាលំនាំដើម ហើយ API នឹងបដិសេធ order។ កុំបើក live trading មុនពេលសាកល្បង Demo, ពិនិត្យ SL/TP, lot, margin, symbol suffix និងការគ្រប់គ្រងហានិភ័យ។
- មិនមានការធានាប្រាក់ចំណេញទេ។ Auto trading អាចបាត់បង់ប្រាក់បាន។
- Login session នៅក្នុង starter នេះមានអាយុកាល 12 ម៉ោងក្នុង memory; សម្រាប់ប្រើប្រាស់ជាសាធារណៈ ត្រូវបន្ថែម database, rate limiting, HTTPS, audit logs និងការគ្រប់គ្រង session តាមស្តង់ដារ។

## 5.1) ភ្ជាប់ AI API និង Market Feed
- `AI_API_URL` ត្រូវជា OpenAI-compatible chat-completions endpoint។
- `AI_API_KEY` និង `AI_MODEL` ត្រូវកំណត់នៅក្នុង `.env` តែប៉ុណ្ណោះ។
- `MARKET_FEED_URL` អាចជា HTTP JSON endpoint ដែលផ្ដល់ `symbol`, `bid`, `ask`, `price`។
- ប្រសិនបើមិនកំណត់ `MARKET_FEED_URL` ទេ Server អាចទទួល market snapshot ពី MT5 EA បាន។
- AI response ត្រូវជា JSON: `{"signal":"BUY|SELL|HOLD","confidence":0-1,"reason":"..."}`។
- `AI_MIN_CONFIDENCE` គឺកម្រិត confidence ទាបបំផុត។
- `AI_POLL_SECONDS` គឺចន្លោះពេលវិភាគដោយស្វ័យប្រវត្តិ។
- `AI_AUTO_ENABLED=true` ជួយបើក auto scheduler។
- `ALLOW_AI_LIVE_TRADING=true` និង `ALLOW_LIVE_TRADING=true` ទាំងពីរត្រូវតែ true ដើម្បីបញ្ជូន AI order ទៅ real account។
- កុំបើក live flags មុនពេលសាកល្បង Demo និងពិនិត្យ symbol suffix, lot, margin, SL/TP និង broker rules។

## Troubleshooting
- `WebRequest error`: បន្ថែម Server URL ទៅ MT5 WebRequest allowlist។
- `Bridge authentication failed`: ពិនិត្យ `BridgeToken` និង `BRIDGE_TOKEN` ឱ្យដូចគ្នា។
- មិនអាចបើកពីទូរស័ព្ទ៖ ពិនិត្យ Wi-Fi ដូចគ្នា, IP កុំព្យូទ័រ និង Firewall។
- `Access Code` មិនត្រឹមត្រូវ៖ ពិនិត្យ `.env` ហើយ restart Server។


## 6) ដំឡើងជា App លើ Android (APK)
តម្រូវការ៖ Windows/macOS PC, Node.js 18+, Android Studio និង Android SDK។

1. ដំឡើង dependency ថ្មី៖ `npm install`
2. បន្ថែម Android project ម្តងដំបូង៖ `npm run android:add`
3. Sync Web files ទៅ Android៖ `npm run cap:sync`
4. បើក Android Studio៖ `npm run android:open`
5. ក្នុង Android Studio ជ្រើស Build → Generate Signed Bundle / APK → APK → បង្កើត keystore សុវត្ថិភាព → release APK។
6. យក APK ដែលបានបង្កើតពី `android/app/release/` (ទីតាំងអាចខុសតាម Android Studio) ទៅដំឡើងលើ Android។

សម្រាប់ build APK ដោយ command line ក្នុង Windows អាចប្រើ៖
```bash
npm run android:build
```
APK debug នឹងមាននៅ `android/app/build/outputs/apk/debug/app-debug.apk`។ APK នេះសមស្របសម្រាប់សាកល្បង និងដំឡើងដោយផ្ទាល់។ សម្រាប់ចែកចាយក្នុង Play Store ត្រូវ build signed release ក្នុង Android Studio។

នៅផ្ទាំង Login ក្នុង APK សូមបញ្ចូល Server URL ដែលអាចទៅដល់បាន ឧ. `https://your-domain.example`។ `localhost` នៅក្នុង Android មានន័យថាទូរស័ព្ទខ្លួនឯង មិនមែន PC Server ទេ។ ប្រើ HTTPS; កុំដាក់ Bridge Token ឬ Broker password ក្នុង App។

## 7) ដំឡើងលើ iPhone, Android និង Desktop
- iPhone/iPad៖ ប្រើ Safari បើក Dashboard តាម HTTPS → Share → Add to Home Screen។ នេះជា PWA និងដំណើរការលើ iOS ទាំងអស់ដែល Safari គាំទ្រ។
- iOS native៖ ត្រូវការ Mac + Xcode ដើម្បី sign/build។ រត់ `npm install`, `npm run ios:add`, `npm run cap:sync`, `npm run ios:open`; បន្ទាប់មកជ្រើស target iPhone និង Build/Sign ក្នុង Xcode។
- Android៖ ដំឡើង APK debug ឬ build signed release ដោយ Android Studio។
- Windows/macOS/Linux៖ ប្រើ Chrome/Edge/Firefox/Safari ដែលគាំទ្រ PWA ហើយ Install app ពី browser។ PWA ដំណើរការជាផ្ទាំង app មិនចាំបាច់ APK ឬ .exe។

### iOS native build script
នៅ Mac ដែលមាន Xcode:
```bash
npm install
npm run ios:add
npm run cap:sync
npm run ios:open
```
សម្រាប់ archive command-line:
```bash
npm run ios:build
```
Xcode signing ត្រូវតែ configure នៅក្នុង project មុនពេល export `.ipa`។

## 8) សុវត្ថិភាពសម្រាប់ប្រើពីក្រៅផ្ទះ
PWA install និងការប្រើប្រាស់ពីក្រៅ LAN ត្រូវមាន HTTPS domain ឬ VPN ដែលមានសុវត្ថិភាព។ កុំបើក Node port ទៅ Internet ដោយផ្ទាល់។ ដាក់ reverse proxy + TLS, firewall, rate limiting និង authentication រឹងមាំ។ កុំបញ្ចូល credential Exness/MT5 ទៅក្នុង Browser ឬ Git។

## 9) បើក Server ទៅ Cloud ដើម្បីប្រើពេល PC បិទ
Quick Cloudflare tunnel (`trycloudflare.com`) សម្រាប់សាកល្បងប៉ុណ្ណោះ។ វាត្រូវការ PC បើក។

សម្រាប់ប្រើពេល PC បិទ:
1. Deploy project ជា Web Service នៅ Render ឬ cloud provider ផ្សេងដោយប្រើ `render.yaml`។
2. កំណត់ `LOGIN_USERNAME`, `ACCESS_CODE`, `BRIDGE_TOKEN`, AI keys និង market feed ក្នុង provider dashboard។ កុំដាក់ secrets ក្នុង Git។
3. ដាក់ permanent HTTPS URL ទៅក្នុង APK/PWA server URL constant។
4. MT5 real account ត្រូវរត់លើ Windows VPS 24/7 ហើយ EA ត្រូវប្រើ cloud server URL។

`Dockerfile` អាចប្រើដើម្បី deploy ទៅ VPS/cloud provider ផ្សេង។ Dashboard អាចដំណើរការពេល PC បិទ ប៉ុន្តែ MT5 EA និង real account trading ត្រូវមាន VPS/remote MT5 terminal ដែលបើក 24/7។

### Windows VPS setup
1. Copy project folder ទៅ Windows VPS។
2. Copy `.env.example` ទៅ `.env` ហើយកំណត់ secrets។
3. ក្នុង Administrator PowerShell:
   ```powershell
   Set-ExecutionPolicy -Scope Process Bypass
   .\scripts\setup-windows-vps.ps1 -TunnelToken "CLOUDFLARE_NAMED_TUNNEL_TOKEN"
   ```
4. កុំដាក់ tunnel token/API key/broker password ក្នុង chat។ ដាក់ secrets ក្នុង `.env` ឬ Cloudflare secret.
5. Install MetaTrader 5 នៅ VPS, Login real account, និង Attach `mt5/TradingBridgeEA.mq5`.
6. Server service និង tunnel service នឹងត្រូវ restart នៅពេល VPS reboot។

### MT5 VPS real-account bridge
- នៅ VPS សូមដំឡើង MetaTrader 5, login real account, និង attach `mt5/TradingBridgeEA.mq5`។
- ក្នុង EA input, `ServerBase` ត្រូវជា `https://ai-trading-dashboard-cloud.onrender.com`។
- ក្នុង MT5: Tools → Options → Expert Advisors → Allow WebRequest for listed URL → បន្ថែម `https://ai-trading-dashboard-cloud.onrender.com`។
- `BridgeToken` ក្នុង EA ត្រូវដូច `BRIDGE_TOKEN` ក្នុង Render Environment។
- ទុក `AllowTrading=false` និង `AllowLiveTrading=false` រហូតដល់សាកល្បង Demo និងពិនិត្យ risk settings។
- បន្ទាប់ពី EA បាន report market និង Dashboard `MT5 Bridge` បង្ហាញ `connected`, ទើប enable `ALLOW_LIVE_TRADING=true` និង `ALLOW_AI_LIVE_TRADING=true` ក្នុង Render Environment។
- `AI_AUTO_ENABLED=false` ត្រូវទុក false រហូតដល់អ្នកចង់ enable auto mode ដោយ explicit។

### Dashboard account និង Demo trading
- អ្នកប្រើអាចបង្កើត Gmail/Phone account ដោយខ្លួនឯងតាម tab `Create account`។
- Account ត្រូវបានរក្សាទុកក្នុង PostgreSQL នៅ Render ដើម្បីមិនបាត់ពេល restart/deploy។
- Demo trading អាចប្រើបានដោយ `DEMO_TRADING_ENABLED=true`។ គ្មាន live money ត្រូវបានបញ្ជូន។
- Live real-money trading នៅតែត្រូវការ `ALLOW_LIVE_TRADING=true`, MT5 bridge connected និង explicit live confirmation។

### កែ Error 1033 និងប្រើទូរស័ព្ទពេលបិទ PC
- Quick tunnel `*.trycloudflare.com` មិនមែន server ប្រើ 24/7; វាបិទនៅពេល PC/tunnel បិទ។
- Deploy project ទៅ Render ដោយប្រើ `render.yaml` ហើយកំណត់ secrets នៅ Render dashboard។
- APK/PWA នឹងប្រើ `https://ai-trading-dashboard-cloud.onrender.com` ជា default។ ប្រសិនបើ Render URL ខុស សូមបើក `Cloud Server URL` នៅផ្ទាំង Login ហើយបញ្ចូល permanent HTTPS URL។
- URL ដែលបាន save នៅក្នុង App នឹងត្រូវបានប្រើជំនួស default; URL `*.trycloudflare.com` ចាស់នឹងត្រូវបានលុបដោយស្វ័យប្រវត្តិ។
- Error `1033` មកពី Cloudflare Tunnel ដែលអាចមើលទៅ Server មិនបាន។ វាមិនអាចកែដោយ app code តែមួយទេ—ត្រូវ deploy backend ជា permanent cloud service ឬប្រើ VPS 24/7។
