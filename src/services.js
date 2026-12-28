// ==================== گاوصندوق توکن‌ها (AES-GCM)
// ==================== گاوصندوق توکن‌ها (AES-GCM) ====================

const toB64 = (bytes) => { let b = ""; for (const x of bytes) b += String.fromCharCode(x); return btoa(b); };
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function vaultKey(env) {
  if (!env.VAULT_KEY) throw new Error("VAULT_KEY تنظیم نشده");
  const raw = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(env.VAULT_KEY));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function encryptSecret(env, plain) {
  const key = await vaultKey(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(plain)));
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv); out.set(ct, iv.length);
  return toB64(out);
}

async function decryptSecret(env, b64) {
  const key = await vaultKey(env);
  const data = fromB64(b64);
  try {
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: data.slice(0, 12) }, key, data.slice(12));
    return new TextDecoder().decode(pt);
  } catch {
    throw new Error("رمزگشایی توکن ناموفق بود (VAULT_KEY عوض شده؟). سرویس را دوباره /connect کن.");
  }
}

// ==================== اتصال به سرویس‌ها ====================

const isReadMethod = (m) => ["GET", "HEAD"].includes(String(m || "GET").toUpperCase());

async function listServices(env) {
  const r = await env.DB.prepare("SELECT name, base_url FROM credentials ORDER BY name").all();
  return r.results;
}

async function getCredential(env, name) {
  return env.DB.prepare("SELECT * FROM credentials WHERE name = ?").bind(String(name || "").toLowerCase().trim()).first();
}

// ساخت و اعتبارسنجی درخواست؛ مدل فقط path می‌دهد و آدرس نهایی همیشه روی دامنه‌ی سرویس می‌ماند
async function buildRequest(env, a) {
  const cred = await getCredential(env, a.service);
  if (!cred) {
    const names = (await listServices(env)).map((x) => x.name).join(", ") || "هیچ‌کدام";
    return { error: `سرویس «${a.service}» متصل نیست. سرویس‌های متصل: ${names}` };
  }
  const method = String(a.method || "GET").toUpperCase();
  if (!["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"].includes(method)) return { error: `متد نامعتبر: ${method}` };

  const path = String(a.path || "");
  if (!path.startsWith("/") || path.startsWith("//") || /[\\\r\n]/.test(path)) {
    return { error: "path باید نسبی باشد و با / شروع شود." };
  }
  const base = new URL(cred.base_url);
  const basePath = base.pathname.replace(/\/$/, "");
  const u = new URL(base.origin + basePath + path);
  const withinBasePath = !basePath || u.pathname === basePath || u.pathname.startsWith(basePath + "/");
  if (u.origin !== base.origin || !withinBasePath) return { error: "آدرس نهایی با دامنه یا مسیر پایه‌ی سرویس همخوانی ندارد." };

  if (a.query && typeof a.query === "object") {
    for (const [k, v] of Object.entries(a.query).slice(0, 20)) {
      if (["string", "number", "boolean"].includes(typeof v)) u.searchParams.set(k, String(v));
    }
  }
  let bodyText = null;
  if (a.body !== undefined && a.body !== null && !isReadMethod(method)) {
    bodyText = typeof a.body === "string" ? a.body : JSON.stringify(a.body);
    if (bodyText.length > 20000) return { error: "بدنه‌ی درخواست خیلی بزرگ است." };
  }
  return { cred, method, url: u.toString(), bodyText };
}

async function execHttp(env, service, prep, approved) {
  const secret = await decryptSecret(env, prep.cred.secret_enc);
  const headers = {
    Accept: "application/json",
    "User-Agent": "telegram-ai-agent",
    [prep.cred.header]: `${prep.cred.prefix}${secret}`
  };
  if (prep.bodyText) headers["Content-Type"] = "application/json";

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 15000);
  let status = 0, text = "";
  try {    const res = await fetch(prep.url, {
      method: prep.method,
      headers,
      body: prep.bodyText || undefined,
      redirect: "manual",          // جلوگیری از ارسال توکن به دامنه‌ی دیگر
      signal: ctl.signal
    });
    status = res.status;
    text = (await res.text()).slice(0, 4000);
  } catch (e) {
    text = "خطای شبکه: " + e.message;
  } finally {
    clearTimeout(timer);
  }
  if (secret.length >= 6) text = text.split(secret).join("[REDACTED]"); // اگر سرویس توکن را برگرداند
  await env.DB.prepare(
    "INSERT INTO audit (ts, service, method, url, status, approved) VALUES (?, ?, ?, ?, ?, ?)"
  ).bind(Date.now(), service, prep.method, prep.url.slice(0, 300), status, approved ? 1 : 0).run();
  return `HTTP ${status}\n${text}`;
}

// Owner-operated MCP. No ambient credentials, model action or automatic retry.
async function mcpRead(env,chat,arg){
  if(!ownsJob(env,chat))return;
  const url=webSafeURL(env.MCP_URL);
  const allow=String(env.MCP_READ_TOOLS||"").split(",").map(s=>s.trim()).filter(Boolean);
  if(!url||url.protocol!=="https:"||url.search||url.hash||!allow.length)return "اتصال MCP فعال نیست. نشانی و ابزارهای خواندنی مجاز را تنظیم کن.";
  const name=arg.split(/\s/)[0],args=jobJSON(arg.slice(name.length).trim()||"{}",null);
  if(arg.length>3000||!args||Array.isArray(args)||typeof args!=="object"||redactRecall(arg)!==arg||name&&!allow.includes(name))return "درخواست مجاز نیست. /mcp برای فهرست";
  const version="2025-06-18",signal=AbortSignal.timeout(15000);
  const headers={"Content-Type":"application/json","Accept":"application/json, text/event-stream"};
  if(env.MCP_TOKEN)headers.Authorization="Bearer "+env.MCP_TOKEN;
  async function rpc(method,params,id){
    const res=await fetch(url.href,{method:"POST",headers:{...headers},redirect:"error",signal,body:JSON.stringify({jsonrpc:"2.0",method,params,id})});
    if(!res.ok)throw Error("transport");
    if(!id){await res.body?.cancel();return}
    const data=JSON.parse(await readLimitedBody(res,128000));
    if(data?.id!==id||data.jsonrpc!=="2.0"||data.error||!data.result)throw Error("response");
    if(id===1){
      if(data.result.protocolVersion!==version||!data.result.capabilities?.tools)throw Error("unsupported");
      headers["MCP-Protocol-Version"]=version;
      const session=res.headers.get("mcp-session-id");
      if(session)headers["Mcp-Session-Id"]=session;
    }
    return data.result;
  }
  try{
    await rpc("initialize",{protocolVersion:version,capabilities:{},clientInfo:{name:"Ghaem",version:"1.0"}},1);
    await rpc("notifications/initialized",{});
    const tools=(await rpc("tools/list",{},2)).tools.filter(t=>allow.includes(t.name)&&t.annotations?.readOnlyHint===true);
    if(!name)return tools.map(t=>t.name).join("\n")||"ابزار خواندنی پیدا نشد.";
    if(!tools.some(t=>t.name===name))return "ابزار خواندنی مجاز نیست.";
    const r=await rpc("tools/call",{name,arguments:args},3);
    if(r.isError)throw Error("tool");
    const text=r.content.filter(x=>x.type==="text").map(x=>x.text).join("\n");
    return "داده خارجی · "+name+"\n"+fitText(redactRecall(text),3200);
  }catch{return "پاسخ معتبر MCP دریافت نشد."}
}
