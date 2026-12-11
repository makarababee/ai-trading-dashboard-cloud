let token = sessionStorage.getItem("td_token") || "";
let liveTradingAllowed=false;
let demoTradingAllowed=false;
const DEFAULT_SERVER_URL="https://ai-trading-dashboard-cloud.onrender.com";
const LEGACY_TUNNEL_HOST=".trycloudflare.com";
const $ = id => document.getElementById(id);
function normalizeServerUrl(value){
  const input=String(value||"").trim();
  if(!input) throw new Error("សូមបញ្ចូល Server URL");
  let url;
  try { url=new URL(input); } catch(e){ throw new Error("Server URL មិនត្រឹមត្រូវ — សូមប្រើ https://..."); }
  if(url.protocol!=="http:" && url.protocol!=="https:") throw new Error("Server URL ត្រូវចាប់ផ្ដើមដោយ http:// ឬ https://");
  if(url.username || url.password || url.search || url.hash) throw new Error("Server URL មិនអាចមាន username, password, query ឬ hash");
  return url.origin + (url.pathname==="/"?"":url.pathname.replace(/\/+$/,""));
}
function apiBase(){
  const saved=localStorage.getItem("td_server_url");
  if(saved){
    if(saved.includes(LEGACY_TUNNEL_HOST)){
      localStorage.removeItem("td_server_url");
    } else {
      try { return normalizeServerUrl(saved); } catch(e) { localStorage.removeItem("td_server_url"); }
    }
  }
  // Capacitor Android uses http://localhost, so only a browser/PWA should use its own origin.
  const nativeApp=window.Capacitor?.isNativePlatform?.();
  return nativeApp ? DEFAULT_SERVER_URL :
    ((location.protocol === "http:" || location.protocol === "https:") ? location.origin : DEFAULT_SERVER_URL);
}
async function api(url, options={}) {
  const headers = { "Content-Type":"application/json", ...(options.headers||{}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  const base=apiBase();
  if(!base) throw new Error("សូមបញ្ចូល Server URL ជាមុន");
  const controller = new AbortController();
  const timeout = setTimeout(()=>controller.abort(), 30000);
  let response;
  try {
    response = await fetch(base + url, {...options, headers, signal: controller.signal});
  } catch(e) {
    if(e.name==="AbortError") throw new Error("Server timeout — សូមពិនិត្យ Server URL និងការភ្ជាប់");
    throw new Error("មិនអាចភ្ជាប់ Server — សូមពិនិត្យ URL និង Network");
  } finally {
    clearTimeout(timeout);
  }
  const text = await response.text();
  let data;
  try { data=JSON.parse(text); } catch(e) {
    const cloudflareError=/Cloudflare Tunnel error|Error 1033|unable to resolve/i.test(text);
    if(cloudflareError) throw new Error("Cloudflare Tunnel 1033 — Server ត្រូវការ permanent cloud URL។ សូមកំណត់ Render URL.");
    throw new Error(`Server response មិនត្រឹមត្រូវ (HTTP ${response.status})`);
  }
  if (response.status === 401 && url !== "/api/login") logout();
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}
function showDashboard(show) { $("login").hidden=show; $("dashboard").hidden=!show; }
async function login() {
  $("loginError").textContent="";
  try {
    const identifier=$("loginIdentifier").value.trim();
    const password=$("password").value;
    if(!identifier||!password) throw new Error("សូមបញ្ចូល Gmail/Phone និង Password");
    const data=await api("/api/login",{method:"POST",body:JSON.stringify({identifier,password})});
    token=data.token; sessionStorage.setItem("td_token",token); showDashboard(true); await refresh();
  } catch(e){$("loginError").textContent=e.message;}
}
async function register(){
  $("loginError").textContent="";
  try {
    const identifier=$("registerIdentifier").value.trim();
    const password=$("registerPassword").value;
    const confirm=$("registerConfirm").value;
    if(!validateIdentifier(identifier)) throw new Error("Enter a valid Gmail/email or phone with country code");
    if(password!==confirm) throw new Error("Passwords do not match");
    await api("/api/account/register",{method:"POST",body:JSON.stringify({identifier,password})});
    $("loginIdentifier").value=identifier;
    $("password").value=password;
    showAuthMode("signin");
    $("loginError").textContent="Account created. Sign in now.";
  } catch(e){$("loginError").textContent=e.message;}
}
async function requestReset(){
  $("loginError").textContent="";
  try {
    const identifier=$("resetIdentifier").value.trim();
    if(!validateIdentifier(identifier)) throw new Error("Enter a valid Gmail/email or phone with country code");
    await api("/api/account/reset/request",{method:"POST",body:JSON.stringify({identifier})});
    sessionStorage.setItem("td_reset_identifier",identifier);
    showAuthMode("reset-confirm");
  } catch(e){$("loginError").textContent=e.message;}
}
function validateIdentifier(value){
  const input=String(value||"").trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input) ||
    /^\+\d{8,15}$/.test(input.replace(/[^\d+]/g,""));
}
async function confirmReset(){
  $("loginError").textContent="";
  try {
    const identifier=sessionStorage.getItem("td_reset_identifier");
    const code=$("resetCode").value.trim();
    const password=$("resetPassword").value;
    await api("/api/account/reset/confirm",{method:"POST",body:JSON.stringify({identifier,code,password})});
    sessionStorage.removeItem("td_reset_identifier");
    $("loginIdentifier").value=identifier;
    showAuthMode("signin");
    $("loginError").textContent="Password updated. Sign in now.";
  } catch(e){$("loginError").textContent=e.message;}
}
function showAuthMode(mode){
  const signin=mode==="signin", signup=mode==="signup", reset=mode==="reset-request", confirm=mode==="reset-confirm";
  $("loginForm").hidden=!signin;
  $("registerForm").hidden=!signup;
  $("resetRequestForm").hidden=!reset;
  $("resetConfirmForm").hidden=!confirm;
  $("signinTab").classList.toggle("active",signin);
  $("signupTab").classList.toggle("active",signup);
  $("authTitle").textContent=signup?"Create account":reset?"Reset password":confirm?"Verify code":"Welcome back";
  $("authSubtitle").textContent=signup?"Create your Gmail/phone account.":reset?"Recover access to your account.":confirm?"Enter the verification code.":"Sign in to your AI trading workspace.";
  $("loginError").textContent="";
}
async function refresh() {
  try {
    const [s,l,a]=await Promise.all([api("/api/status"),api("/api/logs"),api("/api/ai/status")]);
    $("serverStatus").textContent="Online"; $("bridgeStatus").textContent=s.mt5Bridge;
    $("queueStatus").textContent=s.queuedOrders; $("modeStatus").textContent=s.liveTradingAllowed?"LIVE ENABLED":s.demoTradingAllowed?"DEMO TRADING":"DEMO ONLY";
    $("autoBtn").textContent=`Auto mode: ${s.autoEnabled?"ON":"OFF"}`;
    $("autoBtn").className=s.autoEnabled?"danger":"secondary";
    liveTradingAllowed=s.liveTradingAllowed;
    demoTradingAllowed=s.demoTradingAllowed;
    $("aiStatus").textContent=a.configured?(a.marketFeedConfigured||a.marketSource==="mt5_bridge"?"Configured":"Market feed missing"):"AI API missing";
    $("aiSignal").textContent=a.lastAnalysis?`${a.lastAnalysis.signal} (${Math.round(a.lastAnalysis.confidence*100)}%)`:"—";
    $("aiReason").textContent=a.lastAnalysis?a.lastAnalysis.reason:(a.lastError||"No analysis yet");
    $("logs").innerHTML=l.map(x=>`<div>${new Date(x.time).toLocaleString()} — ${escapeHtml(x.message)}</div>`).join("") || "មិនទាន់មានទិន្នន័យ";
    $("buyBtn").disabled=!s.liveTradingAllowed&&!s.demoTradingAllowed;
    $("sellBtn").disabled=!s.liveTradingAllowed&&!s.demoTradingAllowed;
  } catch(e){$("serverStatus").textContent="Offline";}
}
function escapeHtml(s){return String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
async function loadSettings(){
  const s=await api("/api/settings"); $("symbol").value=s.symbol;$("lot").value=s.lot;
  $("loss").value=s.maxDailyLoss;$("sl").value=s.stopLossPoints;$("tp").value=s.takeProfitPoints;
}
async function saveSettings(){
  try {
    await api("/api/settings",{method:"PUT",body:JSON.stringify({
      symbol:$("symbol").value,lot:$("lot").value,maxDailyLoss:$("loss").value,
      stopLossPoints:$("sl").value,takeProfitPoints:$("tp").value
    })});
    $("settingsMsg").textContent="បានរក្សាទុកដោយជោគជ័យ"; await refresh();
  } catch(e){$("settingsMsg").textContent=e.message;}
}
async function toggleAuto(){
  try {const s=await api("/api/status");await api("/api/auto",{method:"POST",body:JSON.stringify({enabled:!s.autoEnabled})});await refresh();}
  catch(e){alert(e.message);}
}
async function place(signal){
  try {
    if(!$("demoConfirm").checked) throw new Error("សូមធីកការបញ្ជាក់ Demo ជាមុន");
    if(liveTradingAllowed&&!$("liveConfirm").checked) throw new Error("សូមធីកការបញ្ជាក់គណនីពិត");
    await api("/api/order",{method:"POST",body:JSON.stringify({signal,confirmDemo:true,confirmLive:true})});
    alert("បានបញ្ជូនសំណើទៅ Server"); await refresh();
  } catch(e){alert(e.message);}
}
async function analyzeAI(){
  try {
    $("aiReason").textContent="កំពុងវិភាគ...";
    const result=await api("/api/ai/analyze",{method:"POST",body:"{}"});
    $("aiSignal").textContent=`${result.signal} (${Math.round(result.confidence*100)}%)`;
    $("aiReason").textContent=result.reason;
    await refresh();
  } catch(e){$("aiReason").textContent=e.message;}
}
function logout(){token="";sessionStorage.removeItem("td_token");showDashboard(false);}
function saveServerUrl(){
  $("serverUrlMsg").textContent="";
  try {
    const url=normalizeServerUrl($("serverUrl").value);
    localStorage.setItem("td_server_url",url);
    $("serverUrl").value=url;
    $("serverUrlMsg").textContent="បានរក្សាទុក Server URL";
  } catch(e){$("serverUrlMsg").textContent=e.message;}
}
function togglePassword(){
  const input=$("password");
  const show=input.type==="password";
  input.type=show?"text":"password";
  $("passwordToggle").textContent=show?"Hide":"Show";
  $("passwordToggle").setAttribute("aria-label",show?"Hide password":"Show password");
}
$("loginForm").addEventListener("submit",e=>{e.preventDefault();login();});
$("registerForm").addEventListener("submit",e=>{e.preventDefault();register();});
$("resetRequestForm").addEventListener("submit",e=>{e.preventDefault();requestReset();});
$("resetConfirmForm").addEventListener("submit",e=>{e.preventDefault();confirmReset();});
$("passwordToggle").addEventListener("click",togglePassword);
$("saveServerUrl").addEventListener("click",saveServerUrl);
$("forgotButton").addEventListener("click",()=>showAuthMode("reset-request"));
$("backToSignin").addEventListener("click",()=>showAuthMode("signin"));
$("signinTab").addEventListener("click",()=>showAuthMode("signin"));
$("signupTab").addEventListener("click",()=>showAuthMode("signup"));
$("saveBtn").addEventListener("click",saveSettings);$("autoBtn").addEventListener("click",toggleAuto);
$("buyBtn").addEventListener("click",()=>place("BUY"));$("sellBtn").addEventListener("click",()=>place("SELL"));
$("refreshBtn").addEventListener("click",refresh);$("logoutBtn").addEventListener("click",logout);
$("analyzeBtn").addEventListener("click",analyzeAI);
$("serverUrl").value=apiBase();
if("serviceWorker" in navigator && (location.protocol==="https:" || location.hostname==="localhost")) navigator.serviceWorker.register("/sw.js").catch(console.error);
if(token){showDashboard(true);Promise.all([loadSettings(),refresh()]).catch(()=>logout());}
setInterval(()=>{if(token&&!$("dashboard").hidden)refresh();},10000);
