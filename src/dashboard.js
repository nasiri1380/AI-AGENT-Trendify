// Secure owner-only Telegram Mini App
const dashJSON=(v,s=200)=>new Response(JSON.stringify(v),{status:s,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
async function dashSign(k,m){const x=await crypto.subtle.importKey("raw",k,{name:"HMAC",hash:"SHA-256"},false,["sign"]);return new Uint8Array(await crypto.subtle.sign("HMAC",x,new TextEncoder().encode(m)))}
const dashHex=a=>Array.from(a,x=>x.toString(16).padStart(2,"0")).join("");
async function dashAuth(env, raw) {
  if (!raw || raw.length > 4096) return null;
  const p = new URLSearchParams(raw);
  const hash = p.get("hash");
  if (!hash || !/^[0-9a-f]{64}$/i.test(hash)) return null;
  p.delete("hash");
  const entries = [...p.entries()];
  const seen = new Set();
  for (const [key] of entries) {
    if (seen.has(key)) return null;
    seen.add(key);
  }
  const authDate = Number(p.get("auth_date"));
  if (!Number.isSafeInteger(authDate)) return null;
  const data = entries.sort((a, b) => a[0].localeCompare(b[0]))
    .map(x => x[0] + "=" + x[1]).join("\n");
  const key = await dashSign(new TextEncoder().encode("WebAppData"), String(env.TELEGRAM_TOKEN || ""));
  const signature = dashHex(await dashSign(key, data));
  if (!constantTimeEqual(signature, hash.toLowerCase())) return null;
  const age = Date.now() / 1000 - authDate;
  if (age < -60 || age > 3600) return null;
  try {
    const user = JSON.parse(p.get("user") || "null");
    const id = Number(user?.id);
    return user && Number.isSafeInteger(id) && id > 0 ? user : null;
  } catch { return null; }
}
function dashboardPage() {
  const nonce = toB64(crypto.getRandomValues(new Uint8Array(16)));
  const html = String.raw`<!doctype html>
<html lang="fa" dir="rtl">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="color-scheme" content="dark light">
<title>Trendify | داشبورد</title>
<script nonce="${nonce}" src="https://telegram.org/js/telegram-web-app.js"></script>
<style nonce="${nonce}">
:root{
  color-scheme:dark;--bg:#0a1020;--bg2:#131d34;--panel:rgba(24,34,54,.74);--panel-strong:#1b2940;
  --glass:rgba(123,159,211,.10);--hover:rgba(130,168,235,.17);--border:rgba(160,190,236,.19);
  --text:#eef4ff;--muted:#a5b4d0;--accent:#a6bdff;--accent2:#7be2cc;--primary:#a6bdff;--on-primary:#101b34;
  --success:#7be2ba;--warning:#f0c47f;--danger:#ffacba;--shadow:0 16px 50px rgba(1,7,20,.24);--input:rgba(5,12,27,.43);
  --radius:22px;--safe-bottom:env(safe-area-inset-bottom,0px);
}
:root[data-theme=light]{
  color-scheme:light;--bg:#edf2fa;--bg2:#dce9fa;--panel:rgba(255,255,255,.74);--panel-strong:#f7faff;
  --glass:rgba(67,91,146,.065);--hover:rgba(67,91,146,.13);--border:rgba(55,80,130,.19);
  --text:#162641;--muted:#4c607d;--accent:#365dbe;--accent2:#0a796e;--primary:#385eb5;--on-primary:#fff;
  --success:#157a54;--warning:#926012;--danger:#ad2848;--shadow:0 12px 36px rgba(34,57,93,.11);--input:rgba(255,255,255,.78);
}
*{box-sizing:border-box}
html{scroll-padding-top:90px;min-height:100%}
body{margin:0;min-height:100vh;background:radial-gradient(ellipse at 10% 0%,rgba(71,115,211,.23),transparent 44%),radial-gradient(ellipse at 95% 36%,rgba(32,174,158,.12),transparent 46%),linear-gradient(160deg,var(--bg),var(--bg2));background-attachment:fixed;color:var(--text);font:14px/1.75 system-ui,-apple-system,"Segoe UI",Tahoma,Arial,sans-serif;overflow-wrap:anywhere}
button,input,textarea,select{font:inherit}
button{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:44px;padding:10px 15px;border:1px solid var(--border);border-radius:13px;background:linear-gradient(155deg,var(--hover),var(--glass));color:var(--text);cursor:pointer;font-weight:650;box-shadow:inset 0 1px 0 rgba(255,255,255,.09);transition:background .18s,border-color .18s,transform .18s;touch-action:manipulation}
@media(hover:hover){button:hover:not(:disabled){background:var(--hover);border-color:var(--accent)}}
button:active:not(:disabled){transform:scale(.98)}
button:disabled{opacity:.45;cursor:not-allowed}
button:focus-visible,a:focus-visible,summary:focus-visible,input:focus-visible,textarea:focus-visible,select:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
button.primary{background:linear-gradient(135deg,var(--primary),var(--accent2));color:var(--on-primary);border-color:transparent;box-shadow:0 7px 24px rgba(100,155,220,.17),inset 0 1px 0 rgba(255,255,255,.3)}
:root[data-theme=light] button.primary{background:linear-gradient(135deg,#365dbe,#297875)}
button.danger{color:var(--danger);border-color:color-mix(in srgb,var(--danger) 35%,transparent)}
button.quiet{background:transparent;box-shadow:none}
h1,h2,h3,p{margin:0}h1{font-size:clamp(23px,4vw,32px);line-height:1.35;letter-spacing:-.6px}h2{font-size:18px;line-height:1.5}h3{font-size:16px;line-height:1.5}p{margin:.4rem 0}small,.muted{color:var(--muted);font-size:12px}
b,strong{font-weight:700}
.ltr,code{direction:ltr;unicode-bidi:isolate;display:inline-block;max-width:100%;overflow-wrap:anywhere;word-break:break-word;text-align:left}
code{font:12px/1.6 ui-monospace,SFMono-Regular,Consolas,monospace;color:var(--muted)}
.shell{max-width:1260px;margin:auto;padding:0 26px calc(30px + var(--safe-bottom));}
.topbar{display:flex;align-items:center;justify-content:space-between;gap:14px;min-height:82px;padding:13px 0;position:relative}
.brand{display:flex;gap:12px;align-items:center;min-width:0}.brand-mark{width:44px;height:44px;flex:0 0 44px;border:1px solid rgba(169,195,255,.45);background:linear-gradient(145deg,#a4baff,#507ce3 57%,#318f86);border-radius:15px;position:relative;box-shadow:0 6px 23px #487beb45}
.brand-mark:before,.brand-mark:after{content:"";position:absolute;background:#fff;border-radius:3px;transform:rotate(-35deg)}.brand-mark:before{width:5px;height:23px;top:10px;right:14px}.brand-mark:after{width:5px;height:13px;top:15px;right:24px;opacity:.75}
.wordmark{font-size:20px;font-weight:750;line-height:1.25;letter-spacing:-.5px;direction:ltr;text-align:right}
#status{font-size:11px;color:var(--muted);white-space:normal;line-height:1.6;margin-top:2px}
.top-actions{display:flex;gap:7px;align-items:center}.icon-button{width:44px;padding:8px;font-size:19px;line-height:1}
.layout{display:grid;grid-template-columns:208px minmax(0,1fr);gap:22px;align-items:start}
.glass,section,nav{background:var(--panel);border:1px solid var(--border);box-shadow:var(--shadow);-webkit-backdrop-filter:blur(20px) saturate(130%);backdrop-filter:blur(20px) saturate(130%)}
nav{display:flex;flex-direction:column;gap:6px;border-radius:var(--radius);padding:10px;position:sticky;top:16px}
nav button{justify-content:flex-start;text-align:right;font-size:13px;padding:11px 12px;min-height:50px;background:transparent;border-color:transparent;box-shadow:none;color:var(--muted);gap:11px;border-radius:12px}
.nav-icon{display:inline-grid;place-items:center;width:23px;flex:none;font-size:18px;line-height:1;color:var(--accent)}
nav button[aria-current=page]{color:var(--text);border-color:var(--border);background:linear-gradient(135deg,var(--hover),var(--glass));box-shadow:inset -3px 0 var(--accent)}
main{min-width:0;outline:none}
.page-head{margin:2px 0 20px;display:flex;align-items:flex-end;justify-content:space-between;gap:10px;flex-wrap:wrap}
.page-head p{color:var(--muted);font-size:13px;margin-top:5px}
section{border-radius:var(--radius);padding:20px;margin:0 0 15px;min-width:0;position:relative}
.section-head{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:13px}
.hero{padding:24px;background:radial-gradient(ellipse at 8% 0%,rgba(91,136,236,.23),transparent 65%),var(--panel);border-color:color-mix(in srgb,var(--accent) 30%,var(--border))}
.hero-model{text-align:right;font-size:clamp(22px,4vw,31px);font-weight:730;line-height:1.3;margin:14px 0 4px}
.hero code{display:block;width:fit-content;font-size:13px;color:var(--text);margin-bottom:14px}
.actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:14px}.actions button{flex:0 1 auto}
.badge{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--border);padding:4px 9px;font-size:11px;border-radius:999px;white-space:nowrap;background:var(--glass);color:var(--muted);font-weight:650}
.badge:before{content:"";width:7px;height:7px;border-radius:50%;background:currentColor;flex:none}
.badge.good{color:var(--success)}.badge.warn{color:var(--warning)}.badge.active{color:var(--accent);border-color:color-mix(in srgb,var(--accent) 50%,transparent)}.badge.bad{color:var(--danger)}
.stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin:0 0 15px}
.stat{border-radius:17px;padding:15px 13px;margin:0}.stat b{font-size:clamp(21px,3vw,29px);line-height:1.3;font-variant-numeric:tabular-nums;display:block;margin-bottom:6px}.stat small{display:block}
.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:15px}.grid>section{margin:0}.grid{margin-bottom:15px}
.auto-card{display:flex;align-items:center;justify-content:space-between;gap:18px;flex-wrap:wrap}.auto-card p{max-width:560px;color:var(--muted);font-size:12px}.auto-card.selected,.model-card.selected{border-color:color-mix(in srgb,var(--accent) 80%,var(--border));box-shadow:0 0 0 1px color-mix(in srgb,var(--accent) 25%,transparent),var(--shadow)}
.model-card{display:flex;flex-direction:column;gap:12px}.model-card .section-head{margin:0;align-items:flex-start;flex-wrap:nowrap}
.model-id{display:block;min-height:38px}.model-tags{display:flex;gap:6px;flex-wrap:wrap}.model-card .actions{margin-top:0}.model-card .actions button{flex:1 1 auto}
.provider-icon{display:grid;place-items:center;width:40px;height:40px;border-radius:13px;background:var(--glass);border:1px solid var(--border);font-weight:800;font-size:18px;color:var(--accent);flex:none}
.provider-title{display:flex;align-items:center;gap:10px;min-width:0}.provider-title h3{font-size:15px;direction:ltr;text-align:right;word-break:break-word}.provider-title small{display:block;margin-top:2px}
.route-list{display:flex;gap:7px;align-items:center;flex-wrap:wrap;margin:10px 0}.route-step{border:1px solid var(--border);border-radius:10px;padding:6px 10px;background:var(--glass);font-size:12px;direction:ltr;unicode-bidi:isolate}
.route-arrow{color:var(--muted);font-size:14px}
details{border-top:1px solid var(--border);padding-top:10px;margin-top:auto}
summary{cursor:pointer;font-weight:650;color:var(--accent);padding:5px 0;touch-action:manipulation}
label.field{display:block;margin:9px 0;color:var(--muted);font-size:12px}label.field>input,label.field>textarea{margin-top:5px}
input:not([type=checkbox]),textarea,select{width:100%;min-height:46px;border:1px solid var(--border);border-radius:12px;background:var(--input);color:var(--text);padding:11px 13px;margin:6px 0;box-shadow:inset 0 1px 4px rgba(0,0,0,.08)}
input::placeholder,textarea::placeholder{color:var(--muted);opacity:.86}
textarea{min-height:96px;resize:vertical;line-height:1.8}
input[type=password],input[type=url]{direction:ltr;text-align:left;unicode-bidi:isolate}
.toggle-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 0;font-size:13px;color:var(--text)}
input[type=checkbox]{appearance:none;position:relative;width:44px;height:26px;flex:0 0 44px;border:1px solid var(--border);border-radius:99px;background:var(--input);margin:0;cursor:pointer;transition:background .15s}
input[type=checkbox]:before{content:"";position:absolute;top:3px;right:3px;width:18px;height:18px;border-radius:50%;background:var(--muted);transition:transform .15s}
input[type=checkbox]:checked{background:var(--primary);border-color:var(--primary)}
input[type=checkbox]:checked:before{background:var(--on-primary);transform:translateX(-18px)}
.item{padding:15px 0;border-top:1px solid var(--border);overflow-wrap:anywhere}.item:first-of-type{border-top:0}.item p{white-space:pre-wrap}.item .actions{margin-top:8px}
.item-heading{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}.empty{padding:25px 8px;text-align:center;color:var(--muted);font-size:13px}
.feature-list{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
.feature{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 12px;border:1px solid var(--border);border-radius:13px;background:var(--glass);font-size:12px}
.feature-state{font-weight:650;font-size:11px;color:var(--muted);white-space:nowrap}.feature-state.good{color:var(--success)}
progress{width:100%;height:8px;border:0;border-radius:9px;appearance:none;background:var(--glass);overflow:hidden;direction:ltr}
progress::-webkit-progress-bar{background:var(--glass)}progress::-webkit-progress-value{background:linear-gradient(90deg,var(--accent),var(--accent2));border-radius:9px}progress::-moz-progress-bar{background:var(--accent)}
#msg{position:fixed;z-index:50;top:12px;left:50%;transform:translateX(-50%);width:min(calc(100% - 28px),490px);padding:12px 16px;background:var(--panel-strong);border:1px solid var(--border);border-radius:15px;box-shadow:var(--shadow);color:var(--text);font-size:13px;text-align:center}
#msg[hidden]{display:none}#msg[data-kind=error]{border-color:var(--danger);color:var(--danger)}#msg[data-kind=success]{border-color:var(--success);color:var(--success)}
.test-result{font-size:12px;color:var(--muted)}.test-result.good{color:var(--success)}.test-result.bad{color:var(--danger)}
.loading{min-height:180px;display:grid;place-content:center;text-align:center;color:var(--muted);gap:12px}
.spinner{width:26px;height:26px;border:3px solid var(--border);border-top-color:var(--accent);border-radius:50%;margin:auto;animation:spin .8s linear infinite}@keyframes spin{to{transform:rotate(360deg)}}
.dialog-text{color:var(--muted)}
@media(max-width:780px){
  .shell{padding:0 16px calc(154px + var(--safe-bottom));max-width:640px}
  .topbar{min-height:74px;padding:12px 0 15px}
  .layout{display:block}
  nav{position:fixed;z-index:30;bottom:calc(10px + var(--safe-bottom));top:auto;left:12px;right:12px;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:3px;padding:7px;border-radius:21px;background:var(--panel-strong);box-shadow:0 10px 45px rgba(0,0,0,.27)}
  nav button{flex-direction:column;justify-content:center;gap:4px;padding:5px 2px;min-height:53px;font-size:10px;line-height:1.3;text-align:center}
  .nav-icon{font-size:17px}nav button[aria-current=page]{box-shadow:inset 0 -2px var(--accent)}
  .page-head{margin:4px 0 15px}section{padding:16px;border-radius:19px}.hero{padding:20px}.grid{gap:12px}
}
@media(max-width:520px){
  .shell{padding-inline:13px}.grid{grid-template-columns:1fr}.stats{grid-template-columns:repeat(2,minmax(0,1fr))}.stat{padding:13px}.feature-list{grid-template-columns:1fr}
  .hero .actions button{flex:1 1 auto}.brand-mark{width:40px;height:40px;flex-basis:40px}.wordmark{font-size:19px}.top-actions{gap:5px}.icon-button{width:40px;min-height:44px}
  .auto-card{gap:10px}.auto-card>button{width:100%}
}
@media(prefers-reduced-motion:reduce){*,*:before,*:after{animation-duration:.01ms!important;transition-duration:.01ms!important;scroll-behavior:auto!important}}
@supports not (backdrop-filter:blur(1px)){.glass,section,nav{background:var(--panel-strong)}}
/* Live console follows the existing frosted-glass theme and respects reduced motion. */
.live-hero{text-align:center;background:radial-gradient(ellipse at 50% 42%,color-mix(in srgb,var(--accent) 18%,transparent),transparent 65%),var(--panel);padding:28px 20px}
.orb{width:154px;height:154px;position:relative;display:grid;place-items:center;margin:0 auto 14px;border:1px solid color-mix(in srgb,var(--accent) 45%,transparent);border-radius:50%;background:radial-gradient(circle,#a1edee44 0%,#718bff22 52%,transparent 70%);box-shadow:0 0 32px #7299ff30}
.orb i{position:absolute;inset:8px;border:2px solid transparent;border-top-color:var(--accent);border-bottom-color:var(--accent2);border-radius:50%;animation:orbit 9s linear infinite}
.orb i:nth-child(2){inset:18px;animation-duration:12s;animation-direction:reverse;transform:rotate(45deg)}
.orb i:nth-child(3){inset:30px;animation-duration:18s;border-top-style:dashed}
.orb b{width:58px;height:58px;border-radius:50%;background:radial-gradient(circle at 35% 30%,#e2ffff,var(--accent2) 30%,#4875cf 65%,#223b83);box-shadow:0 0 34px #7be2cc88}
.orb.thinking i{animation-duration:2.6s}.orb.thinking b{animation:breathe 1.4s ease-in-out infinite alternate}
@keyframes orbit{to{transform:rotate(360deg)}}@keyframes breathe{to{transform:scale(.8);opacity:.7}}
#live-state{font-size:17px;font-weight:700;margin-bottom:3px}
.chat-turn{display:flex;flex-direction:column;gap:8px;margin:0 0 20px}
.chat-bubble{border:1px solid var(--border);border-radius:18px;padding:13px 15px;max-width:92%;background:var(--glass)}
.chat-bubble.mine{align-self:flex-start;background:color-mix(in srgb,var(--accent) 16%,var(--panel));border-bottom-right-radius:5px}
.chat-bubble.assistant{align-self:flex-end;width:min(92%,640px);border-bottom-left-radius:5px}
.chat-bubble p,.job-card details p{white-space:pre-wrap;margin:5px 0;overflow-wrap:anywhere}
.chat-bubble .actions button{font-size:11px;min-height:38px;padding:6px 10px}
#live-audio audio{width:100%;margin-top:10px}.chat-composer textarea{min-height:78px}
.job-steps{padding-right:21px;margin:12px 0;list-style-type:none}.job-steps li{padding:7px 0;border-bottom:1px solid var(--border)}
nav{max-height:calc(100vh - 32px);overflow:auto}
@media(max-width:780px){nav{grid-template-columns:repeat(5,minmax(0,1fr));max-height:none}.nav-icon{font-size:16px}nav button{font-size:9.5px}.chat-bubble{max-width:97%}.chat-bubble.assistant{width:97%}}
#nav-more{display:none}
@media(max-width:780px){
  #nav{grid-template-columns:repeat(5,minmax(0,1fr));max-height:70dvh;bottom:max(8px,var(--safe-bottom));box-shadow:0 6px 26px #0002}
  #nav:not(.open) button[data-view]:nth-child(n+5){display:none}
  #nav-more{display:flex}
  #nav.open #nav-more{grid-column:1/-1;min-height:44px}
  #nav.open{grid-template-columns:repeat(3,minmax(0,1fr))}
  #nav.open button{font-size:13px}
  #nav-more.active{color:var(--accent)}
  .shell{padding-bottom:calc(102px + var(--safe-bottom))}
}
button:focus-visible,textarea:focus-visible,input:focus-visible{outline:3px solid var(--accent);outline-offset:3px}
button:active{transform:scale(.98)}
nav button[aria-current=page]{box-shadow:inset 0 -3px var(--accent);font-weight:800}
@media(max-width:780px){
.shell{padding-top:max(12px,env(safe-area-inset-top),var(--tg-content-safe-area-inset-top,0px))}
nav{padding-bottom:max(8px,env(safe-area-inset-bottom),var(--tg-content-safe-area-inset-bottom,0px))}
nav button{font-size:11px;min-height:52px}
button,.chat-bubble .actions button,.icon-button{min-height:44px;min-width:44px;touch-action:manipulation}
input,select,textarea{font-size:16px}
}
@media(prefers-reduced-motion:reduce){*,*::after,*::before{animation:none!important;transition:none!important}}
</style>
</head><body>
<div class="shell">
<header class="topbar">
  <div class="brand"><div class="brand-mark" aria-hidden="true"></div><div><div class="wordmark">Trendify</div><div id="status" role="status">در حال برقراری نشست امن…</div></div></div>
  <div class="top-actions"><button id="theme" class="icon-button" type="button" aria-label="تغییر پوسته" title="تغییر پوسته">◐</button><button id="refresh" class="icon-button" type="button" aria-label="به‌روزرسانی صفحه" title="به‌روزرسانی صفحه">↻</button></div>
</header>
<div class="layout">
<nav id="nav" aria-label="بخش‌های داشبورد">
<button data-view="home" aria-current="page"><span class="nav-icon" aria-hidden="true">⌂</span>نمای کلی</button>
<button data-view="live"><span class="nav-icon" aria-hidden="true">◉</span>گفتگوی زنده</button>
<button data-view="tasks"><span class="nav-icon" aria-hidden="true">◎</span>وظایف</button>
<button data-view="models"><span class="nav-icon" aria-hidden="true">◇</span>مدل‌ها</button>
<button data-view="memory"><span class="nav-icon" aria-hidden="true">▤</span>حافظه</button>
<button data-view="skills"><span class="nav-icon" aria-hidden="true">✦</span>مهارت‌ها</button>
<button data-view="services"><span class="nav-icon" aria-hidden="true">↗</span>سرویس‌ها</button>
<button data-view="settings"><span class="nav-icon" aria-hidden="true">⚙</span>تنظیمات</button>
<button data-view="audit"><span class="nav-icon" aria-hidden="true">≡</span>گزارش</button>
<button data-view="usage"><span class="nav-icon" aria-hidden="true">▥</span>عملکرد و خطا</button>
<button id="nav-more" type="button" aria-expanded="false" aria-controls="nav"><span class="nav-icon" aria-hidden="true">•••</span>بیشتر</button>
</nav>
<main id="view" tabindex="-1" aria-busy="true"><section class="loading"><div class="spinner"></div>در حال بارگذاری</section></main>
</div>
</div>
<div id="msg" role="status" aria-live="polite" hidden></div>
<script nonce="${nonce}">
"use strict";
const tg=window.Telegram&&window.Telegram.WebApp;
if(tg){tg.ready();tg.expand()}
const init=tg?tg.initData:"";
const $=id=>document.getElementById(id);
const esc=value=>String(value??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const number=value=>new Intl.NumberFormat("fa-IR").format(Number(value)||0);
const unit=value=>number(Math.round(Number(value)||0))+" میلی‌ثانیه";
const titles={live:["گفتگوی زنده","مستقیم با Trendify صحبت کن"],tasks:["وظایف بلندمدت","ثبت و دنبال‌کردن کارهای چندمرحله‌ای"],proactive:["دستیار پیش‌دستانه","زمان‌بندی و مدیریت اعلان‌ها"],experience:["یادگیری از تجربه","آمار واقعی و پیشنهادهای مدل"],home:["نمای کلی","وضعیت ربات و مسیر پاسخ‌گویی"],models:["مدل‌ها","انتخاب دستی، اتصال و آزمایش ارائه‌دهندگان"],memory:["حافظه","جست‌وجو و مدیریت حافظه آموخته‌شده"],skills:["مهارت‌ها","مدیریت دستورالعمل‌ها و توانایی‌های ربات"],services:["سرویس‌ها","اتصال API و مدیریت دسترسی‌ها"],settings:["تنظیمات","شخصیت، نمایش و پشتیبان‌گیری"],audit:["گزارش فعالیت","تاریخچه درخواست‌های ثبت‌شده"],usage:["عملکرد و خطا","پایش درخواست‌ها و سلامت ارائه‌دهندگان"]};
const marks={deepseek:"D",qwen:"Q",groq:"G",bynara:"B"};
const names={deepseek:"DeepSeek",qwen:"Workers AI",groq:"Groq",bynara:"Bynara"};
const sourceNames={vault:"خزانه رمزنگاری",environment:"محیط Worker",binding:"اتصال داخلی",missing:"تنظیم‌نشده"};
let currentView="home",revision=0,memoryQuery="",noticeTimer,themeOverride=null,authenticated=false,actionBusy=false;
const tests={};
try{themeOverride=localStorage.getItem("trendify-theme");if(!["dark","light"].includes(themeOverride))themeOverride=null}catch{}
function setTheme(){
  const theme=themeOverride||(tg?.colorScheme==="light"?"light":tg?.colorScheme==="dark"?"dark":matchMedia("(prefers-color-scheme: light)").matches?"light":"dark");
  document.documentElement.dataset.theme=theme;
  $("theme").textContent=theme==="dark"?"☼":"☾";
  $("theme").setAttribute("aria-label",theme==="dark"?"پوسته روشن":"پوسته تیره");
  try{tg?.setHeaderColor(theme==="dark"?"#0a1020":"#edf2fa");tg?.setBackgroundColor(theme==="dark"?"#0a1020":"#edf2fa")}catch{}
}
setTheme();
try{tg?.onEvent("themeChanged",setTheme)}catch{}
$("theme").addEventListener("click",()=>{themeOverride=document.documentElement.dataset.theme==="dark"?"light":"dark";try{localStorage.setItem("trendify-theme",themeOverride)}catch{}setTheme()});
async function api(path,method="GET",body){
  const headers={"X-Tg-Init":init};
  if(body!==undefined)headers["Content-Type"]="application/json";
  const response=await fetch("/api/dashboard/"+path,{method,headers,cache:"no-store",body:body===undefined?undefined:JSON.stringify(body)});
  const data=await response.json().catch(()=>({error:"پاسخ نامعتبر سرور"}));
  if(!response.ok)throw Error(data.error||"درخواست ناموفق بود");
  return data;
}
function note(message,kind="success"){
  clearTimeout(noticeTimer);const msg=$("msg");msg.textContent=message||"";msg.dataset.kind=kind;msg.hidden=!message;
  if(message)noticeTimer=setTimeout(()=>{msg.hidden=true},kind==="error"?8500:4300);
}
function badge(text,kind=""){return "<span class='badge "+kind+"'>"+esc(text)+"</span>"}
function empty(text){return "<div class='empty'>"+esc(text)+"</div>"}
function head(view){return "<div class='page-head'><div><h1>"+titles[view][0]+"</h1><p>"+titles[view][1]+"</p></div></div>"}
function stat(label,value){return "<section class='stat'><b>"+number(value)+"</b><small>"+esc(label)+"</small></section>"}
function button(action,label,klass="",id="",disabled=false){return "<button type='button' class='"+klass+"' data-action='"+action+"'"+(id?" data-id='"+esc(id)+"'":"")+(disabled?" disabled":"")+">"+esc(label)+"</button>"}
function field(label,id,placeholder="",type="text",value=""){return "<label class='field'>"+esc(label)+"<input id='"+id+"' type='"+type+"' placeholder='"+esc(placeholder)+"' value='"+esc(value)+"'"+(type==="password"?" autocomplete='new-password'":"")+"></label>"}
function area(label,id,value="",placeholder=""){return "<label class='field'>"+esc(label)+"<textarea id='"+id+"' placeholder='"+esc(placeholder)+"'>"+esc(value)+"</textarea></label>"}
function selectField(id,label,options,selected){return "<label class='field'>"+esc(label)+"<select id='"+id+"'>"+options.map(([value,name])=>"<option value='"+esc(value)+"'"+(value===selected?" selected":"")+">"+esc(name)+"</option>").join("")+"</select></label>"}
function toggle(id,label,checked){return "<label class='toggle-row'><span>"+esc(label)+"</span><input type='checkbox' id='"+id+"' "+(checked?"checked":"")+"></label>"}
function listContent(items,render,noItems){return items.length?items.map(render).join(""):empty(noItems)}
function routeList(ids){return ids.length?"<div class='route-list'>"+ids.map(id=>"<span class='route-step'>"+esc(names[id]||id)+"</span>").join("<span class='route-arrow' aria-hidden='true'>←</span>")+"</div>":empty("هیچ مدل فعالی تنظیم نشده است")}
function resultText(result){
  if(!result)return "";
  return "<div class='test-result "+(result.ok?"good":"bad")+"' role='status'>"+esc(result.ok?"✓ اتصال موفق"+(result.provider?" · "+result.provider:"")+(result.fallback?" · پشتیبان":""):"× "+result.text)+" · "+unit(result.ms)+"</div>";
}
function renderModels(r){
  const active=r.items.find(x=>x.id===r.active),preferred=r.items.find(x=>x.id===r.preferred);
  return "<section class='auto-card "+(r.preferred==="auto"?"selected":"")+"'><div><div class='section-head'><h2>مسیریابی خودکار</h2>"+(r.preferred==="auto"?badge("انتخاب‌شده","active"):"")+"</div><p>در حالت خودکار ترتیب ارائه‌دهندگان حفظ می‌شود. انتخاب یک مدل از منوی هر ارائه‌دهنده، همان ارائه‌دهنده و مدل را در اولویت قرار می‌دهد؛ مسیرهای دیگر همچنان پشتیبان می‌مانند.</p></div>"+button("choose-model",r.preferred==="auto"?"فعال است":"بازگشت به خودکار",r.preferred==="auto"?"":"primary","auto",r.preferred==="auto")+"</section>"+
  "<section><div class='section-head'><h2>اولویت پاسخ‌گویی</h2>"+badge(active?"آماده برای درخواست":"بدون مدل آماده",active?"good":"warn")+"</div>"+routeList(r.availableRoute)+"<p class='muted'>"+esc(preferred&&!preferred.ready?"مدل منتخب فعلاً آماده نیست؛ یک مسیر دیگر در اولویت است.":"مدل انتخاب‌شده برای هر ارائه‌دهنده در حافظه تنظیمات ذخیره می‌شود.")+"</p><div class='actions'>"+button("test","تست مسیر فعال","primary")+"</div>"+resultText(tests.active)+"</section>"+
  "<div class='grid'>"+r.items.map(x=>{
    const selected=r.preferred===x.id,first=r.active===x.id;
    const models=Array.isArray(x.models)?x.models:[];
    const options=models.map(m=>[m.id,m.name||m.id]);
    return "<section class='model-card "+(selected?"selected":"")+"'><div class='section-head'><div class='provider-title'><div class='provider-icon' aria-hidden='true'>"+marks[x.id]+"</div><div><h3>"+esc(x.name)+"</h3><small>"+esc(x.role)+" در حالت خودکار</small></div></div>"+badge(x.ready?"آماده":x.enabled?"بدون کلید":"غیرفعال",x.ready?"good":"warn")+"</div>"+
    "<code class='model-id'>"+esc(x.model)+"</code><div class='model-tags'>"+(selected?badge("ارائه‌دهنده منتخب","active"):"")+(first?badge("اولویت اول","active"):"")+badge(x.vision?"متن و تصویر":"متن")+"</div>"+
    selectField("model-select-"+x.id,"مدل این ارائه‌دهنده",options,x.model)+
    "<p class='muted'>"+esc(x.catalogError||("فهرست مدل‌ها: "+number(models.length)+" مدل · برای تازه‌سازی از دکمه زیر استفاده کن."))+"</p>"+
    "<div class='actions'>"+button("choose-model",selected?"ارائه‌دهنده منتخب":"انتخاب ارائه‌دهنده","",x.id,!x.ready||selected)+button("apply-model","استفاده از این مدل","primary",x.id,!x.ready||!options.length)+button("refresh-models","به‌روزرسانی فهرست","",x.id,!x.ready)+button("test-model","آزمایش","",x.id,!x.ready)+"</div>"+
    resultText(tests[x.id])+
    "<details><summary>تنظیمات اتصال</summary><p class='muted'>منبع کلید: "+esc(sourceNames[x.keySource]||x.keySource)+"</p>"+(x.id!=="qwen"?field("کلید API","model-key-"+x.id,"کلید جدید (اختیاری)","password"):"")+toggle("model-enabled-"+x.id,"فعال باشد",x.enabled)+"<div class='actions'>"+button("save-model","ذخیره تنظیمات","primary",x.id)+(x.id!=="qwen"?button("clear-model-key","حذف کلید","danger",x.id,x.keySource!=="vault"):"")+"</div></details></section>";
  }).join("")+"</div>";
}
const jobLabels={queued:"در صف",running:"در حال فکر",paused:"متوقف",done:"تکمیل",failed:"نیازمند ادامه",cancelled:"لغو"};
const kindLabels={chat:"گفتگو",research:"پژوهش",coding:"کدنویسی",planning:"برنامه‌ریزی",analysis:"تحلیل",voice:"صوت",vision:"تصویر"};
let jobTimer=null,pollingJobs=false,recorder=null,micStream=null,micTimer=null,audioURL=null,recordGeneration=0;
function jobButtons(j,live=false){
  const active=["queued","running"].includes(j.status),resumable=["failed","paused"].includes(j.status);
  return "<div class='actions'>"+(active?button("job-pause","توقف موقت","",j.id)+button("job-cancel","لغو","danger",j.id):resumable?button("job-resume","ادامه","primary",j.id)+button("job-cancel","لغو","danger",j.id):"")+(j.status==="done"?(live?button("job-speak","🔊 پخش پاسخ","",j.id):"")+button("job-like",j.rating===1?"✓ مفید":"مفید",j.rating===1?"primary":"",j.id)+button("job-dislike",j.rating===-1?"✓ نامفید":"نامفید",j.rating===-1?"danger":"",j.id):"")+(!active&&!resumable?button("job-delete","حذف","danger",j.id):"")+"</div>";
}
function renderJobList(items,live=false){
  if(live){
    return listContent([...items].reverse(),j=>"<div class='chat-turn'><div class='chat-bubble mine'><small>شما</small><p>"+esc(j.prompt)+"</p></div><div class='chat-bubble assistant'><div class='item-heading'><small>Trendify"+(j.model?" · "+esc(names[j.model]||j.model):"")+"</small>"+badge(jobLabels[j.status]||j.status,j.status==="done"?"good":j.status==="failed"?"warn":"active")+"</div><p>"+esc(j.result||j.error||(j.status==="cancelled"?"لغو شد":j.status==="paused"?"متوقف شده است.":"در حال آماده‌سازی پاسخ…"))+"</p>"+jobButtons(j,true)+"</div></div>","هنوز پیامی در این گفتگو نیست. از متن یا میکروفن شروع کن.");
  }
  return listContent(items,j=>"<div class='item job-card'><div class='item-heading'><h3>"+esc(j.prompt.slice(0,190))+"</h3>"+badge(jobLabels[j.status]||j.status,j.status==="done"?"good":j.status==="failed"?"warn":"active")+"</div><p class='muted'>"+number(j.step)+" از "+number(j.total)+" مرحله · "+esc(new Date(j.created_at).toLocaleString("fa-IR"))+"</p><progress max='"+Math.max(1,j.total)+"' value='"+Math.min(j.step,Math.max(1,j.total))+"'></progress>"+(j.steps.length?"<ol class='job-steps'>"+j.steps.map(s=>"<li><span>"+(s.done?"✓ ":"○ ")+esc(s.title)+"</span>"+(s.output?"<details><summary>نتیجه مرحله</summary><p>"+esc(s.output)+"</p></details>":"")+"</li>").join("")+"</ol>":"<p class='muted'>طرح مراحل هنوز ساخته نشده است.</p>")+(j.error?"<p class='test-result bad'>"+esc(j.error)+"</p>":"")+(j.result?"<details open><summary>نتیجه نهایی</summary><p>"+esc(j.result)+"</p></details>":"")+jobButtons(j)+"</div>","وظیفه‌ای ثبت نشده است.");
}
function renderLive(items){
  const busy=items.some(j=>["queued","running"].includes(j.status));
  return "<section class='live-hero'><div id='live-core' class='orb "+(busy?"thinking":"")+"' aria-hidden='true'><i></i><i></i><i></i><b></b></div><div id='live-state' role='status' aria-live='polite'>"+(busy?"در حال پاسخ‌گویی":"آماده گفتگو")+"</div><p class='muted'>گفتگوی متنی و پیام صوتی با Trendify</p></section><section><div id='live-chat' aria-live='polite'>"+renderJobList(items,true)+"</div><div id='live-audio'></div></section><section class='chat-composer'>"+area("پیام","live-prompt","","درخواستت را بنویس یا ضبط کن…")+toggle("live-web","اجازه جست‌وجوی عمومی وب برای این پیام",false)+"<div class='actions'>"+button("live-send","ارسال پیام","primary")+button("live-record","🎙 ضبط صوت")+"</div><p id='mic-status' class='muted' role='status'>در صورت پشتیبانی مرورگر، حداکثر ۶۰ ثانیه ضبط.</p></section>";
}
function renderTasks(items){
  return "<section><div class='section-head'><h2>وظیفه جدید</h2>"+badge("قابل ادامه","good")+"</div>"+area("هدف وظیفه","job-prompt","","مثلاً یک گزارش مقایسه‌ای چندمرحله‌ای بساز")+toggle("job-web","اجازه جست‌وجوی عمومی وب (عبارت جست‌وجو به سرویس وب ارسال می‌شود)",false)+"<div class='actions'>"+button("job-create","ثبت و شروع","primary")+"</div><p class='muted'>تحلیل، پژوهش و پیش‌نویس در مراحل مستقل؛ تغییر سرویس یا اجرای کد به تأیید جداگانه در تلگرام نیاز دارد.</p></section><div class='grid'><section><h3>دستیار پیش‌دستانه</h3><div class='actions'>"+button("open-proactive","تنظیم اعلان‌ها","primary")+"</div></section><section><h3>یادگیری از تجربه</h3><div class='actions'>"+button("open-experience","گزارش و پیشنهاد مدل","primary")+"</div></section></div><section><h2>وظایف من</h2><div id='task-list'>"+renderJobList(items)+"</div></section>";
}
function renderProactive(r){
  const c=r.config;
  return "<section><div class='section-head'><h2>دستیار پیش‌دستانه</h2>"+badge(c.enabled?"فعال":"خاموش",c.enabled?"good":"warn")+"</div>"+toggle("pro-enabled","فعال‌سازی اعلان‌های پیش‌دستانه",c.enabled)+toggle("pro-morning","برنامه صبحگاهی",c.morning)+field("ساعت برنامه صبح","pro-time","","time",c.morningTime)+toggle("pro-overdue","پیگیری کارهای عقب‌افتاده",c.overdue)+toggle("pro-models","اعلان اختلال یا بازیابی مدل‌ها",c.models)+toggle("pro-projects","پایش خواندنی GitHub و Cloudflare هر ۶ ساعت",c.projects)+toggle("pro-probe","تست مستقل مدل‌ها هر ۶ ساعت (مصرف سهمیه)",c.probe)+field("شروع سکوت","pro-quiet-start","","time",c.quietStart)+field("پایان سکوت","pro-quiet-end","","time",c.quietEnd)+"<p class='muted'>زمان‌ها از منطقه زمانی برنامه‌ریز استفاده می‌کنند. دوره سکوت شامل یادآوری‌های صریح تو نمی‌شود.</p><div class='actions'>"+button("save-proactive","ذخیره تنظیمات","primary")+"</div></section><section><div class='section-head'><h2>آخرین وضعیت پایش</h2>"+button("check-proactive","پایش اکنون","primary")+"</div>"+(r.heartbeat?"<div class='item'><div class='item-heading'><b>اجرای کرون یادآوری (مستقل از مجوز API)</b>"+badge(r.heartbeat.status==="ok"?"فعال":r.heartbeat.status==="stale"?"آخرین اجرا قدیمی است":"هنوز ثبت نشده",r.heartbeat.status==="ok"?"good":"warn")+"</div>"+(r.heartbeat.last?"<small>آخرین اجرا: "+esc(new Date(r.heartbeat.last).toLocaleString("fa-IR"))+"</small>":"")+"</div>":"")+listContent(r.health,x=>"<div class='item'><div class='item-heading'><b>"+esc(x.name)+"</b>"+badge(x.label,x.status==="ok"?"good":"warn")+"</div></div>","هنوز پایش ثبت نشده است.")+"</section><section><h2>تاریخچه اعلان‌ها</h2>"+listContent(r.events,x=>"<div class='item'><div class='item-heading'><b>"+esc(x.kind==="morning"?"برنامه صبح":x.kind==="overdue"?"عقب‌افتاده":"پایش سلامت")+"</b>"+badge(x.sent_at?"ارسال شد":"در انتظار",x.sent_at?"good":"warn")+"</div><small>"+esc(new Date(x.created_at).toLocaleString("fa-IR"))+"</small></div>","اعلانی ثبت نشده.")+"</section>";
}
function renderExperience(r){
  return "<section><h2>مدل مناسب هر نوع کار</h2><p class='muted'>پیشنهاد از نمونه‌های واقعی ۳۰ روز اخیر؛ ترتیب انتخابی مدل‌ها عوض نمی‌شود. نرخ موفقیت فنی تضمین کیفیت پاسخ نیست.</p>"+listContent(r.recommendations,x=>"<div class='item'><div class='item-heading'><h3>"+esc(kindLabels[x.context]||x.context)+" · "+esc(names[x.model]||x.model)+"</h3>"+badge(number(x.success)+"٪ موفق","good")+"</div><p>"+number(x.samples)+" نمونه · میانگین "+unit(x.avg_ms)+" · "+number(x.likes)+" مفید / "+number(x.dislikes)+" نامفید</p><div class='actions'>"+button("open-models","مدیریت مدل‌ها")+"</div></div>","پس از حداقل سه نمونه در هر نوع کار، پیشنهاد نمایش داده می‌شود.")+"</section><section><h2>تجربه ابزار و مدل</h2>"+listContent(r.items,x=>"<div class='item'><div class='item-heading'><b>"+esc(names[x.subject]||x.subject)+" · "+esc(kindLabels[x.context]||x.context)+"</b>"+badge(number(x.success)+"٪",x.success>=70?"good":"warn")+"</div><p>"+number(x.ok)+" موفق · "+number(x.fail)+" ناموفق · "+unit(x.avg_ms)+"</p><progress max='"+Math.max(1,x.total)+"' value='"+Math.max(0,x.ok)+"'></progress></div>","با استفاده از ایجنت، آمار بدون ذخیره متن درخواست جمع‌آوری می‌شود.")+"</section>";
}
function stopLiveRecording(){
  recordGeneration++;
  clearTimeout(micTimer);
  if(recorder&&recorder.state!=="inactive"){try{recorder.stop()}catch{}}
  if(micStream){micStream.getTracks().forEach(t=>t.stop());micStream=null}
  recorder=null;
}
function teardownConversation(){
  clearTimeout(jobTimer);jobTimer=null;stopLiveRecording();
  if(audioURL){URL.revokeObjectURL(audioURL);audioURL=null}
}
async function pollJobView(view,ticket){
  if(currentView!==view||ticket!==revision)return;
  if(pollingJobs){jobTimer=setTimeout(()=>pollJobView(view,ticket),1200);return}
  pollingJobs=true;
  try{
    const r=await api("jobs?kind="+(view==="live"?"chat":"task"));
    if(currentView!==view||ticket!==revision)return;
    const target=$(view==="live"?"live-chat":"task-list");
    if(target){
      const html=renderJobList(r.items,view==="live");
      if(target.dataset.render!==html){target.innerHTML=html;target.dataset.render=html}
    }
    if(view==="live"){
      const busy=r.items.some(j=>["queued","running"].includes(j.status));
      $("live-core").className="orb"+(busy?" thinking":"");
      $("live-state").textContent=busy?"در حال پاسخ‌گویی":"آماده گفتگو";
    }
    const next=r.items.find(j=>j.status==="queued"&&j.next_run<=Date.now());
    if(next&&!actionBusy)await api("jobs/"+next.id+"/advance","POST",{});
  }catch(error){if(currentView===view&&ticket===revision)$("live-state")&&view==="live"&&($("live-state").textContent="ارتباط قطع شد؛ دوباره تلاش می‌کنم.")}
  finally{pollingJobs=false;if(currentView===view&&ticket===revision)jobTimer=setTimeout(()=>pollJobView(view,ticket),2500);}
}
async function startOrStopRecording(){
  const status=$("mic-status");
  if(recorder&&recorder.state==="recording"){recorder.stop();return}
  if(!navigator.mediaDevices?.getUserMedia||typeof MediaRecorder==="undefined")throw Error("میکروفن در این نسخه تلگرام پشتیبانی نمی‌شود؛ از ربات پیام صوتی بفرست.");
  if(!confirm("صوت ضبط‌شده برای تبدیل به متن به Workers AI ارسال می‌شود؛ متن را قبل از ارسال می‌توانی بررسی کنی."))return;
  const generation=++recordGeneration;
  const stream=await navigator.mediaDevices.getUserMedia({audio:true});
  if(currentView!=="live"||generation!==recordGeneration){stream.getTracks().forEach(t=>t.stop());return}
  micStream=stream;const chunks=[];
  const type=["audio/webm;codecs=opus","audio/mp4","audio/webm","audio/ogg;codecs=opus"].find(t=>MediaRecorder.isTypeSupported(t));
  let rec;try{rec=new MediaRecorder(micStream,type?{mimeType:type}:undefined)}catch(e){stopLiveRecording();throw e}recorder=rec;
  rec.ondataavailable=e=>{if(e.data.size)chunks.push(e.data)};
  rec.onerror=()=>{if(recorder===rec)stopLiveRecording();if(currentView==="live"&&generation===recordGeneration)$("mic-status").textContent="ضبط ناموفق بود."};
  rec.onstop=async()=>{
    if(recorder===rec){clearTimeout(micTimer);recorder=null}if(micStream===stream)micStream=null;stream.getTracks().forEach(t=>t.stop());
    if(currentView!=="live"||generation!==recordGeneration)return;
    const blob=new Blob(chunks,{type:rec.mimeType||"audio/webm"});
    if(blob.size<4||blob.size>5000000){$("mic-status").textContent="حجم یا مدت ضبط نامعتبر است.";return}
    $("mic-status").textContent="در حال تبدیل گفتار به متن…";
    try{
      const res=await fetch("/api/dashboard/live/audio",{method:"POST",headers:{"X-Tg-Init":init,"Content-Type":"application/octet-stream"},body:blob});
      const data=await res.json();if(!res.ok||!data.text)throw Error(data.error||"تبدیل صوت ناموفق");
      if(currentView==="live"&&generation===recordGeneration){$("live-prompt").value=data.text;$("mic-status").textContent="متن آماده است؛ بررسی و ارسال کن."}
    }catch(e){if(currentView==="live"&&generation===recordGeneration)$("mic-status").textContent=e.message}
  };
  rec.start(1000);
  status.textContent="● ضبط فعال است — برای پایان دوباره روی ضبط صوت بزن.";
  micTimer=setTimeout(()=>{if(rec.state==="recording")rec.stop()},60000);
}
async function speakLive(id){
  const res=await fetch("/api/dashboard/live/speak",{method:"POST",headers:{"X-Tg-Init":init,"Content-Type":"application/json"},body:JSON.stringify({id})});
  if(!res.ok){const data=await res.json().catch(()=>({}));throw Error(data.error||"ساخت صوت ناموفق")}
  const blob=await res.blob();if(currentView!=="live")return;
  if(audioURL)URL.revokeObjectURL(audioURL);
  audioURL=URL.createObjectURL(blob);
  const audio=document.createElement("audio");audio.controls=true;audio.src=audioURL;
  const target=$("live-audio");target.replaceChildren(audio);
  await audio.play().catch(()=>{});
}

async function go(view,{scroll=true}={}){
  if(!titles[view])return;
  teardownConversation();
  moreMenu(false);
  $("nav-more").classList?.toggle("active",!["home","live","tasks","models"].includes(view));
  try{if(view==="home")tg?.BackButton?.hide();else tg?.BackButton?.show()}catch{}
  const ticket=++revision;currentView=view;
  document.querySelectorAll("#nav button[data-view]").forEach(b=>{if(b.dataset.view===view||b.dataset.view==="tasks"&&["proactive","experience"].includes(view))b.setAttribute("aria-current","page");else b.removeAttribute("aria-current")});
  $("view").setAttribute("aria-busy","true");
  $("view").innerHTML=head(view)+"<section class='loading'><span class='spinner' aria-hidden='true'></span>در حال دریافت اطلاعات…</section>";
  if(scroll)window.scrollTo({top:0,behavior:"instant"});
  try{
    let r,html="";
    if(view==="live"){r=await api("jobs?kind=chat");html=renderLive(r.items)}
    else if(view==="tasks"){r=await api("jobs?kind=task");html=renderTasks(r.items)}
    else if(view==="proactive"){r=await api("proactive");html=renderProactive(r)}
    else if(view==="experience"){r=await api("experience");html=renderExperience(r)}
    else if(view==="models"){await api("models/catalog");r=await api("models");html=renderModels(r)}
    else if(view==="home"){
      r=await api("state");
      html="<section class='hero'><div class='section-head'><h2>مدل در اولویت</h2>"+badge(r.preferred==="auto"?"خودکار":"انتخاب دستی","active")+"</div><div class='hero-model' dir='ltr'>"+esc(r.provider)+"</div><code>"+esc(r.model)+"</code><div class='model-tags'>"+badge(number(r.availableModels)+" مسیر آماده",r.availableModels?"good":"warn")+"</div><p class='muted'>پشتیبان‌ها: "+esc(r.fallbacks)+"</p><div class='actions'>"+button("open-models","تغییر مدل","primary")+button("test","تست پاسخ‌گویی")+"</div>"+resultText(tests.active)+"</section>"+
      "<div class='stats'>"+stat("پیام‌ها",r.messages)+stat("حافظه",r.memories)+stat("مهارت",r.skills)+stat("سرویس متصل",r.services)+"</div>"+
      "<section><div class='section-head'><h2>وضعیت قابلیت‌ها</h2>"+button("backup","بکاپ فوری")+"</div><div class='feature-list'>"+Object.entries(r.features||{}).filter(([k])=>!["نقش‌های کمکی DeepSeek","حافظه مستقل تیم تخصصی","پیشنهاد تغییر کد با تأیید PR","اتوماسیون زمان‌بندی‌شده"].includes(k)).map(([k,v])=>"<div class='feature'><span>"+esc(k)+"</span><span class='feature-state "+(v?"good":"")+"'>"+(v?"فعال":"آماده نیست")+"</span></div>").join("")+"</div></section>";
    }else if(view==="memory"){
      const results=await Promise.all([api("memories?q="+encodeURIComponent(memoryQuery)),api("memory/stats"),memoryQuery?api("memory/search?q="+encodeURIComponent(memoryQuery)):Promise.resolve(null)]);r=results[0];const stats=results[1],search=results[2];
      html="<section><div class='section-head'><h2>حافظه هوشمند</h2>"+badge(stats.semanticEnabled?"معنایی فعال":"جست‌وجوی محلی",stats.semanticEnabled?"good":"")+"</div><div class='stats'>"+stat("حافظه پایدار",stats.facts)+stat("پیام اخیر",stats.messages)+stat("گزیده آرشیوی",stats.archives)+stat("نمایه‌شده",stats.indexed)+"</div><div class='actions'>"+button("toggle-semantic",stats.semanticEnabled?"غیرفعال‌سازی معنایی":"فعال‌سازی معنایی","",stats.semanticEnabled?"off":"on")+"</div><p class='muted'>"+(stats.semanticEnabled?"نمایه‌سازی با Workers AI؛ غیرفعال کردن، بردارهای ذخیره‌شده را پاک می‌کند.":"برای یافتن موارد بر اساس مفهوم، می‌توانی پردازش معنایی در Workers AI را فعال کنی.")+"</p>"+field("جست‌وجوی هوشمند","memory-search","مثلاً پروژه‌ای که هفته قبل درباره‌اش صحبت کردیم","text",memoryQuery)+"<div class='actions'>"+button("search-memory","جست‌وجوی مرتبط","primary")+(memoryQuery?button("clear-memory-search","نمایش همه"):"")+"</div>"+(search?"<p class='muted'>"+(search.semantic?"جست‌وجوی معنایی + متنی":"جست‌وجوی متنی")+"</p>"+listContent(search.items,x=>"<div class='item'><div class='item-heading'>"+badge(x.kind==="memory"?"حافظه #"+x.id:x.kind==="archive"?"گزیده آرشیوی":"گفتگوی قبلی",x.kind==="memory"?"active":"")+(x.created_at?"<small>"+esc(new Date(x.created_at).toLocaleDateString("fa-IR"))+"</small>":"")+"</div><p>"+esc(x.content)+"</p>"+(x.kind==="archive"?"<div class='actions'>"+button("delete-archive","حذف گزیده","danger",x.id)+"</div>":"")+"</div>","مورد مرتبطی پیدا نشد."):"<p class='muted'>حافظه‌ها و گفتگوهای قبلی را جست‌وجو کن.</p>")+"</section><section><h2>افزودن حافظه</h2>"+area("محتوا","new-memory","","متن یا نکته‌ای که ربات به خاطر بسپارد")+field("دسته‌بندی","new-memory-category","پروژه، ترجیح، کار")+"<div class='actions'>"+button("add-memory","افزودن حافظه","primary")+"</div></section><section><h2>حافظه‌های ثبت‌شده</h2>"+listContent(r.items,x=>"<div class='item'><label class='field'>محتوا<textarea class='mem-content'>"+esc(x.content)+"</textarea></label><label class='field'>دسته‌بندی<input class='mem-category' value='"+esc(x.category||"general")+"'></label><div class='actions'>"+button("edit-memory","ذخیره ویرایش","primary",x.id)+button("delete-memory","حذف","danger",x.id)+"</div></div>","حافظه‌ای پیدا نشد.")+"</section>";
    }else if(view==="skills"){
      r=await api("skills");
      html="<section><h2>مهارت جدید</h2>"+field("نام","skill-name","نام مهارت")+area("دستورالعمل","skill-instructions","","نحوه انجام مهارت")+"<div class='actions'>"+button("add-skill","ذخیره مهارت","primary")+"</div></section><section><h2>مهارت‌های موجود</h2>"+listContent(r.items,x=>"<div class='item'><div class='item-heading'><h3>"+esc(x.name)+"</h3>"+badge(x.enabled?"فعال":"غیرفعال",x.enabled?"good":"warn")+"</div><p>"+esc(x.instructions)+"</p><div class='actions'>"+button("toggle-skill",x.enabled?"غیرفعال‌سازی":"فعال‌سازی","",encodeURIComponent(x.name))+button("delete-skill","حذف","danger",encodeURIComponent(x.name))+"</div></div>","مهارتی ثبت نشده است.")+"</section>";
    }else if(view==="services"){
      r=await api("services");
      html="<section><h2>اتصال سرویس</h2>"+field("نام سرویس","service-name","example")+field("آدرس API","service-base","https://api.example.com","url")+field("توکن سرویس","service-token","توکن","password")+"<p class='muted'>توکن‌ها رمزنگاری می‌شوند و در فهرست نمایش داده نمی‌شوند.</p><div class='actions'>"+button("add-service","اتصال سرویس","primary")+"</div></section><section><h2>سرویس‌های متصل</h2>"+listContent(r.items,x=>"<div class='item'><div class='item-heading'><h3>"+esc(x.name)+"</h3>"+badge("متصل","good")+"</div><code>"+esc(x.base_url)+"</code><div class='actions'>"+button("delete-service","قطع اتصال","danger",encodeURIComponent(x.name))+"</div></div>","سرویسی متصل نیست.")+"</section>";
    }else if(view==="settings"){
      const results=await Promise.all([api("settings"),api("personas"),api("voice")]);r=results[0];const personas=results[1],voice=results[2];
      html="<section><div class='section-head'><h2>گفتگوی صوتی فارسی</h2>"+badge(voice.sttReady?"دریافت صوت آماده":"دریافت صوت تنظیم‌نشده",voice.sttReady?"good":"warn")+"</div><p class='muted'>پیام صوتی تلگرام به متن تبدیل می‌شود؛ پاسخ متنی همیشه ارسال خواهد شد. برای صدای طبیعی یکی از سرویس‌های زیر را با کلید خودت متصل کن.</p>"+selectField("voice-provider","سرویس پاسخ صوتی",[["none","فقط پاسخ متنی"],["azure","Azure Speech"],["elevenlabs","ElevenLabs"]],voice.provider)+selectField("voice-language","زبان تشخیص صوت",[["fa","فارسی"],["auto","تشخیص خودکار"]],voice.language)+toggle("voice-enabled","پاسخ صوتی به پیام صوتی",voice.enabled)+badge(voice.enabled&&voice.ready?"آماده برای پاسخ صوتی":"پاسخ صوتی تنظیم‌نشده",voice.enabled&&voice.ready?"good":"warn")+
      "<details "+(voice.provider==="azure"?"open":"")+"><summary>تنظیمات Azure Speech</summary><p class='muted'>کلید: "+(voice.azureConfigured?"تنظیم شده":"تنظیم نشده")+"</p>"+field("Region","voice-region","eastus","text",voice.azureRegion)+selectField("voice-azure-name","صدای فارسی",[["fa-IR-FaridNeural","فرید · مرد"],["fa-IR-DilaraNeural","دیلارا · زن"]],voice.azureVoice)+field("کلید Azure","voice-azure-key","کلید جدید (اختیاری)","password")+(voice.azureVault?"<div class='actions'>"+button("clear-voice-key","حذف کلید Azure","danger","azure")+"</div>":"")+"</details>"+
      "<details "+(voice.provider==="elevenlabs"?"open":"")+"><summary>تنظیمات ElevenLabs</summary><p class='muted'>کلید: "+(voice.elevenConfigured?"تنظیم شده":"تنظیم نشده")+"</p>"+field("Voice ID","voice-eleven-name","شناسه صدا","text",voice.elevenVoice)+field("کلید ElevenLabs","voice-eleven-key","کلید جدید (اختیاری)","password")+(voice.elevenVault?"<div class='actions'>"+button("clear-voice-key","حذف کلید ElevenLabs","danger","elevenlabs")+"</div>":"")+"</details><div class='actions'>"+button("save-voice","ذخیره تنظیمات صوت","primary")+button("test-voice","تست و ارسال صوت به تلگرام","","",!voice.ready)+"</div><p class='muted'>ساخت صدا از سهمیه سرویس انتخابی استفاده می‌کند. کلیدها رمزنگاری می‌شوند.</p></section><section><h2>شخصیت فعال</h2>"+area("دستورالعمل شخصیت","persona",r.persona,"شخصیت ربات")+"<div class='actions'>"+button("save-persona","ذخیره شخصیت","primary")+button("reset-persona","بازنشانی")+"</div></section><section><h2>پروفایل‌های شخصیت</h2>"+field("نام پروفایل","persona-profile-name","نام")+area("دستورالعمل","persona-profile-text","","شخصیت موردنظر")+toggle("persona-profile-activate","فعال‌سازی پس از ذخیره",true)+"<div class='actions'>"+button("save-persona-profile","ذخیره پروفایل","primary")+"</div>"+listContent(personas.items,x=>"<div class='item'><div class='item-heading'><h3>"+esc(x.name)+"</h3>"+(personas.active===x.name?badge("فعال","good"):"")+"</div><p>"+esc(x.persona.slice(0,180))+"</p><div class='actions'>"+button("activate-persona","فعال‌سازی","",encodeURIComponent(x.name),personas.active===x.name)+button("delete-persona","حذف","danger",encodeURIComponent(x.name))+"</div></div>","پروفایلی ثبت نشده است.")+"</section><section><h2>نمایش در تلگرام</h2>"+toggle("show-model","نمایش نام مدل",r.showModel)+toggle("show-learning","نمایش یادگیری",r.showLearning)+"<div class='actions'>"+button("save-flags","ذخیره تنظیمات","primary")+"</div></section><section><h2>پشتیبان‌گیری</h2><div class='actions'>"+button("backup","بکاپ GitHub","primary")+button("restore","بازیابی بکاپ","danger")+"</div></section>";
    }else if(view==="audit"){
      r=await api("audit");
      html="<section><h2>آخرین فعالیت‌ها</h2>"+listContent(r.items,x=>"<div class='item'><div class='item-heading'><h3>"+esc(x.service)+" · "+esc(x.method)+"</h3>"+badge("HTTP "+x.status,x.status>=400?"bad":"good")+"</div><code>"+esc(x.url)+"</code>"+(x.ts?"<p class='muted'>"+esc(new Date(x.ts).toLocaleString("fa-IR"))+"</p>":"")+"</div>","فعالیتی ثبت نشده است.")+"</section>";
    }else if(view==="usage"){
      r=await api("usage");const rate=r.totals.requests?Math.round(100*r.totals.ok/r.totals.requests):0;
      html="<div class='stats'>"+stat("درخواست (۱۴ روز)",r.totals.requests)+stat("موفق",r.totals.ok)+stat("خطا",r.totals.fail)+stat("درصد موفق",rate)+"</div><section><div class='section-head'><h2>نرخ موفقیت</h2><strong>"+number(rate)+"٪</strong></div><progress value='"+rate+"' max='100' aria-label='درصد موفقیت'></progress><p class='muted'>میانگین زمان: "+unit(r.totals.requests?r.totals.ms_total/r.totals.requests:0)+"</p></section><section><h2>عملکرد ارائه‌دهندگان</h2>"+listContent(r.providers,p=>"<div class='item'><div class='item-heading'><h3>"+esc(p.provider)+"</h3>"+badge(number(p.fail)+" ناموفق",p.fail?"warn":"good")+"</div><p>"+number(p.requests)+" تلاش · "+number(p.ok)+" موفق</p><progress max='"+Math.max(1,Number(p.requests)||0)+"' value='"+Math.max(0,Number(p.ok)||0)+"' aria-label='تلاش‌های موفق'></progress><small>میانگین: "+unit(p.requests?p.ms_total/p.requests:0)+" · بیشینه: "+unit(p.ms_max)+"</small></div>","هنوز درخواستی ثبت نشده است.")+"</section><section><h2>خطاهای ارائه‌دهندگان</h2>"+listContent(r.providerErrors,e=>"<div class='item'><div class='item-heading'><strong>"+esc(e.provider)+"</strong>"+badge(number(e.count),"warn")+"</div><code>"+esc(e.error_code||"unknown")+"</code></div>","خطایی ثبت نشده است.")+"</section><section><h2>جزئیات روزانه</h2>"+listContent(r.items,x=>"<div class='item'><h3>"+esc(x.day)+" · "+esc(x.model)+"</h3><p>"+number(x.requests)+" درخواست · "+number(x.ok)+" موفق · "+number(x.fail)+" ناموفق</p><small>میانگین: "+unit(x.requests?x.ms_total/x.requests:0)+" · بیشینه: "+unit(x.ms_max)+"</small></div>","آماری ثبت نشده است.")+"</section>";
    }
    if(ticket!==revision)return;
    $("view").innerHTML=head(view)+(html||"<section>"+empty("داده‌ای برای نمایش نیست.")+"</section>");
    if(["live","tasks"].includes(view))jobTimer=setTimeout(()=>pollJobView(view,ticket),1500);
  }catch(error){
    if(ticket!==revision)return;
    $("view").innerHTML=head(view)+"<section><h2>دریافت اطلاعات ناموفق بود</h2><p class='muted'>"+esc(error.message)+"</p>"+button("retry","تلاش دوباره","primary")+"</section>";
    note(error.message,"error");
  }finally{if(ticket===revision)$("view").setAttribute("aria-busy","false")}
}
async function reload(view){if(currentView===view)await go(view,{scroll:false})}
function done(message){note(message);try{tg?.HapticFeedback?.notificationOccurred("success")}catch{}}
async function act(action,btn){
  if(actionBusy){note("درخواست قبلی هنوز در حال انجام است.","");return;}
  const origin=currentView,id=btn?.dataset.id;
  const oldLabel=btn?.textContent;
  actionBusy=true;
  try{
    if(btn){btn.disabled=true;btn.textContent="در حال انجام…"}
    if(action==="open-proactive"){await go("proactive");return}
    if(action==="open-experience"){await go("experience");return}
    if(action==="live-send"||action==="job-create"){
      const live=action==="live-send",input=$(live?"live-prompt":"job-prompt"),web=$(live?"live-web":"job-web").checked;
      if(!input.value.trim())throw Error("متن درخواست را وارد کن.");
      const prompt=input.value,id=crypto.randomUUID();
      if(web&&!confirm("عبارت‌های جست‌وجوی عمومی به سرویس جست‌وجوی وب ارسال می‌شوند. ادامه؟"))return;
      await api("jobs","POST",{id,kind:live?"chat":"task",prompt,web});
      input.value="";const data=await api("jobs?kind="+(live?"chat":"task"));
      const target=$(live?"live-chat":"task-list");if(target){target.innerHTML=renderJobList(data.items,live);if(live){$("live-core").className="orb thinking";$("live-state").textContent="در حال پاسخ‌گویی"}}
      done(live?"پیام ارسال شد":"وظیفه ثبت شد");return;
    }
    if(action==="live-record"){await startOrStopRecording();return}
    if(action==="job-speak"){await speakLive(id);return}
    if(["job-pause","job-resume","job-cancel","job-like","job-dislike","job-delete"].includes(action)){
      if(["job-cancel","job-delete"].includes(action)&&!confirm(action==="job-delete"?(origin==="live"?"رکورد این گفتگو حذف شود؟ برای پاک کردن تاریخچه مشترک از /reset استفاده کن.":"این رکورد حذف شود؟"):"وظیفه لغو شود؟"))return;
      const mapped={"job-pause":"pause","job-resume":"resume","job-cancel":"cancel","job-like":"rate","job-dislike":"rate","job-delete":"delete"};
      await api("jobs/"+id+"/"+mapped[action],"POST",action==="job-like"?{rating:1}:action==="job-dislike"?{rating:-1}:{});
      await reload(origin);done("وضعیت به‌روزرسانی شد");return;
    }
    if(action==="check-proactive"){const r=await api("proactive/check","POST",{});await reload("proactive");done(r.checked?"پایش خواندنی انجام شد":"پایش همین دقیقه انجام شده است");return;}
    if(action==="save-proactive"){await api("proactive","POST",{enabled:$("pro-enabled").checked,morning:$("pro-morning").checked,overdue:$("pro-overdue").checked,models:$("pro-models").checked,projects:$("pro-projects").checked,probe:$("pro-probe").checked,morningTime:$("pro-time").value,quietStart:$("pro-quiet-start").value,quietEnd:$("pro-quiet-end").value});await reload("proactive");done("تنظیم اعلان‌ها ذخیره شد");return;}
    if(action==="open-models"){await go("models");return}
    if(action==="retry"){await go(origin);return}
    if(action==="choose-model"){await api("models/preference","POST",{provider:id});delete tests.active;await reload("models");done(id==="auto"?"حالت خودکار فعال شد":"اولویت ارائه‌دهنده تغییر کرد")}
    else if(action==="apply-model"){const selected=$("model-select-"+id)?.value;if(!selected)throw Error("ابتدا یک مدل انتخاب کن.");await api("models/selection","POST",{provider:id,model:selected});delete tests.active;delete tests[id];await reload("models");done("مدل "+selected+" برای "+(names[id]||id)+" فعال شد")}
    else if(action==="refresh-models"){const result=await api("models/catalog/refresh","POST",{provider:id});await reload("models");note(result.ok?"فهرست "+(names[id]||id)+" به‌روزرسانی شد":result.error||"دریافت فهرست مدل‌ها ناموفق بود",result.ok?"success":"error")}
    else if(action==="test-model"){const result=await api("models/test","POST",{provider:id});tests[id]=result;await reload("models");note(result.ok?"اتصال موفق · "+unit(result.ms):result.text,result.ok?"success":"error")}
    else if(action==="test"){const result=await api("test","POST",{});tests.active=result.ok?{...result,text:""}:result;await reload(origin);note(result.ok?"پاسخ از "+(result.provider||result.model)+" · "+unit(result.ms)+(result.fallback?" · پشتیبان":""):result.text,result.ok?"success":"error")}
    else if(action==="add-memory"){await api("memories","POST",{content:$("new-memory").value,category:$("new-memory-category").value});await reload("memory");done("حافظه افزوده شد")}
    else if(action==="search-memory"){memoryQuery=$("memory-search").value;await go("memory",{scroll:false})}
    else if(action==="clear-memory-search"){memoryQuery="";await go("memory",{scroll:false})}
    else if(action==="toggle-semantic"){const enabled=id==="on";if(!confirm(enabled?"اجازه می‌دهی گزیده‌های پاک‌سازی‌شدهٔ گفتگوهای قبلی، ورودی جست‌وجو و حافظه‌ها برای نمایه‌سازی به BGE-M3 در Workers AI همین حساب Cloudflare ارسال شوند؟ این کار از سهمیه AI استفاده می‌کند.":"نمایه‌سازی معنایی متوقف و بردارهای ذخیره‌شده حذف شوند؟ حافظه‌ها و گفتگوهای اصلی باقی می‌مانند."))return;await api("memory/semantic","POST",{enabled,confirm:true});await reload("memory");done(enabled?"نمایه‌سازی معنایی فعال شد":"نمایه معنایی پاک شد")}
    else if(action==="delete-archive"){if(!confirm("این گزیده آرشیوی حذف شود؟"))return;await api("memory/archive/"+id,"DELETE");await reload("memory");done("گزیده حذف شد")}
    else if(action==="save-voice"){const azureKey=$("voice-azure-key").value,elevenKey=$("voice-eleven-key").value;await api("voice","POST",{provider:$("voice-provider").value,language:$("voice-language").value,enabled:$("voice-enabled").checked,azureRegion:$("voice-region").value.trim(),azureVoice:$("voice-azure-name").value,elevenVoice:$("voice-eleven-name").value.trim(),...(azureKey?{azureKey}:{}),...(elevenKey?{elevenKey}:{})});await reload("settings");done("تنظیمات صوت ذخیره شد")}
    else if(action==="clear-voice-key"){if(!confirm("کلید رمزنگاری‌شده حذف شود؟"))return;await api("voice","POST",id==="azure"?{clearAzureKey:true}:{clearElevenKey:true});await reload("settings");done("کلید حذف شد")}
    else if(action==="test-voice"){const res=await api("voice/test","POST",{});note(res.ok?"صوت آزمایشی به تلگرام ارسال شد":res.error,res.ok?"success":"error")}
    else if(action==="edit-memory"){const item=btn.closest(".item");await api("memories/"+id,"POST",{content:item.querySelector(".mem-content").value,category:item.querySelector(".mem-category").value});done("حافظه ویرایش شد")}
    else if(action==="delete-memory"){if(!confirm("این حافظه حذف شود؟"))return;await api("memories/"+id,"DELETE");await reload("memory");done("حافظه حذف شد")}
    else if(action==="add-skill"){await api("skills","POST",{name:$("skill-name").value,instructions:$("skill-instructions").value});await reload("skills");done("مهارت ذخیره شد")}
    else if(action==="toggle-skill"){await api("skills/"+id+"/toggle","POST",{});await reload("skills");done("وضعیت مهارت تغییر کرد")}
    else if(action==="delete-skill"){if(!confirm("این مهارت حذف شود؟"))return;await api("skills/"+id,"DELETE");await reload("skills");done("مهارت حذف شد")}
    else if(action==="add-service"){await api("services","POST",{name:$("service-name").value,base:$("service-base").value,token:$("service-token").value});await reload("services");done("سرویس متصل شد")}
    else if(action==="delete-service"){if(!confirm("اتصال سرویس قطع شود؟"))return;await api("services/"+id,"DELETE");await reload("services");done("اتصال قطع شد")}
    else if(action==="save-persona"){await api("persona","POST",{persona:$("persona").value});done("شخصیت ذخیره شد")}
    else if(action==="save-persona-profile"){await api("personas","POST",{name:$("persona-profile-name").value,persona:$("persona-profile-text").value,activate:$("persona-profile-activate").checked});await reload("settings");done("پروفایل ذخیره شد")}
    else if(action==="activate-persona"){await api("personas/active","POST",{name:decodeURIComponent(id)});await reload("settings");done("شخصیت فعال شد")}
    else if(action==="delete-persona"){if(!confirm("این پروفایل حذف شود؟"))return;await api("personas/"+id,"DELETE");await reload("settings");done("پروفایل حذف شد")}
    else if(action==="reset-persona"){if(!confirm("شخصیت به حالت پیش‌فرض بازگردد؟"))return;await api("persona","POST",{persona:""});await reload("settings");done("شخصیت بازنشانی شد")}
    else if(action==="save-flags"){await api("settings","POST",{showModel:$("show-model").checked,showLearning:$("show-learning").checked});done("تنظیمات ذخیره شد")}
    else if(action==="backup"){await api("backup","POST",{});done("بکاپ انجام شد")}
    else if(action==="restore"){if(!confirm("بازیابی ممکن است حافظه و مهارت‌های فعلی را جایگزین کند. ادامه می‌دهی؟"))return;const result=await api("restore","POST",{});await reload(origin);done("بازیابی انجام شد: "+number(result.result?.memories)+" حافظه و "+number(result.result?.skills)+" مهارت")}
    else if(action==="save-model"){const key=$("model-key-"+id);await api("models/"+id,"POST",{enabled:$("model-enabled-"+id).checked,...(key&&key.value?{key:key.value}:{})});delete tests[id];delete tests.active;await reload("models");done("تنظیمات اتصال ذخیره شد")}
    else if(action==="clear-model-key"){if(!confirm("کلید رمزنگاری‌شده حذف شود؟ کلید محیطی در صورت وجود دوباره استفاده می‌شود."))return;await api("models/"+id,"POST",{clear_key:true,enabled:$("model-enabled-"+id).checked});delete tests[id];delete tests.active;await reload("models");done("کلید رمزنگاری‌شده حذف شد")}
  }catch(error){note(error.message,"error")}
  finally{actionBusy=false;if(btn&&btn.isConnected){btn.disabled=false;btn.textContent=oldLabel}}
}
function moreMenu(open){
  $("nav").classList?.toggle("open",open);
  $("nav-more").setAttribute("aria-expanded",String(open));
  if($("nav-more").lastChild)$("nav-more").lastChild.textContent=open?"بستن":"بیشتر";
}
$("nav-more").addEventListener("click",()=>moreMenu(!$("nav").classList.contains("open")));
document.addEventListener?.("keydown",event=>{if(event.key==="Escape")moreMenu(false)});
try{tg?.BackButton?.onClick(()=>{if($("nav").classList.contains("open"))moreMenu(false);else if(authenticated)go("home")})}catch{}
$("nav").addEventListener("click",event=>{
 if(event.target.closest("button[data-view]"))moreMenu(false);
 try{tg?.HapticFeedback?.selectionChanged()}catch{}
});
$("nav").addEventListener("click",event=>{const b=event.target.closest("button[data-view]");if(b&&authenticated&&b.dataset.view!==currentView)go(b.dataset.view)});
$("view").addEventListener("click",event=>{const b=event.target.closest("button[data-action]");if(b&&!b.disabled)act(b.dataset.action,b)});
$("view").addEventListener("keydown",event=>{if(event.key==="Enter"&&event.target.id==="memory-search"){event.preventDefault();const b=$("view").querySelector("[data-action='search-memory']");if(b)act("search-memory",b)}});
$("refresh").addEventListener("click",()=>{if(authenticated&&!actionBusy)go(currentView,{scroll:false})});
(async()=>{try{
  if(!init)throw Error("نشست تلگرام در دسترس نیست");
  const state=await api("state");authenticated=true;$("status").textContent="نشست امن · "+state.owner;await go("home");
}catch(error){$("status").textContent="نشست تأیید نشد";$("view").setAttribute("aria-busy","false");$("view").innerHTML="<section><h1>ورود از طریق تلگرام</h1><p class='muted'>مینی‌اپ را از داخل ربات با دستور /dashboard باز کن.</p><p class='muted'>"+esc(error.message)+"</p></section>";$("refresh").disabled=true;document.querySelectorAll("#nav button").forEach(b=>b.disabled=true)}})();
</script></body></html>`;
  return new Response(html,{headers:{
    "Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store",
    "X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer",
    "Content-Security-Policy":"default-src 'none'; script-src 'nonce-"+nonce+"' https://telegram.org; style-src 'nonce-"+nonce+"'; connect-src 'self'; media-src 'self' blob:; base-uri 'none'; form-action 'none'; frame-ancestors https://web.telegram.org https://*.telegram.org https://telegram.org"
  }});
}

const plannerLocalFormatters=new Map();
function automationLocalParts(date, timezone) {
  const key=timezone||"UTC";let fmt=plannerLocalFormatters.get(key);
  if(!fmt){fmt=new Intl.DateTimeFormat("en-US",{timeZone:key,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23",weekday:"short"});if(plannerLocalFormatters.size>=16)plannerLocalFormatters.clear();plannerLocalFormatters.set(key,fmt)}
  const parts=fmt.formatToParts(date);
  const v = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  const weekdays = { Sun:0, Mon:1, Tue:2, Wed:3, Thu:4, Fri:5, Sat:6 };
  return {year:+v.year,month:+v.month,day:+v.day,hour:+v.hour,minute:+v.minute,weekday:weekdays[v.weekday]};
}

function automationLocalToUtc(y,m,d,h,min,timezone) {
  const target=Date.UTC(y,m-1,d,h,min,0);
  const offsets=new Set();
  for(const hours of [-36,-24,-12,0,12,24,36]){
    const instant=target+hours*3600000;
    const p=automationLocalParts(new Date(instant),timezone);
    offsets.add(Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute,0)-instant);
  }
  const candidates=[...offsets].map(offset=>target-offset).sort((a,b)=>a-b);
  const exact=candidates.filter(ts=>{
    const p=automationLocalParts(new Date(ts),timezone);
    return p.year===y&&p.month===m&&p.day===d&&p.hour===h&&p.minute===min;
  });
  if(exact.length)return exact[0]; // ambiguous fall-back hour: choose the earlier occurrence
  const after=candidates.map(ts=>{
    const p=automationLocalParts(new Date(ts),timezone);
    return {ts,local:Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute,0)};
  }).filter(x=>x.local>target).sort((a,b)=>a.local-b.local||a.ts-b.ts);
  if(after.length)return after[0].ts; // nonexistent spring-forward time: move forward to the first representable candidate
  return candidates[0]||target;
}

function nextAutomationRun(schedule,from=Date.now(),timezone="UTC") {
  try { new Intl.DateTimeFormat("en-US",{timeZone:timezone||"UTC"}); } catch { return null; }
  const s=String(schedule||"").trim();
  if(s==="every_15m")return Math.ceil((from+1000)/900000)*900000;
  if(s==="hourly")return Math.ceil((from+1000)/3600000)*3600000;
  const daily=s.match(/^daily (\d{2}):(\d{2})$/);
  const weekly=s.match(/^weekly ([0-6]) (\d{2}):(\d{2})$/);
  if(!daily&&!weekly)return null;
  const hh=+(daily?daily[1]:weekly[2]),mm=+(daily?daily[2]:weekly[3]);
  if(hh>23||mm>59)return null;
  const p=automationLocalParts(new Date(from),timezone);
  let add=0;
  if(daily){if(hh<p.hour||(hh===p.hour&&mm<=p.minute))add=1;}
  else{
    const wanted=+weekly[1];
    add=(wanted-p.weekday+7)%7;
    if(add===0&&(hh<p.hour||(hh===p.hour&&mm<=p.minute)))add=7;
  }
  const day=new Date(Date.UTC(p.year,p.month-1,p.day+add));
  return automationLocalToUtc(day.getUTCFullYear(),day.getUTCMonth()+1,day.getUTCDate(),hh,mm,timezone);
}

async function materializePlannerRoutines(env,now=Date.now()){
  const tz=await plannerTimezone(env),until=now+14*86400000;
  const timeline=await plannerTimeline(env,now,until,tz,now);
  const pending=timeline.filter(x=>x.projected&&x.start_at>now),conflicts=pending.filter(x=>x.status==="conflict");
  const buffers=(await env.DB.prepare("SELECT key,value FROM planner_preferences WHERE key LIKE 'recovery_buffer:%'").all()).results;
  const busy=timeline.filter(x=>!x.projected&&x.status==="scheduled"),stmts=[];
  for(const r of pending){
    if(r.status==="conflict")continue;
    const blocked=busy.some(x=>{let buffer=0;for(const b of buffers){if(String(x.title).toLowerCase().includes(b.key.slice(16).toLowerCase()))buffer=Math.max(buffer,Math.min(240,Number(b.value)||0))}return x.start_at<r.end_at&&x.end_at+buffer*60000>r.start_at});
    if(blocked){conflicts.push(r);continue}
    stmts.push(env.DB.prepare("INSERT OR IGNORE INTO planner_events(id,title,notes,start_at,end_at,status,source,created_at,updated_at) SELECT ?,?,?,?,?,'scheduled','routine',?,? WHERE "+PLANNER_CONFLICT_SQL).bind(r.id,r.title,"برنامه ثابت هفتگی",r.start_at,r.end_at,now,now,"",r.end_at,r.start_at,r.start_at));
    stmts.push(env.DB.prepare("INSERT OR IGNORE INTO planner_routine_instances(routine_id,start_at,event_id) SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM planner_events WHERE id=?)").bind(r.routine_id,r.start_at,r.id,r.id));busy.push(r);
  }
  // Bound individual D1 batches, so the cron can resume safely after interruption.
  for(let i=0;i<stmts.length;i+=80)await env.DB.batch(stmts.slice(i,i+80));
  return {conflicts};
}

// Restrict direct registration to standalone, explicit Persian requests with one
// unambiguous relative duration. Other planner intents still use the agent.
const PERSIAN_REMINDER_NUMBERS = Object.freeze({
  "صفر":0,"یک":1,"یه":1,"یك":1,"دو":2,"سه":3,"چهار":4,"چار":4,"پنج":5,"شش":6,"شیش":6,
  "هفت":7,"هشت":8,"نه":9,"ده":10,"یازده":11,"دوازده":12,"سیزده":13,"چهارده":14,
  "پانزده":15,"شانزده":16,"هفده":17,"هجده":18,"نوزده":19,"بیست":20,"سی":30,
  "چهل":40,"پنجاه":50,"شصت":60,"هفتاد":70,"هشتاد":80,"نود":90,"صد":100,"نیم":0.5
});
function normalizeReminderText(text){
  return String(text||"").normalize("NFKC").replace(/[\u200c\u200d]/g," ").replace(/ي|ى/g,"ی").replace(/ك/g,"ک")
    .replace(/[۰-۹]/g,c=>String("۰۱۲۳۴۵۶۷۸۹".indexOf(c)))
    .replace(/[٠-٩]/g,c=>String("٠١٢٣٤٥٦٧٨٩".indexOf(c))).replace(/[\u064b-\u065f\u0670]/g,"")
    .replace(/\s+/g," ").trim();
}
function parseRelativeReminderRequest(text){
  const normalized=normalizeReminderText(text);
  if(!normalized||normalized.length>500||/[«»"`]/u.test(normalized)||
    /(?:^|\s)(?:چرا|مثلا|مثال|اگر|اگه|وقتی|گفتم|گفته|قبلا|نکن|ننداز|نینداز|نکنید|نمیخوام|نمی خوام|لغو|حذف)(?=\s|[؟?،.!]|$)/u.test(normalized))return null;
  const marker=/(?<![\p{L}\p{N}])(?:یاد\s*(?:آوری|اوری)\s*کن(?:ید)?|یادم\s*(?:بنداز|بینداز|بیار|بیاور)|به\s+یادم\s*(?:بنداز|بینداز))(?=\s|[،،:؟?!.]|$)/gu;
  const markers=[...normalized.matchAll(marker)];
  if(markers.length!==1)return null;
  const numberWords=Object.keys(PERSIAN_REMINDER_NUMBERS).join("|");
  const number="(?:\\d+(?:[.٫]\\d+)?|(?:"+numberWords+")(?:\\s+و\\s+(?:"+numberWords+"))?)";
  const duration="("+number+")\\s*(دقیقه|ساعت|روز)";
  const timePattern=new RegExp("(?<![\\p{L}\\p{N}])(?:بعد\\s+از\\s+"+duration+"|"+duration+"\\s*(?:دیگه|دیگر|بعد|آینده))(?=\\s|[،,:؟?!.]|$)","gu");
  const times=[...normalized.matchAll(timePattern)];
  if(times.length!==1)return null;
  const [time]=times,[command]=markers;
  // A request begins with the duration or imperative, optionally a polite prelude.
  // Quoted/reported dialogue and unrelated text preceding it are not direct commands.
  const first=Math.min(time.index,command.index);
  const prelude=/^(?:(?:سلام|لطفا|لطفاً|لطفآ|بهم|به من|میشه|می شه|میتونی|می تونی|خواهشا|خواهش می کنم)[\s،,:]*)*$/u;
  if(!prelude.test(normalized.slice(0,first).trim()))return null;
  const raw=time[1]||time[3],unit=time[2]||time[4];
  const amount=/^\d/u.test(raw)?Number(raw.replace("٫",".")):raw.split(/\s+و\s+/u).reduce((sum,word)=>sum+PERSIAN_REMINDER_NUMBERS[word],0);
  const minutes=amount*({دقیقه:1,ساعت:60,روز:1440})[unit];
  if(!Number.isFinite(minutes)||minutes<1||minutes>525600)return null;
  let title=normalized;
  for(const part of [time,command].sort((a,b)=>b.index-a.index))title=title.slice(0,part.index)+" "+title.slice(part.index+part[0].length);
  title=title.replace(/^[\s،,:]+|[\s،,:؟?!.]+$/gu,"");
  const filler=/^(?:(?:سلام|لطفا|لطفاً|بهم|به من|میشه|می شه|میتونی|می تونی|خواهشا|خواهش می کنم|که)(?=\s|[،,:]|$)[\s،,:]*)+/u;
  title=title.replace(filler,"").trim();
  if(!title||title.length>160)return null;
  return {title,in_minutes:minutes};
}

const REMINDER_LEASE_MS = 120000;
const REMINDER_MAX_BATCH = 12;
function reminderTimestamp(t,now,tz) {
  if (t.in_minutes !== undefined && t.in_minutes !== null) {
    const minutes=Number(t.in_minutes);
    return Number.isFinite(minutes)&&minutes>=1&&minutes<=525600?now+Math.round(minutes*60000):NaN;
  }
  const raw=String(t.remind_at||"").trim();
  // A timezone-free ISO date/time belongs to the user's planner timezone, never the Worker timezone.
  const local=raw.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if(local){
    const y=Number(local[1]),m=Number(local[2]),d=Number(local[3]),h=Number(local[4]),min=Number(local[5]),sec=Number(local[6]||0);
    const valid=new Date(Date.UTC(y,m-1,d,h,min,Number(sec)));
    if(valid.getUTCFullYear()!==y||valid.getUTCMonth()!==m-1||valid.getUTCDate()!==d||h>23||min>59||Number(sec)>59)return NaN;
    return automationLocalToUtc(y,m,d,h,min,tz)+Number(sec)*1000;
  }
  if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/i.test(raw))return NaN;
  return Date.parse(raw);
}
async function createPlannerReminder(env,t,chatId,now=Date.now(),tz=undefined,requestKey=null){
  tz=tz||await plannerTimezone(env);
  const destination=String(env.OWNER_ID||chatId||"");
  if(!destination)return "مالک یا مقصد تلگرام تنظیم نشده است.";
  const id=requestKey
    ?Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode("planner-reminder:"+destination+":"+requestKey))).slice(0,16),x=>x.toString(16).padStart(2,"0")).join("")
    :crypto.randomUUID().replace(/-/g,"").slice(0,16);
  const lookup=()=>env.DB.prepare("SELECT title,remind_at,sent_at FROM planner_reminders WHERE id=? AND chat_id=?").bind(id,destination).first();
  let row=requestKey?await lookup():null;
  if(!row){
    const title=String(t.title||"").trim().slice(0,160),at=reminderTimestamp(t,now,tz),message=String(t.message||"").slice(0,1000);
    if(!title||!Number.isFinite(at)||at<=now)return "عنوان یادآوری و زمان آینده معتبر لازم است.";
    await env.DB.prepare("INSERT OR IGNORE INTO planner_reminders(id,chat_id,title,message,remind_at,created_at) VALUES(?,?,?,?,?,?)").bind(id,destination,title,message,at,now).run();
    row=await lookup();
    if(!row)throw new Error("Reminder registration could not be verified");
  }
  return "یادآوری «"+row.title+"» برای "+plannerIsoWithOffset(row.remind_at,tz)+" ("+tz+") ثبت شد. شناسه: "+id+(row.sent_at?". اعلان قبلاً ارسال شده است.":". اعلان پس از فرا رسیدن زمان، در بررسی دقیقه‌ای ارسال می‌شود.");
}
function reminderErrorCode(error){
  const value=String(error?.message||"");
  const status=value.match(/HTTP (\d{3})/);
  return status?"HTTP "+status[1]:/timeout|abort/i.test(value)?"timeout":"delivery_error";
}
async function runDuePlannerReminders(env,scheduledTime){
  // Date.now includes lateness of the actual Cron invocation, while the scheduled timestamp is diagnostic.
  const now=Date.now(),stats={scheduled_at:Number(scheduledTime)||now,started_at:now,due:0,sent:0,failed:0};
  try {
    const due=(await env.DB.prepare("SELECT id,chat_id,title,message,attempts FROM planner_reminders WHERE sent_at IS NULL AND remind_at<=? AND (next_attempt_at IS NULL OR next_attempt_at<=?) AND (claimed_at IS NULL OR claimed_at<=?) ORDER BY remind_at LIMIT "+REMINDER_MAX_BATCH).bind(now,now,now-REMINDER_LEASE_MS).all()).results||[];
    stats.due=due.length;
    // Small parallel batches prevent one slow API response from delaying every reminder.
    for(let i=0;i<due.length;i+=3){
      const results=await Promise.allSettled(due.slice(i,i+3).map(async item=>{
      const token=crypto.randomUUID(),claimedAt=Date.now();
      const claim=await env.DB.prepare("UPDATE planner_reminders SET claimed_at=?,claim_token=?,attempts=attempts+1 WHERE id=? AND sent_at IS NULL AND (next_attempt_at IS NULL OR next_attempt_at<=?) AND (claimed_at IS NULL OR claimed_at<=?)").bind(claimedAt,token,item.id,claimedAt,claimedAt-REMINDER_LEASE_MS).run();
      if(!(claim.meta?.changes>0))return;
      try {
        const destination=String(item.chat_id||env.OWNER_ID||"");
        if(!destination||String(env.OWNER_ID||"")!==destination)throw new Error("invalid destination");
        // One short message: send() validates both HTTP status and Telegram's ok field.
        await send(env,destination,"⏰ یادآوری برنامه شخصی\n"+item.title+(item.message?"\n"+item.message:""));
      }catch(error){
        stats.failed++;
        const delay=Math.min(5,2**Math.min(3,Number(item.attempts)||0))*60000;
        const code=reminderErrorCode(error);
        await env.DB.prepare("UPDATE planner_reminders SET claimed_at=NULL,claim_token=NULL,next_attempt_at=?,last_error=? WHERE id=? AND claim_token=? AND sent_at IS NULL").bind(Date.now()+delay,code,item.id,token).run();
        console.warn("planner reminder delivery failed",code);
        return;
      }
      // Never record delivery before Telegram acknowledges it. If this write fails, lease expiry permits retry.
      const done=await env.DB.prepare("UPDATE planner_reminders SET sent_at=?,claimed_at=NULL,claim_token=NULL,next_attempt_at=NULL,last_error=NULL WHERE id=? AND claim_token=? AND sent_at IS NULL").bind(Date.now(),item.id,token).run();
      if(done.meta?.changes>0)stats.sent++;
    }));
    for(const result of results)if(result.status==="rejected"){stats.failed++;console.error("planner reminder state write failed")}
    }
  }finally{
    await setSetting(env,"planner_reminder_tick",JSON.stringify({...stats,finished_at:Date.now()})).catch(()=>{});
  }
}
async function plannerReminderStatus(env){
  const tz=await plannerTimezone(env);
  const rows=(await env.DB.prepare("SELECT id,title,remind_at,sent_at,attempts,last_error FROM planner_reminders ORDER BY created_at DESC LIMIT 20").all()).results||[];
  let tick=null;try{tick=JSON.parse(await getSetting(env,"planner_reminder_tick")||"null")}catch{}
  const summary=rows.map(r=>"• "+r.title+" — "+plannerIsoWithOffset(r.remind_at,tz)+" — "+(r.sent_at?"✅ ارسال شد":r.last_error?"⚠️ تلاش مجدد ("+r.last_error+")":"⏳ در انتظار")+" | "+r.id).join("\n");
  return (summary||"هیچ یادآوری‌ای ثبت نشده.")+"\n\nآخرین بررسی زمان‌بند: "+(tick?.finished_at?plannerIsoWithOffset(tick.finished_at,tz):"هنوز ثبت نشده");
}

async function runDueAutomations(env,scheduledTime) {
  const now=Number(scheduledTime)||Date.now();
  const due=await env.DB.prepare("SELECT * FROM automations WHERE enabled=1 AND next_run<=? ORDER BY next_run LIMIT 5").bind(now).all();
  for(const job of due.results||[]){
    const next=nextAutomationRun(job.schedule,now+1000,env.TIMEZONE||"UTC");
    if(!next){await env.DB.prepare("UPDATE automations SET enabled=0 WHERE id=?").bind(job.id).run();continue;}
    const claim=await env.DB.prepare("UPDATE automations SET next_run=?,last_run=? WHERE id=? AND enabled=1 AND next_run=?").bind(next,now,job.id,job.next_run).run();
    if(!(claim.meta?.changes>0))continue;
    try{
      const out=await agentTurn(env,String(job.chat_id),"[سیستم] اجرای زمان‌بندی‌شده: "+job.name+"\n\n"+job.prompt);
      if(!out||isAIError(out.text))throw new Error(String(out?.text||"پاسخ مدل ناموفق بود").slice(0,240));
      await send(env,String(job.chat_id),out.text,out.markup);
      await env.DB.prepare("UPDATE automations SET retries=0 WHERE id=?").bind(job.id).run();
    }catch(e){
      const current=await env.DB.prepare("SELECT retries,max_retries FROM automations WHERE id=?").bind(job.id).first();
      const retries=Number(current?.retries||0)+1;
      if(retries<=Number(current?.max_retries||3)){
        await env.DB.prepare("UPDATE automations SET retries=?,next_run=? WHERE id=?").bind(retries,now+5*60000,job.id).run();
      }else{
        await env.DB.prepare("UPDATE automations SET retries=?,enabled=0 WHERE id=?").bind(retries,job.id).run();
      }
      console.error("automation failed",job.id,String(e?.message||e).slice(0,200));
    }
  }
}

async function dashboardApi(req,env,url,ctx=null){const u=await dashAuth(env,req.headers.get("X-Tg-Init")||"");if(!u)return dashJSON({error:"نشست نامعتبر یا منقضی است"},401);if(!env.OWNER_ID||String(u.id)!==String(env.OWNER_ID))return dashJSON({error:"فقط مالک دسترسی دارد"},403);try{await ensureSchema(env)}catch{return dashJSON({error:"دیتابیس در دسترس نیست"},500)}const p=url.pathname.slice("/api/dashboard/".length),m=req.method;if(!["GET","POST","DELETE"].includes(m))return dashJSON({error:"متد پشتیبانی نمی‌شود"},405);let b={};if(m==="POST"&&p==="live/audio"){
  const r=await transcribeLiveAudio(env,req);return dashJSON(r,r.error?400:200);
}if(m==="POST"){let raw="";try{raw=await readLimitedBody(req,300000)}catch(e){return dashJSON({error:"بدنه نامعتبر یا بیش از حد مجاز"},e?.code==="BODY_TOO_LARGE"?413:400)}if(raw.length>300000)return dashJSON({error:"درخواست بیش از حد بزرگ است"},413);try{b=raw?JSON.parse(raw):{}}catch{return dashJSON({error:"JSON نامعتبر"},400)}}const bad=(e,s=400)=>dashJSON({error:e},s);try{
if(m==="GET"&&p==="jobs")return dashJSON({items:await listDurableJobs(env,String(u.id),url.searchParams.get("kind")==="chat"?"chat":"task")});
if(m==="POST"&&p==="jobs"){
  if(!b||typeof b!=="object"||!["task","chat"].includes(b.kind)||typeof b.web!=="boolean"||typeof b.id!=="string")return bad("درخواست نامعتبر");
  try{
    const item=await createDurableJob(env,String(u.id),b.prompt,{kind:b.kind,web:b.web,notify:b.kind==="task",id:b.id});
    if(ctx&&item.status==="queued")ctx.waitUntil(runDurableJob(env,String(u.id),item.id).catch(()=>{}));
    return dashJSON({item},202);
  }catch(e){return bad(String(e.message||"ثبت وظیفه ناموفق").slice(0,150),400);}
}
const durableMatch=p.match(/^jobs\/([a-zA-Z0-9_-]{8,80})(?:\/(pause|resume|cancel|rate|advance|delete))?$/);
if(durableMatch){
  const id=durableMatch[1],action=durableMatch[2];
  if(m==="GET"&&!action){const item=await getDurableJob(env,String(u.id),id);return item?dashJSON({item}):bad("وظیفه پیدا نشد",404);}
  if(m==="POST"&&action){
    if(!b||typeof b!=="object"||Array.isArray(b))return bad("درخواست نامعتبر");
    const before=await getDurableJob(env,String(u.id),id);if(!before)return bad("وظیفه پیدا نشد",404);
    if(action==="rate"&&![1,-1,0].includes(b.rating))return bad("امتیاز نامعتبر");
    if(action==="delete"&&["queued","running"].includes(before.status))return bad("ابتدا وظیفه را متوقف کن",409);
    const item=action==="advance"?before:await manageDurableJob(env,String(u.id),id,action,b.rating);
    if(ctx&&["advance","resume"].includes(action)&&item?.status==="queued"&&item.next_run<=Date.now())ctx.waitUntil(runDurableJob(env,String(u.id),id).catch(()=>{}));
    return dashJSON({ok:true,item});
  }
}
if(m==="POST"&&p==="live/speak"){
  const item=await getDurableJob(env,String(u.id),String(b.id||""));
  if(!item||item.kind!=="chat"||item.status!=="done"||!item.result)return bad("پاسخ صوتی آماده نیست",404);
  const result=await synthesizeVoice(await getVoiceConfig(env),item.result);
  if(!result.ok)return bad(result.error,409);
  return new Response(result.bytes,{headers:{"Content-Type":"audio/mpeg","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
}
if(m==="GET"&&p==="proactive")return dashJSON(await proactiveState(env));
if(m==="POST"&&p==="proactive/check")return dashJSON(await manualProactiveCheck(env));
if(m==="POST"&&p==="proactive"){try{return dashJSON({ok:true,config:await updateProactiveConfig(env,b)})}catch(e){return bad(e.message)}}
if(m==="GET"&&p==="experience")return dashJSON(await experienceSummary(env));
if(m==="GET"&&p==="planner"){
const range=["day","week","month"].includes(url.searchParams.get("range"))?url.searchParams.get("range"):"day",plannerTz=await plannerTimezone(env),bounds=plannerIntentBounds({range,from:url.searchParams.get("from"),to:url.searchParams.get("to")},plannerTz);
if(!bounds)return bad("بازه نامعتبر");
const items=await plannerTimeline(env,bounds.start,bounds.end,plannerTz);
const logs=(await env.DB.prepare("SELECT l.outcome,l.reason,l.created_at,e.start_at,e.title FROM planner_logs l LEFT JOIN planner_events e ON e.id=l.event_id ORDER BY l.created_at DESC LIMIT 200").all()).results;
const insights=[],skipped=logs.filter(x=>x.outcome==="skipped"&&x.reason);
if(skipped.length>=3){const counts={};for(const x of skipped){const k=x.reason.slice(0,80);counts[k]=(counts[k]||0)+1}const top=Object.entries(counts).sort((a,b)=>b[1]-a[1])[0];if(top)insights.push({text:"دلیل پرتکرار انجام‌نشدن: "+top[0]+" ("+top[1]+" بار)."});}
if(skipped.length>=5){const hours={};for(const x of skipped){if(!x.start_at)continue;const p=automationLocalParts(new Date(x.start_at),await plannerTimezone(env));const k=String(p.hour).padStart(2,"0")+":00";hours[k]=(hours[k]||0)+1}const top=Object.entries(hours).sort((a,b)=>b[1]-a[1])[0];if(top&&top[1]>=3)insights.push({text:"الگوی زمانی احتمالی: بیشترین کارهای انجام‌نشده حوالی ساعت "+top[0]+" بوده‌اند ("+top[1]+" مورد). فعلاً آن را فرضیه می‌دانم، نه نتیجه قطعی."})}
const byHour={};for(const x of logs){if(!x.start_at||!["done","skipped"].includes(x.outcome))continue;const p=automationLocalParts(new Date(x.start_at),await plannerTimezone(env)),key=String(p.hour).padStart(2,"0")+":00";if(!byHour[key])byHour[key]={done:0,skipped:0};byHour[key][x.outcome==="done"?"done":"skipped"]++}
const hourStats=Object.entries(byHour).filter(([k,v])=>v.done+v.skipped>=3).map(([hour,v])=>({hour,rate:v.done/(v.done+v.skipped),total:v.done+v.skipped})).sort((a,b)=>b.rate-a.rate);
if(hourStats.length>=2){const best=hourStats[0],worst=hourStats[hourStats.length-1];if(best.rate-worst.rate>=0.35)insights.push({text:"از داده‌های فعلی، نرخ انجام کارها در ساعت "+best.hour+" بهتر از "+worst.hour+" بوده است ("+Math.round(best.rate*100)+"٪ در برابر "+Math.round(worst.rate*100)+"٪). پیشنهاد اولیه: کارهای تمرکزی را بیشتر در بازه پربازده‌تر قرار دهیم."})}
const goals=(await env.DB.prepare("SELECT g.id,g.title,g.description,g.deadline_at,g.weekly_minutes,g.status,COALESCE(SUM(CASE WHEN e.status='done' THEN (e.end_at-e.start_at)/60000 ELSE 0 END),0) done_minutes,COALESCE(SUM(CASE WHEN e.status='scheduled' THEN (e.end_at-e.start_at)/60000 ELSE 0 END),0) planned_minutes FROM planner_goals g LEFT JOIN planner_events e ON e.goal_id=g.id WHERE g.status='active' GROUP BY g.id ORDER BY g.deadline_at LIMIT 50").all()).results;
const routines=(await env.DB.prepare("SELECT id,title,weekday,start_minute,duration_minutes,start_date,end_date FROM planner_routines WHERE enabled=1 ORDER BY weekday,start_minute").all()).results;
const reminders=(await env.DB.prepare("SELECT id,title,message,remind_at,attempts,last_error FROM planner_reminders WHERE sent_at IS NULL ORDER BY remind_at LIMIT 30").all()).results;
const timezone=await plannerTimezone(env);
return dashJSON({range,items,insights,goals,routines,reminders,timezone})
}
if(m==="POST"&&p==="planner/timezone"){
const timezone=String(b.timezone||"").trim();
const result=await toolPersonalPlanner(env,{action:"set_timezone",timezone},String(env.OWNER_ID));
if(result.includes("شناسه منطقه زمانی معتبر نیست"))return bad(result);
return dashJSON({ok:true,message:result,timezone:await plannerTimezone(env)})
}
if(m==="POST"&&p==="planner/goals"){
const result=await toolPersonalPlanner(env,{action:"plan_goal",title:b.title,description:b.description,deadline_at:b.deadline_at,weekly_minutes:b.weekly_minutes},String(env.OWNER_ID));
if(result.startsWith("عنوان، مهلت")||result.startsWith("هدف ذخیره شد اما"))return bad(result);
return dashJSON({ok:true,message:result})
}
if(m==="POST"&&p==="planner/reminders"){
const result=await toolPersonalPlanner(env,{action:"create_reminder",title:b.title,message:b.message,remind_at:b.remind_at},String(env.OWNER_ID));
if(result.startsWith("عنوان یادآوری"))return bad(result);
return dashJSON({ok:true,message:result})
}
let reminderMatch=p.match(/^planner\/reminders\/([a-f0-9]+)$/);
if(m==="DELETE"&&reminderMatch){
const result=await toolPersonalPlanner(env,{action:"cancel_reminder",id:reminderMatch[1]},String(env.OWNER_ID));
return dashJSON({ok:result.includes("لغو شد"),message:result})
}
if(m==="POST"&&p==="planner/routines"){
const result=await plannerRegisterRoutines(env,[b]);return dashJSON({ok:result.startsWith("✅"),message:result})
}
let routineMatch=p.match(/^planner\/routines\/([a-f0-9]+)$/);if(m==="DELETE"&&routineMatch){const result=await toolPersonalPlanner(env,{action:"delete_routine",id:routineMatch[1]},String(env.OWNER_ID));return dashJSON({ok:!result.includes("پیدا نشد"),message:result})}
if(m==="POST"&&p==="planner/pdf"){const tz=await plannerTimezone(env),bounds=plannerIntentBounds(b,tz);if(!bounds)return bad("بازه نامعتبر");const result=await exportPlannerPdf(env,String(env.OWNER_ID),bounds,{title_contains:b.title_contains,statuses:b.statuses});return dashJSON({ok:result.startsWith("✅"),message:result})}

if(m==="POST"&&p==="planner"){
const title=String(b.title||"").trim().slice(0,160),notes=String(b.notes||"").trim().slice(0,2000),tz=await plannerTimezone(env),s=plannerTimestamp(b.start_at,tz),e=plannerTimestamp(b.end_at,tz);
if(!title||!Number.isFinite(s)||!Number.isFinite(e)||e<=s||e-s>24*3600000)return bad("عنوان و بازه زمانی معتبر (حداکثر ۲۴ ساعت) لازم است");
const conflicts=await plannerBusyBlocks(env,s,e);
if(conflicts.length)return dashJSON({conflict:true,items:conflicts},409);
const id=crypto.randomUUID().replace(/-/g,"").slice(0,16),now=Date.now();
if(!await insertPlannerEvent(env,{id,title,notes,start:s,end:e,source:"dashboard",now}))return dashJSON({conflict:true,error:"تداخل همزمان"},409);
return dashJSON({ok:true,id})
}
let plannerMatch=p.match(/^planner\/([a-f0-9]+)\/complete$/);if(m==="POST"&&plannerMatch){
const status=b.status==="done"?"done":b.status==="skipped"?"skipped":"";if(!status)return bad("وضعیت نامعتبر است");const reason=String(b.reason||"").trim().slice(0,1000);if(status==="skipped"&&!reason)return bad("برای ثبت انجام‌نشدن، دلیل لازم است");
const row=await env.DB.prepare("SELECT id FROM planner_events WHERE id=? AND status='scheduled'").bind(plannerMatch[1]).first();if(!row)return bad("برنامه پیدا نشد یا قبلاً بسته شده",404);
await env.DB.batch([env.DB.prepare("UPDATE planner_events SET status=?,updated_at=? WHERE id=?").bind(status,Date.now(),plannerMatch[1]),env.DB.prepare("INSERT INTO planner_logs(event_id,outcome,reason,created_at) VALUES(?,?,?,?)").bind(plannerMatch[1],status,reason,Date.now())]);const replacement=status==="skipped"?await replanMissedGoalSession(env,plannerMatch[1]):null;return dashJSON({ok:true,replacement})
}
if(m==="GET"&&p==="memory/stats")return dashJSON(await recallStats(env,String(u.id)));
if(m==="POST"&&p==="memory/semantic"){
  if(typeof b.enabled!=="boolean"||(b.enabled&&b.confirm!==true))return bad("برای فعال‌سازی معنایی تأیید صریح لازم است");
  const update=env.DB.prepare("INSERT INTO settings(key,value) VALUES('semantic_memory_consent',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(b.enabled?"1":"0");
  if(b.enabled)await update.run();
  else await env.DB.batch([update,env.DB.prepare("DELETE FROM memory_vectors")]);
  return dashJSON({ok:true,...await recallStats(env,String(u.id))});
}
if(m==="GET"&&p==="memory/search"){
  const query=String(url.searchParams.get("q")||"").trim().slice(0,300);
  if(!query)return dashJSON({items:[],semantic:false});
  const found=await retrieveRecall(env,String(u.id),query,{includeRecent:true,timeout_ms:4500});
  return dashJSON({items:found.ranked.slice(0,20).map(recallDisplayItem),semantic:found.semantic});
}
const archiveMatch=p.match(/^memory\/archive\/(\d+)$/);
if(m==="DELETE"&&archiveMatch){await env.DB.prepare("DELETE FROM memory_archive WHERE source_id=? AND chat_id=?").bind(Number(archiveMatch[1]),String(u.id)).run();return dashJSON({ok:true})}
if(m==="GET"&&p==="voice")return dashJSON(publicVoice(await getVoiceConfig(env)));
if(m==="POST"&&p==="voice"){try{return dashJSON({ok:true,...await updateVoiceConfig(env,b)})}catch(e){return bad(String(e.message||"تنظیمات نامعتبر").slice(0,120))}}
if(m==="POST"&&p==="voice/test"){
  const cfg=await getVoiceConfig(env);
  if(!cfg.ready)return bad("سرویس تولید صدای فارسی تنظیم نشده است",409);
  const result=await synthesizeVoice(cfg,"سلام! من ترندیفای هستم. این پیام، آزمایش صدای فارسی است.");
  if(!result.ok)return dashJSON({ok:false,error:result.error});
  const ok=await sendVoiceBytes(env,String(u.id),result.bytes);
  return dashJSON({ok,...(ok?{}:{error:"ارسال صوت به تلگرام ناموفق بود."})});
}
if(m==="GET"&&p==="state"){
const q=await Promise.all(["messages","memories","skills","credentials"].map(t=>env.DB.prepare("SELECT COUNT(*) c FROM "+t).first()));
const models=await modelSnapshot(env),byId=Object.fromEntries(models.items.map(r=>[r.id,r])),active=byId[models.active];
return dashJSON({owner:u.first_name||"مالک",messages:q[0].c,memories:q[1].c,skills:q[2].c,services:q[3].c,model:active?.model||"تنظیم‌نشده",provider:active?.name||"تنظیم‌نشده",preferred:models.preferred,active:models.active,availableModels:models.availableRoute.length,fallbacks:models.availableRoute.slice(1).map(id=>byId[id].name).join(" ← ")||"پیکربندی نشده",features:{"DeepSeek":!!byId.deepseek.ready,"Workers AI":!!byId.qwen.ready,"Groq":!!byId.groq.ready,"Bynara":!!byId.bynara.ready,"بینایی":!!env.AI_VISION,"جستجوی وب":true,"حافظه هوشمند":true,"موتور وظایف پایدار":true,"گفتگوی زنده مینی‌اپ":true,"یادگیری از تجربه":true,"دستیار پیش‌دستانه":(await proactiveConfig(env)).enabled,"دریافت پیام صوتی":!!(env.AI&&typeof env.AI.run==="function"),"بکاپ GitHub":!!(env.GITHUB_TOKEN&&env.GITHUB_REPO),"رمزنگاری سرویس‌ها":!!env.VAULT_KEY,"مرورگر Cloudflare":!!(await getCredential(env,env.BROWSER_SERVICE||"cloudflare")),"Executor جداگانه":!!(executorBase(env)&&String(env.EXEC_TOKEN||"").length>=16),"نقش‌های کمکی DeepSeek":true,"حافظه مستقل تیم تخصصی":true,"پیشنهاد تغییر کد با تأیید PR":!!env.GITHUB_TOKEN,"بازگردانی نسخه Worker":true,"مدیریت امن کلید مدل‌ها":!!env.VAULT_KEY,"آمار عملکرد و خطا":true,"اتوماسیون زمان‌بندی‌شده":true,"اتوماسیون شبانه و گزارش هفتگی":true}})
}if(m==="GET"&&p==="memories"){const q=String(url.searchParams.get("q")||"").trim().slice(0,300);const rows=(await env.DB.prepare("SELECT id,content,category FROM memories ORDER BY id DESC LIMIT ?").bind(MAX_MEMORIES).all()).results||[];return dashJSON({items:q?rows.filter(x=>lexicalRecall(q,x)>0||normalizeRecall(x.content+" "+x.category).includes(normalizeRecall(q))):rows})}
if(m==="POST"&&p==="memories"){const v=String(b.content||"").trim().slice(0,300),c=String(b.category||"general").trim().slice(0,40)||"general";if(!v)return bad("متن خالی است");const existing=await env.DB.prepare("SELECT id FROM memories WHERE content=?").bind(v).first();if(!existing&&Number((await env.DB.prepare("SELECT COUNT(*) AS c FROM memories").first()).c)>=MAX_MEMORIES)return bad("سقف حافظه پر شده است؛ یک حافظه قبلی را ویرایش یا حذف کن",409);await env.DB.prepare("INSERT INTO memories(content,created_at,category) VALUES(?,?,?) ON CONFLICT(content) DO UPDATE SET category=excluded.category").bind(v,Date.now(),c).run();return dashJSON({ok:true})}
let x=p.match(/^memories\/(\d+)$/);if(m==="POST"&&x){const v=String(b.content||"").trim().slice(0,300),c=String(b.category||"general").trim().slice(0,40)||"general";if(!v)return bad("متن خالی است");await env.DB.prepare("UPDATE memories SET content=?,category=? WHERE id=?").bind(v,c,+x[1]).run();return dashJSON({ok:true})}if(m==="DELETE"&&x){await env.DB.prepare("DELETE FROM memories WHERE id=?").bind(+x[1]).run();return dashJSON({ok:true})}
if(m==="GET"&&p==="skills")return dashJSON({items:(await env.DB.prepare("SELECT name,instructions,enabled FROM skills ORDER BY name").all()).results});if(m==="POST"&&p==="skills"){const n=String(b.name||"").trim().slice(0,60),v=String(b.instructions||"").trim().slice(0,1200);if(!n||!v)return bad("نام و دستورالعمل لازم است");await env.DB.prepare("INSERT INTO skills(name,instructions,updated_at) VALUES(?,?,?) ON CONFLICT(name) DO UPDATE SET instructions=excluded.instructions,updated_at=excluded.updated_at").bind(n,v,Date.now()).run();return dashJSON({ok:true})}x=p.match(/^skills\/(.+)\/toggle$/);if(m==="POST"&&x){await env.DB.prepare("UPDATE skills SET enabled=CASE WHEN enabled=1 THEN 0 ELSE 1 END,updated_at=? WHERE name=?").bind(Date.now(),decodeURIComponent(x[1])).run();return dashJSON({ok:true})}x=p.match(/^skills\/(.+)$/);if(m==="DELETE"&&x){await env.DB.prepare("DELETE FROM skills WHERE name=?").bind(decodeURIComponent(x[1])).run();return dashJSON({ok:true})}
if(m==="GET"&&p==="services")return dashJSON({items:(await env.DB.prepare("SELECT name,base_url FROM credentials ORDER BY name").all()).results});if(m==="POST"&&p==="services"){if(!env.VAULT_KEY)return bad("VAULT_KEY تنظیم نشده");const n=String(b.name||"").toLowerCase(),t=String(b.token||"");if(!/^[a-z0-9_-]{2,30}$/.test(n)||t.length<6)return bad("نام یا توکن نامعتبر");let z;try{z=new URL(String(b.base||""))}catch{return bad("آدرس نامعتبر")}if(z.protocol!=="https:"||z.username||z.password)return bad("فقط HTTPS مجاز است");const enc=await encryptSecret(env,t);await env.DB.prepare("INSERT INTO credentials(name,base_url,header,prefix,secret_enc,created_at) VALUES(?,?,\'Authorization\',\'Bearer \',?,?) ON CONFLICT(name) DO UPDATE SET base_url=excluded.base_url,secret_enc=excluded.secret_enc").bind(n,(z.origin+z.pathname).replace(/\/$/,""),enc,Date.now()).run();return dashJSON({ok:true})}x=p.match(/^services\/([^/]+)$/);if(m==="DELETE"&&x){await env.DB.prepare("DELETE FROM credentials WHERE name=?").bind(decodeURIComponent(x[1])).run();return dashJSON({ok:true})}
if(m==="GET"&&p==="settings")return dashJSON({persona:(await getSetting(env,"persona"))||"",showModel:(await getSetting(env,"show_model"))!=="0",showLearning:(await getSetting(env,"show_learning"))!=="0"});if(m==="GET"&&p==="personas"){let profiles={};try{profiles=JSON.parse((await getSetting(env,"persona_profiles"))||"{}")||{}}catch{}return dashJSON({items:Object.entries(profiles).map(([name,persona])=>({name,persona})),active:(await getSetting(env,"persona_active"))||""})}
if(m==="POST"&&p==="personas"){const name=String(b.name||"").trim().slice(0,50),persona=String(b.persona||"").trim().slice(0,2000);if(!name||!persona)return bad("نام و متن شخصیت لازم است");let profiles={};try{profiles=JSON.parse((await getSetting(env,"persona_profiles"))||"{}")||{}}catch{}profiles[name]=persona;await setSetting(env,"persona_profiles",JSON.stringify(profiles));if(b.activate){await setSetting(env,"persona_active",name);await setSetting(env,"persona",persona)}return dashJSON({ok:true})}
if(m==="POST"&&p==="personas/active"){const name=String(b.name||"");let profiles={};try{profiles=JSON.parse((await getSetting(env,"persona_profiles"))||"{}")||{}}catch{}if(!Object.prototype.hasOwnProperty.call(profiles,name))return bad("شخصیت پیدا نشد",404);await setSetting(env,"persona_active",name);await setSetting(env,"persona",profiles[name]);return dashJSON({ok:true})}
x=p.match(/^personas\/(.+)$/);if(m==="DELETE"&&x){const name=decodeURIComponent(x[1]);let profiles={};try{profiles=JSON.parse((await getSetting(env,"persona_profiles"))||"{}")||{}}catch{}delete profiles[name];await setSetting(env,"persona_profiles",JSON.stringify(profiles));if((await getSetting(env,"persona_active"))===name){const first=Object.keys(profiles)[0]||"";await setSetting(env,"persona_active",first);await setSetting(env,"persona",first?profiles[first]:"")}return dashJSON({ok:true})}
if(m==="POST"&&p==="persona"){const v=String(b.persona||"").trim().slice(0,2000);if(v)await setSetting(env,"persona",v);else await env.DB.prepare("DELETE FROM settings WHERE key=\'persona\'").run();return dashJSON({ok:true})}if(m==="POST"&&p==="settings"){if(b.showModel!==undefined)await setSetting(env,"show_model",b.showModel?"1":"0");if(b.showLearning!==undefined)await setSetting(env,"show_learning",b.showLearning?"1":"0");return dashJSON({ok:true})}
if(m==="GET"&&p==="automations")return dashJSON({items:(await env.DB.prepare("SELECT id,name,prompt,schedule,enabled,next_run,last_run,retries,max_retries FROM automations ORDER BY created_at DESC").all()).results});
if(m==="POST"&&p==="automations"){const name=String(b.name||"").trim().slice(0,80),prompt=String(b.prompt||"").trim().slice(0,3000),schedule=String(b.schedule||"").trim(),maxRetries=Math.max(1,Math.min(10,parseInt(b.max_retries,10)||3));const next=nextAutomationRun(schedule,Date.now()-60000,env.TIMEZONE||"UTC");if(!name||!prompt||!next)return bad("نام، دستور و زمان‌بندی معتبر لازم است. نمونه: daily 09:30 یا weekly 1 09:30 یا hourly یا every_15m");const id=crypto.randomUUID().replace(/-/g,"").slice(0,12);await env.DB.prepare("INSERT INTO automations(id,chat_id,name,prompt,schedule,enabled,next_run,max_retries,created_at) VALUES(?,?,?,?,?,1,?,?,?)").bind(id,String(env.OWNER_ID),name,prompt,schedule,next,maxRetries,Date.now()).run();return dashJSON({ok:true,id,next_run:next,max_retries:maxRetries})}
x=p.match(/^automations\/([a-f0-9]+)\/toggle$/);if(m==="POST"&&x){await env.DB.prepare("UPDATE automations SET enabled=CASE WHEN enabled=1 THEN 0 ELSE 1 END WHERE id=?").bind(x[1]).run();return dashJSON({ok:true})}
x=p.match(/^automations\/([a-f0-9]+)\/run$/);if(m==="POST"&&x){const r=await env.DB.prepare("UPDATE automations SET next_run=? WHERE id=? AND enabled=1").bind(Date.now(),x[1]).run();if(!(r.meta?.changes>0))return bad("اتوماسیون پیدا نشد یا متوقف است",404);return dashJSON({ok:true,queued:true})}
x=p.match(/^automations\/([a-f0-9]+)$/);if(m==="POST"&&x){const name=String(b.name||"").trim().slice(0,80),prompt=String(b.prompt||"").trim().slice(0,3000),schedule=String(b.schedule||"").trim(),maxRetries=Math.max(1,Math.min(10,parseInt(b.max_retries,10)||3));const next=nextAutomationRun(schedule,Date.now()-60000,env.TIMEZONE||"UTC");if(!name||!prompt||!next)return bad("نام، دستور و زمان‌بندی معتبر لازم است");const r=await env.DB.prepare("UPDATE automations SET name=?,prompt=?,schedule=?,next_run=?,max_retries=?,retries=0 WHERE id=?").bind(name,prompt,schedule,next,maxRetries,x[1]).run();if(!(r.meta?.changes>0))return bad("اتوماسیون پیدا نشد",404);return dashJSON({ok:true,next_run:next})}
x=p.match(/^automations\/([a-f0-9]+)$/);if(m==="DELETE"&&x){await env.DB.prepare("DELETE FROM automations WHERE id=?").bind(x[1]).run();return dashJSON({ok:true})}
if(m==="GET"&&p==="usage"){const since=new Date(Date.now()-13*86400000).toISOString().slice(0,10);const rows=(await env.DB.prepare("SELECT day,model,requests,ok,fail,ms_total,ms_max FROM usage_daily WHERE day>=? ORDER BY day DESC,requests DESC LIMIT 80").bind(since).all()).results;const totals=rows.reduce((a,x)=>({requests:a.requests+x.requests,ok:a.ok+x.ok,fail:a.fail+x.fail,ms_total:a.ms_total+x.ms_total}),{requests:0,ok:0,fail:0,ms_total:0});const providers=(await env.DB.prepare("SELECT provider,COUNT(*) requests,SUM(ok) ok,SUM(CASE WHEN ok=0 THEN 1 ELSE 0 END) fail,SUM(latency_ms) ms_total,MAX(latency_ms) ms_max FROM provider_events WHERE ts>=? GROUP BY provider ORDER BY requests DESC").bind(Date.now()-14*86400000).all()).results;const providerErrors=(await env.DB.prepare("SELECT provider,error_code,COUNT(*) count FROM provider_events WHERE ts>=? AND ok=0 GROUP BY provider,error_code ORDER BY count DESC LIMIT 20").bind(Date.now()-14*86400000).all()).results;return dashJSON({items:rows,totals,providers,providerErrors})}
if(m==="GET"&&p==="models/catalog"){
  const routes=await loadModelRoutes(env);
  const items=await Promise.all(routes.map(r=>refreshProviderModelCatalog(env,r.id,false)));
  return dashJSON({items});
}
if(m==="POST"&&p==="models/catalog/refresh"){
  const result=await refreshProviderModelCatalog(env,String(b?.provider||""),true);
  return dashJSON(result,result.ok?200:409);
}
if(m==="POST"&&p==="models/selection"){
  const provider=String(b?.provider||""),model=String(b?.model||"").trim();
  const route=(await loadModelRoutes(env)).find(r=>r.id===provider);
  if(!route||!route.ready)return bad("ارائه‌دهنده فعال یا تنظیم نشده است",409);
  if(!model||model.length>200)return bad("شناسه مدل نامعتبر است");
  let catalog=null;try{catalog=JSON.parse(await getSetting(env,"model_catalog_"+provider)||"null")}catch{}
  if(!(catalog?.models||[]).some(x=>x.id===model)&&model!==route.model)return bad("این مدل در فهرست مدل‌های دریافت‌شده این ارائه‌دهنده نیست",409);
  await setSetting(env,"model_selected_"+provider,model);
  await setSetting(env,MODEL_PREF_KEY,provider);
  await audit(env,"model","POST","model_selection/"+provider,200,true);
  return dashJSON({ok:true,provider,model,...await modelSnapshot(env)});
}
if(m==="GET"&&p==="models")return dashJSON(await modelSnapshot(env));
if(m==="POST"&&p==="models/preference"){
  const provider=b?.provider;
  if(!validModelPreference(provider))return bad("مدل نامعتبر است");
  if(provider!=="auto"&&!(await loadModelRoutes(env)).find(r=>r.id===provider)?.ready)return bad("مدل انتخابی فعال یا تنظیم نشده است",409);
  await setSetting(env,MODEL_PREF_KEY,provider);
  await audit(env,"model","POST","model_preference",200,true);
  return dashJSON({ok:true,...await modelSnapshot(env)});
}
if(m==="POST"&&p==="models/test"){
  const route=(await loadModelRoutes(env)).find(r=>r.id===b?.provider);
  if(!route)return bad("مدل نامعتبر است");
  if(!route.ready)return bad("مدل فعال یا تنظیم نشده است",409);
  return dashJSON(await probeModelRoute(env,route));
}
x=p.match(/^models\/(deepseek|qwen|groq|bynara)$/);if(m==="POST"&&x){const provider=x[1],key=typeof b.key==="string"?b.key.trim():"",enabled=b.enabled===undefined?1:(b.enabled?1:0);if(key.length>4096)return bad("کلید بیش از حد طولانی است");if(key&&provider==="qwen")return bad("Qwen از binding داخلی Workers AI استفاده می‌کند و کلید جداگانه ندارد");if(key&&!env.VAULT_KEY)return bad("VAULT_KEY برای رمزنگاری کلید لازم است",503);const current=await env.DB.prepare("SELECT secret_enc FROM model_settings WHERE provider=?").bind(provider).first();let secret=current?.secret_enc||null;if(b.clear_key===true)secret=null;else if(key)secret=await encryptSecret(env,key);await env.DB.prepare("INSERT INTO model_settings(provider,secret_enc,enabled,updated_at) VALUES(?,?,?,?) ON CONFLICT(provider) DO UPDATE SET secret_enc=excluded.secret_enc,enabled=excluded.enabled,updated_at=excluded.updated_at").bind(provider,secret,enabled,Date.now()).run();await audit(env,"model","POST","model_settings/"+provider,200,true);return dashJSON({ok:true,provider,enabled,keyOverrideConfigured:!!secret})}
x=p.match(/^models\/(deepseek|qwen|groq|bynara)$/);if(m==="DELETE"&&x){await env.DB.prepare("DELETE FROM model_settings WHERE provider=?").bind(x[1]).run();await audit(env,"model","DELETE","model_settings/"+x[1],200,true);return dashJSON({ok:true,provider:x[1],note:"تنظیمات رمزنگاری‌شده حذف شد؛ تنظیمات محیطی در صورت وجود دوباره اعمال می‌شوند."})}
if(m==="GET"&&p==="agents"){const [tasks,memories]=await Promise.all([env.DB.prepare("SELECT id,parent_id,role,task,status,result,model,created_at,updated_at FROM agent_tasks ORDER BY created_at DESC LIMIT 50").all(),env.DB.prepare("SELECT role,content,updated_at FROM agent_memories ORDER BY role").all()]);return dashJSON({tasks:tasks.results,memories:memories.results})}
if(m==="GET"&&p==="improvements")return dashJSON({items:(await env.DB.prepare("SELECT id,title,summary,risk,test_plan,status,pr_url,pr_number,created_at,updated_at FROM improvement_proposals ORDER BY created_at DESC LIMIT 50").all()).results});
if(m==="GET"&&p==="audit")return dashJSON({items:(await env.DB.prepare("SELECT ts,service,method,url,status,approved FROM audit ORDER BY id DESC LIMIT 50").all()).results});if(m==="POST"&&p==="backup"){const v=await backupToGitHub(env);if(v===false)return bad("GitHub تنظیم نشده",503);return dashJSON({ok:true})}if(m==="POST"&&p==="restore")return dashJSON({ok:true,result:await restoreFromGitHub(env)});if(m==="POST"&&p==="test"){const t=Date.now(),trace={},v=await callAI(env,[{role:"user",content:"Reply with exactly OK."}],{max_tokens:1024,temperature:0,trace});return dashJSON({ok:!isAIError(v),text:isAIError(v)?String(v).slice(0,250):"پاسخ دریافت شد",provider:trace.provider||"",model:trace.primary||"",fallback:!!trace.didFallback,ms:Date.now()-t})}return bad("مسیر پیدا نشد",404)}catch(e){console.error("dashboard api",e);return bad("خطای داخلی",500)}}