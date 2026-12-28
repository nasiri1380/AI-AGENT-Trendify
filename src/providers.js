// ==================== توابع کمکی ====================

// KayaAI uses only the confirmed DeepSeek model; other providers are fallback routes.
const GROQ_API_URL = "https://api.groq.com/openai/v1/chat/completions";
const GROQ_MODEL_DEFAULT = "qwen/qwen3.8-27b";
const BYNARA_API_URL = "https://router.bynara.id/v1/chat/completions";
const BYNARA_MODEL_DEFAULT = "glm-5.3-flash-free";
const XKIRO_BASE = "https://api.xkiro.com/v1";
const MODEL_ORDER = ["deepseek","qwen","groq","bynara","xkiro"];
const MODEL_PREF_KEY = "model_preference";
function validModelPreference(value){return value==="auto"||MODEL_ORDER.includes(value)}
function orderedModels(preference){return MODEL_ORDER.includes(preference)?[preference,...MODEL_ORDER.filter(id=>id!==preference)]:[...MODEL_ORDER]}
async function modelPreference(env){
  const value=await getSetting(env,MODEL_PREF_KEY).catch(()=>"auto");
  const configured=({workers_ai:"qwen",kaya:"deepseek",deepseek:"deepseek",groq:"groq",bynara:"bynara",xkiro:"xkiro"})[env.AI_PRIMARY_PROVIDER];
  return validModelPreference(value)?value:configured||"auto";
}
async function loadModelRoutes(env){
  const rows=await env.DB.prepare("SELECT provider,secret_enc,enabled FROM model_settings").all().catch(()=>({results:[]}));
  const map=new Map((rows.results||[]).map(x=>[x.provider,x]));
  const routes=[
    {id:"deepseek",name:"DeepSeek / KayaAI",short:"DeepSeek",provider:"KayaAI",event:"KayaAI / DeepSeek",model:env.KAYA_MODEL||KAYA_MODEL_DEFAULT,envKey:env.KAYA_API_KEY,role:"اصلی",vision:false},
    {id:"qwen",name:"Workers AI / Qwen",short:"Workers AI",provider:"Cloudflare Workers AI",event:"Workers AI / Qwen",model:env.AI_PRIMARY_MODEL||WORKERS_AI_MODEL_DEFAULT,envKey:!!(env.AI&&typeof env.AI.run==="function"),role:"پشتیبان اول",vision:true},
    {id:"groq",name:"Groq / Qwen",short:"Groq",provider:"Groq",event:"Groq",model:GROQ_MODEL_DEFAULT,envKey:env.GROQ_API_KEY,role:"پشتیبان دوم",vision:true},
    {id:"bynara",name:"Bynara / GLM",short:"Bynara",provider:"Bynara",event:"Bynara",model:BYNARA_MODEL_DEFAULT,envKey:env.BYNARA_API_KEY,role:"پشتیبان سوم",vision:false},
    {id:"xkiro",name:"xKiro",short:"xKiro",provider:"xKiro",event:"xKiro",model:env.XKIRO_MODEL||"cohere/command-a",envKey:env.XKIRO_API_KEY,role:"پشتیبان چهارم",vision:false}
  ];
  return Promise.all(routes.map(async route=>{
    const row=map.get(route.id);
    const override=route.id!=="qwen"&&row?.secret_enc?await decryptSecret(env,row.secret_enc).catch(()=>""):"";
    const key=override||route.envKey||"";
    const enabled=row?.enabled!==0;
    const selected=await getSetting(env,"model_selected_"+route.id).catch(()=>null);
    const model=typeof selected==="string"&&selected.length<=200?selected:route.model;
    let vision=route.vision,capabilities={};
    try{
      const catalog=JSON.parse(await getSetting(env,"model_catalog_"+route.id)||"null");
      const match=Array.isArray(catalog?.models)?catalog.models.find(x=>x.id===model):null;
      if(match)capabilities={...match.capabilities,context:match.contextLength};
      if(typeof match?.vision==="boolean")vision=match.vision;
    }catch{}
    return {...route,model,vision,capabilities:{...capabilities,vision},key,enabled,ready:enabled&&!!key,keySource:override?"vault":route.envKey?(route.id==="qwen"?"binding":"environment"):"missing"};
  }));
}
const MODEL_CATALOG_TTL_MS=6*60*60*1000;
function normalizeProviderModels(payload,defaultVisionIds=[]){
  let rows=Array.isArray(payload)?payload:payload?.data??payload?.models??payload?.result?.data??payload?.result?.models??payload?.result;
  if(!Array.isArray(rows))return [];
  const models=[],seen=new Set();
  for(const item of rows.slice(0,500)){
    const id=typeof item==="string"?item:String(item?.id||item?.model||item?.name||"").trim();
    if(!id||id.length>200||seen.has(id))continue;
    seen.add(id);
    const modalities=[...(Array.isArray(item?.input_modalities)?item.input_modalities:[]),...(Array.isArray(item?.architecture?.input_modalities)?item.architecture.input_modalities:[]),...(Array.isArray(item?.modalities)?item.modalities:[])].map(x=>String(x).toLowerCase());
    const vision=typeof item?.vision==="boolean"?item.vision:typeof item?.capabilities?.vision==="boolean"?item.capabilities.vision:modalities.length?modalities.some(x=>x.includes("image")):defaultVisionIds.includes(id);
    const capabilities={};
    for(const k of ["tools","json","streaming","reasoning"])if(typeof item?.capabilities?.[k]==="boolean")capabilities[k]=item.capabilities[k];
    models.push({id,...(Object.keys(capabilities).length?{capabilities}:{}),name:String(item?.name||item?.display_name||id).slice(0,200),vision,contextLength:Number(item?.context_window||item?.context_length||item?.max_input_tokens)||null});
  }
  return models.sort((a,b)=>a.id.localeCompare(b.id)).slice(0,250);
}
async function requestModelCatalog(url,key,extraHeaders={},defaultVisionIds=[]){
  const ctl=new AbortController(),timer=setTimeout(()=>ctl.abort("model catalog timeout"),12000);
  try{
    const response=await fetch(url,{method:"GET",redirect:"manual",headers:{...(key?{Authorization:"Bearer "+key}:{}),Accept:"application/json","User-Agent":"telegram-ai-agent",...extraHeaders},signal:ctl.signal});
    if(!response.ok)throw new Error("HTTP "+response.status);
    const payload=await response.json();
    const models=normalizeProviderModels(payload,defaultVisionIds);
    if(!models.length)throw new Error("empty model list");
    return models;
  }finally{clearTimeout(timer)}
}
async function refreshProviderModelCatalog(env,provider,force=false){
  const route=(await loadModelRoutes(env)).find(x=>x.id===provider);
  if(!route)return {provider,ok:false,error:"ارائه‌دهنده نامعتبر است",models:[]};
  const cacheKey="model_catalog_"+provider;
  let cached=null;try{cached=JSON.parse(await getSetting(env,cacheKey)||"null")}catch{}
  if(!force&&cached?.fetchedAt&&Date.now()-cached.fetchedAt<MODEL_CATALOG_TTL_MS&&Array.isArray(cached.models))return {provider,ok:true,cached:true,models:cached.models};
  if(!route.ready&&provider!=="xkiro")return {provider,ok:false,cached:!!cached?.models?.length,error:"اتصال ارائه‌دهنده آماده نیست",models:cached?.models||[{id:route.model,name:route.model,vision:route.vision}]};
  try{
    let models=[];
    if(provider==="groq")models=await requestModelCatalog("https://api.groq.com/openai/v1/models",route.key,{},["qwen/qwen3.8-27b"]);
    else if(provider==="xkiro")models=(await requestModelCatalog(XKIRO_BASE+"/models",null)).filter(m=>/^[a-z0-9._-]+\/[a-z0-9._:-]+$/i.test(m.id));
    else if(provider==="bynara")models=await requestModelCatalog("https://router.bynara.id/v1/models",route.key);
    else if(provider==="deepseek"){
      const configured=new URL(env.KAYA_API_URL||KAYA_API_URL_DEFAULT);
      const path=configured.pathname.replace(/\/chat\/completions\/?$/i,"/models");
      const candidates=[new URL(path,configured.origin).toString(),new URL("/v1/models",configured.origin).toString()];
      let last;for(const endpoint of [...new Set(candidates)]){try{models=await requestModelCatalog(endpoint,route.key,{},[]);break}catch(e){last=e}}
      if(!models.length)throw last||new Error("catalog unavailable");
    }else if(provider==="qwen"){
      const credential=await getCredential(env,"cloudflare");
      const account=String(env.CF_ACCOUNT_ID||(await getSetting(env,"cf_account_id"))||"");
      let token=env.CF_API_TOKEN||"",header="Authorization",prefix="Bearer ",base="https://api.cloudflare.com/client/v4";
      if(credential){
        const parsed=new URL(credential.base_url);
        if(parsed.protocol!=="https:"||parsed.hostname!=="api.cloudflare.com")throw new Error("Cloudflare API base is not trusted");
        base=parsed.origin+parsed.pathname.replace(/\/$/,"");
        token=await decryptSecret(env,credential.secret_enc);
        header=credential.header||"Authorization";prefix=credential.prefix??"Bearer ";
      }
      if(!token||!account)throw new Error("برای فهرست Workers AI، اتصال Cloudflare با مجوز Workers AI Metadata Read و CF_ACCOUNT_ID لازم است");
      models=await requestModelCatalog(base+"/accounts/"+encodeURIComponent(account)+"/ai/models",token,{[header]:prefix+token},["@cf/qwen/qwen3.8-27b"]);
    }
    if(!models.length)throw new Error("مدلی از ارائه‌دهنده دریافت نشد");
    await setSetting(env,cacheKey,JSON.stringify({fetchedAt:Date.now(),models,error:""}));
    return {provider,ok:true,cached:false,models};
  }catch(error){
    const safe=String(error?.message||error).slice(0,180);
    if(cached?.models?.length){
      cached.error="به‌روزرسانی ناموفق؛ فهرست قبلی حفظ شد";
      await setSetting(env,cacheKey,JSON.stringify(cached)).catch(()=>{});
      return {provider,ok:false,cached:true,error:cached.error,models:cached.models};
    }
    const fallback={fetchedAt:0,models:[{id:route.model,name:route.model,vision:route.vision}],error:safe};
    await setSetting(env,cacheKey,JSON.stringify(fallback)).catch(()=>{});
    return {provider,ok:false,error:safe,models:fallback.models};
  }
}
async function modelSnapshot(env){
  const [routes,preferred]=await Promise.all([loadModelRoutes(env),modelPreference(env)]);
  const route=orderedModels(preferred),availableRoute=route.filter(id=>routes.find(r=>r.id===id)?.ready);
  const items=await Promise.all(routes.map(async r=>{
    let catalog=null;try{catalog=JSON.parse(await getSetting(env,"model_catalog_"+r.id)||"null")}catch{}
    let models=Array.isArray(catalog?.models)?catalog.models:[];
    if(!models.some(x=>x.id===r.model))models=[{id:r.model,name:r.model,vision:r.vision},...models];
    return {id:r.id,name:r.name,role:r.role,model:r.model,models,catalogError:catalog?.error||"",catalogFetchedAt:catalog?.fetchedAt||null,enabled:r.enabled,keyConfigured:!!r.key,keySource:r.keySource,ready:r.ready,vision:r.vision};
  }));
  return {preferred,route,defaultRoute:MODEL_ORDER,availableRoute,active:availableRoute[0]||null,items};
}
async function rawModelRoute(env,route,messages,opts){
  const modelOpts={...opts,model:route.model};
  if(route.custom)return callProvider({url:route.url,key:route.key,model:route.model,adapter:route.id,stream:route.capabilities.stream},messages,opts,1);
  if(route.id==="deepseek")return callProvider({url:env.KAYA_API_URL||KAYA_API_URL_DEFAULT,key:route.key,model:route.model},messages,opts,1);
  if(route.id==="qwen")return callWorkersAI(env,messages,modelOpts);
  if(route.id==="groq")return callGroq(route.key,messages,modelOpts);
  if(route.id==="xkiro")return callProvider({url:XKIRO_BASE+"/chat/completions",key:route.key,model:route.model,xkiro:true},messages,opts,1);
  if(route.id==="bynara")return callBynara(route.key,messages,modelOpts);
  return AI_ERR+" invalid provider";
}
async function probeModelRoute(env,route){
  const started=Date.now(),trace={primary:route.model,provider:route.provider};
  if(!route.ready)return {ok:false,model:route.model,provider:route.name,ms:0,text:"provider غیرفعال یا تنظیمات کامل نیست"};
  const messages=[{role:"user",content:"Reply with exactly OK."}];
  let value;
  try{value=await invokeModelRoute(env,route,messages,{max_tokens:route.id==="groq"?128:route.id==="qwen"?512:1024,temperature:0,timeout_ms:20000,trace})}
  catch{value=AI_ERR+" provider request failed";}
  const ok=!isAIError(value),ms=Date.now()-started;
  await recordDashboardUsage(env,trace,ok,ms);
  await recordProviderEvent(env,route.event,route.model,ok,ms,value);
  return {ok,model:route.model,provider:route.name,ms,text:ok?"پاسخ دریافت شد":String(value).slice(AI_ERR.length+1,AI_ERR.length+151)};
}

const WORKERS_AI_MODEL_DEFAULT = "@cf/qwen/qwen3.8-27b";
const KAYA_API_URL_DEFAULT = "https://kayaai.ir/api/chat/completions";
const KAYA_MODEL_DEFAULT = "deepseek/deepseek-v4-flash";
const FALLBACK_VARS = ["AI_FALLBACK_URL", "AI_FALLBACK_KEY", "AI_FALLBACK_MODEL"];
let primarySkipUntil = 0;
let kayaDeepSeekSkipUntil = 0;

function recordModelTokens(opts,usage){
  if(!opts.trace||!usage)return;
  const p=Math.max(0,Math.min(10000000,Number(usage.prompt_tokens??usage.input_tokens)||0));
  const c=Math.max(0,Math.min(10000000,Number(usage.completion_tokens??usage.output_tokens)||0));
  opts.trace.usage={prompt_tokens:Math.round(p),completion_tokens:Math.round(c),total_tokens:Math.round(Math.max(0,Math.min(20000000,Number(usage.total_tokens)||p+c)))};
}
async function recordDashboardUsage(env, trace, ok, elapsedMs) {
  try {
    if (!env.DB) return;
    const day = new Date().toISOString().slice(0, 10);
    const model = String(trace.primary || trace.fallback || trace.route || "unknown").slice(0, 120);
    const success = ok ? 1 : 0;
    const ms = Math.max(0, Math.min(120000, Math.round(elapsedMs || 0)));
    await env.DB.prepare(
      "INSERT INTO usage_daily (day, model, requests, ok, fail, ms_total, ms_max,prompt_tokens,completion_tokens,total_tokens) VALUES (?, ?, 1, ?, ?, ?, ?,?,?,?) " +
      "ON CONFLICT(day, model) DO UPDATE SET requests = requests + 1, ok = ok + excluded.ok, fail = fail + excluded.fail, ms_total = ms_total + excluded.ms_total, ms_max = MAX(ms_max, excluded.ms_max), prompt_tokens=prompt_tokens+excluded.prompt_tokens,completion_tokens=completion_tokens+excluded.completion_tokens,total_tokens=total_tokens+excluded.total_tokens"
    ).bind(day, model, success, success ? 0 : 1, ms, ms,trace.usage?.prompt_tokens||0,trace.usage?.completion_tokens||0,trace.usage?.total_tokens||0).run();
  } catch (e) {
    console.warn("usage metric write failed", String(e?.message || e).slice(0, 160));
  }
}

async function recordProviderEvent(env,provider,model,ok,elapsedMs,result) {
  try {
    let errorCode=null;
    if(!ok){
      const message=String(result||"");
      const http=message.match(/HTTP\s+\d{3}/i);
      errorCode=/completion token limit/i.test(message)?"completion_limit":http?http[0].toUpperCase():/timeout/i.test(message)?"timeout":/network/i.test(message)?"network":/cooling down/i.test(message)?"cooldown":/disabled|missing|unavailable/i.test(message)?"disabled":"provider_error";
    }
    await env.DB.prepare("INSERT INTO provider_events(ts,provider,model,ok,latency_ms,error_code) VALUES(?,?,?,?,?,?)")
      .bind(Date.now(),String(provider).slice(0,80),String(model).slice(0,120),ok?1:0,Math.max(0,Math.min(120000,Math.round(elapsedMs||0))),errorCode).run();
  } catch(e) { console.warn("provider event write failed",String(e?.message||e).slice(0,120)); }
}

async function callAI(env, messages, opts = {}) {
  const started = Date.now();
  const trace = opts.trace || {};
  delete trace.cost; delete trace.usage; delete trace.primary; delete trace.fallback; delete trace.provider; delete trace.route; delete trace.preferred; delete trace.used; delete trace.didFallback;
  try {
    const deadline=Number(opts.deadline_ms)||started+Math.max(15000,Math.min(60000,(Number(opts.timeout_ms)||12000)*3));
    const result = await callAIInner(env, messages, { ...opts, trace, deadline_ms:deadline });
    await recordDashboardUsage(env, trace, !isAIError(result), Date.now() - started);
    return result;
  } catch (e) {
    await recordDashboardUsage(env, trace, false, Date.now() - started);
    throw e;
  }
}

async function callAIInner(env, messages, opts = {}) {
  const hasImage=messages.some(m=>Array.isArray(m.content)&&m.content.some(part=>part?.type==="image_url"||part?.type==="input_image"));
  const [routes,preferred]=await Promise.all([loadModelRoutes(env),modelPreference(env)]);
  let order=await smartOrder(env,orderedModels(preferred).map(id=>routes.find(r=>r.id===id)).filter(r=>!hasImage||r.vision),preferred,opts.task_kind);
  if(preferred==="auto"){
    if(opts.shortChat&&order.some(r=>r.id==="qwen"&&r.ready))order.sort((a,b)=>Number(b.id==="qwen")-Number(a.id==="qwen"));
    order=await repairOrder(env,order);
  }
  order=configuredRoutes(env,opts.task_kind,order,routes,preferred,hasImage);
  if(opts.reviewOf)order=order.slice().sort((a,b)=>Number(a.id===opts.reviewOf)-Number(b.id===opts.reviewOf));
  const failures=[],attempts=[];
  const withinBudget=()=>!opts.deadline_ms||Date.now()+500<opts.deadline_ms;
  const paused=r=>(r.id==="deepseek"&&Date.now()<kayaDeepSeekSkipUntil)||(r.id==="qwen"&&Date.now()<primarySkipUntil);
  const cooling=r=>!opts.planner_compact&&r.id!==preferred&&paused(r)&&order.some(other=>other.ready&&!paused(other));
  const missing={
    deepseek:"provider disabled or key missing",
    qwen:"provider disabled or binding unavailable",
    groq:"غیرفعال است یا کلید GROQ_API_KEY تنظیم نشده",
    xkiro:"کلید xKiro را در تنظیمات اتصال وارد و فعال کن",
    bynara:"غیرفعال است یا کلید BYNARA_API_KEY تنظیم نشده"
  };
  // A manual choice gets first priority; the remaining providers retain the
  // default order. Text-only providers never receive image requests.
  const shareBudget=opts.planner_compact||preferred!=="auto"||order.some(r=>(r.id==="bynara"||r.id==="xkiro")&&r.ready);
  let qwenFailed=false;
  for(let i=0;i<order.length;i++){
    const route=order[i];
    if(!route.ready){failures.push(route.short+": "+missing[route.id]);continue;}
    if(!withinBudget()){failures.push(route.short+": timeout: shared request deadline reached");continue;}
    if(cooling(route)){failures.push(route.short+": provider temporarily cooling down");continue;}
    const remaining=Math.max(1,order.slice(i).filter(r=>r.ready&&!cooling(r)).length);
    const routeOpts=shareBudget&&opts.deadline_ms?{...opts,timeout_ms:attemptBudget(opts.deadline_ms-Date.now()-500,remaining,opts.task_kind,Number(opts.timeout_ms))}:opts;
    const started=Date.now();
    attempts.push(route.short);
    // Prevent token accounting from a failed attempt contaminating the next model.
    if(opts.trace)delete opts.trace.usage;
    const compact=(await limitsFor(env)).mode==="eco"&&!opts.planner_protocol;
    let input=messages;
    let packed=packContext(input,route.id,compact);
    if(route.id==="groq"&&!hasImage&&byteSize(JSON.stringify(packed))>18000){
      packed=packContext(input,route.id,true);
    }
    if(route.capabilities?.context&&estimateInput(packed)+(routeOpts.max_tokens||1500)>route.capabilities.context){
      failures.push(route.short+": context limit");continue;
    }
    let result=await invokeModelRoute(env,route,packed,routeOpts);
    let resized=false;
    if(isAIError(result)&&/HTTP 413|context_length_exceeded/i.test(result)&&withinBudget()&&!hasImage){
      if(route.id==="groq"&&opts.smallerSystem&&input[0]?.role==="system"){
        const smaller=opts.smallerSystem();
        if(byteSize(smaller)<byteSize(input[0].content))input=[{...input[0],content:smaller},...input.slice(1)];
      }
      const reduced=packContext(input,route.id,true,route.id==="groq"?12000:undefined);
      const smaller=byteSize(JSON.stringify(reduced))<byteSize(JSON.stringify(packed));
      const lowerOutput=route.id==="groq"&&(routeOpts.max_tokens||1500)>1200;
      if(smaller||lowerOutput){
        await recordProviderEvent(env,route.event,route.model,false,Date.now()-started,result);
        resized=true;
        packed=smaller?reduced:packed;
        result=await invokeModelRoute(env,route,packed,lowerOutput?{...routeOpts,max_tokens:1200}:routeOpts);
      }
    }
    if(!resized&&isAIError(result)&&/completion token limit/i.test(result)&&!hasImage&&opts.deadline_ms-Date.now()>5000){
      await repairCount(env,"completion","retry");
      const retry=[...packed,{role:"user",content:"The response exceeded the output limit. Give a shorter complete response to the original request, preserving its required format. Do not omit closing delimiters."}];
      result=await invokeModelRoute(env,route,retry,{...routeOpts,timeout_ms:Math.min(9000,opts.deadline_ms-Date.now()),max_tokens:Math.min(6000,Math.max(1200,(opts.max_tokens||1500)*2))});
      await repairCount(env,"completion",isAIError(result)?"exhausted":"recovered");
    }
    if(isAIError(result)&&result.includes("/budget"))return result;
    let protocolInvalid=false;
    if(opts.planner_protocol&&!isAIError(result)){
      const parsed=parseJSON(result),types=["read","answer","clarify","execute","draft"];
      if(!parsed||(!types.includes(parsed.type)&&!PLANNER_READ_ACTIONS.has(parsed.action)&&!PLANNER_WRITE_ACTIONS.has(parsed.action)&&!["create_event","create_routine","list","availability","suggest","clarify"].includes(parsed.action))){protocolInvalid=true;result=AI_ERR+" invalid planner protocol";}else if(plannerCalendarAnswerIssue(parsed.answer,opts.planner_verified_dates,!!opts.planner_strict_date_answer)){protocolInvalid=true;result=AI_ERR+" planner date contradicts verified calendar";}
    }
    const ok=!isAIError(result);
    await recordProviderEvent(env,route.event,route.model,ok,Date.now()-started,result);
    if(EXPERIENCE_KINDS.includes(opts.task_kind))await recordExperience(env,"model",route.id,opts.task_kind,ok,Date.now()-started);
    if(route.id==="deepseek"&&!protocolInvalid)kayaDeepSeekSkipUntil=ok?0:Date.now()+60000;
    if(route.id==="qwen"){qwenFailed=!ok&&!protocolInvalid;if(ok)primarySkipUntil=0;}
    if(!ok){failures.push(route.short+": "+String(result).slice(AI_ERR.length+1,AI_ERR.length+220));continue;}
    if(qwenFailed)primarySkipUntil=Date.now()+60000;
    if(opts.trace){
      opts.trace.primary=route.model;
      opts.trace.provider=route.provider;
      opts.trace.route=attempts.join(" → ")+(hasImage?" (vision fallback)":"");
      opts.trace.preferred=preferred;
      opts.trace.used=route.id;
      opts.trace.didFallback=route.id!==(preferred==="auto"?order.find(x=>x.ready)?.id:preferred);
      if(route.id==="groq"||route.id==="bynara")opts.trace.fallback=WORKERS_AI_MODEL_DEFAULT;
    }
    if(failures.length)await setSetting(env,"fallback_event",JSON.stringify({ts:Date.now(),reason:failures.join(" | ").slice(0,700),provider:route.id})).catch(()=>{});
    return result;
  }
  if(opts.trace){
    opts.trace.route=hasImage?"vision fallbacks failed":order.map(r=>r.short).join(" → ")+" (all failed)";
    opts.trace.primary="unavailable";
    opts.trace.preferred=preferred;
  }
  return AI_ERR+" همه مسیرهای مدل ناموفق بودند: "+failures.join(" | ").slice(0,900);
}

async function callWorkersAI(env, messages, opts = {}) {
  const model = opts.model || env.AI_PRIMARY_MODEL || WORKERS_AI_MODEL_DEFAULT;
  let timer;
  try {
    const inference = env.AI.run(model, {
      messages,
      temperature: opts.temperature ?? 0.7,
      max_completion_tokens: opts.max_tokens ?? 1500,
      reasoning_effort: env.AI_REASONING_EFFORT || "low"
    });
    const timeoutMs = Math.max(1, Math.min(30000, Number(opts.timeout_ms) || 20000, opts.deadline_ms?opts.deadline_ms-Date.now():30000));
    const result = await Promise.race([
      inference,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("Workers AI inference timeout")), timeoutMs);
      })
    ]);
    recordModelTokens(opts,result?.usage);
    const message = result?.choices?.[0]?.message;
    const rawContent = message?.content ?? result?.response ?? result?.generated_text;
    const content = typeof rawContent === "string"
      ? rawContent
      : Array.isArray(rawContent)
        ? rawContent.map((part) => typeof part === "string" ? part : (part?.text || part?.content || "")).join("\n")
        : "";
    if (content.trim() && !["length","max_tokens"].includes(result?.choices?.[0]?.finish_reason||result?.finish_reason)) {recordModelTokens(opts,result?.usage);return content;}
    if (message?.tool_calls?.length) {
      return `${AI_ERR} Workers AI returned native tool_calls without text; Trendify expects its ###TOOL### text protocol`;
    }
    if(["length","max_tokens"].includes(result?.choices?.[0]?.finish_reason||result?.finish_reason)){
      recordModelTokens(opts,result?.usage);
      return `${AI_ERR} Workers AI completion token limit reached before a final answer`;
    }
    return `${AI_ERR} Workers AI returned an empty or unsupported response`;
  } catch (e) {
    const message = /timeout/i.test(String(e?.message||e))?"timeout":"provider unavailable";
    return `${AI_ERR} Workers AI ${/timeout/i.test(message) ? "timeout" : "inference"}: ${message.slice(0, 260)}`;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// Fixed Groq endpoint: never send a Groq key to any configured/legacy Gemini URL.
// Use the model-specific OpenAI-compatible completion field and a predictable
// non-reasoning mode so short probes and the agent's text tool protocol work.
async function callGroq(key,messages,opts={}){
  return callProvider({url:GROQ_API_URL,key,model:opts.model||GROQ_MODEL_DEFAULT,effort:"none",groq:true},messages,opts,1);
}

// Bynara uses the documented OpenAI-compatible endpoint and max_tokens.
async function callBynara(key,messages,opts={}){
  return callProvider({url:BYNARA_API_URL,key,model:opts.model||BYNARA_MODEL_DEFAULT,bynara:true},messages,opts,1);
}

async function callProvider(cfg, messages, opts, attempts) {
  let last = "";
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const body = {
        model: cfg.model,
        messages,
        temperature: opts.temperature ?? 0.7,
        ...(cfg.groq ? {max_completion_tokens:opts.max_tokens??1500} : {max_tokens:opts.max_tokens??1500})
      };
      if (cfg.effort) body.reasoning_effort = cfg.effort;
      if (!cfg.url || !cfg.key || !cfg.model) {
        last = "configuration: AI endpoint, key, or model is missing";
        break;
      }
      const ctl = new AbortController();
      const timeoutMs = Math.max(1, Math.min(20000, Number(opts.timeout_ms) || 20000, opts.deadline_ms?opts.deadline_ms-Date.now():20000));
      const timer = setTimeout(() => ctl.abort("provider timeout"), timeoutMs);
      let res, text;
      try {
        res = await fetch(cfg.url, {
          method: "POST",
          headers: cfg.adapter==="anthropic"?{"x-api-key":cfg.key,"anthropic-version":"2023-06-01","Content-Type":"application/json"}:{ Authorization: `Bearer ${cfg.key}`, "Content-Type": "application/json" },
          body: JSON.stringify(cfg.adapter==="anthropic"?anthropicBody(body):cfg.stream?{...body,stream:true}:body),
          signal: ctl.signal,
          redirect:"manual"
        });
        if((cfg.groq||cfg.bynara||cfg.xkiro) && res.status>=300 && res.status<400){
          last="HTTP "+res.status+": "+(cfg.xkiro?"xKiro":cfg.bynara?"Bynara":"Groq")+" redirect refused";
          break;
        }
        text = await res.text();
      } finally {
        clearTimeout(timer);
      }
      let data = null;
      try { data = normalizedCompletion(text,cfg.adapter); } catch {}
      recordModelTokens(opts,data?.usage);
      const message = data?.choices?.[0]?.message;
      const rawContent = message?.content;
      const content = typeof rawContent === "string"
        ? rawContent
        : Array.isArray(rawContent)
          ? rawContent.map((part) => typeof part === "string" ? part : (part?.text || part?.content || "")).join("\n")
          : "";
      if(res.ok&&message?.tool_calls?.length&&["tool_calls","tool_use","stop"].includes(data?.choices?.[0]?.finish_reason)){
        const request=nativeRequest(message.tool_calls);
        if(request)return request;
      }
      if (res.ok && !message?.tool_calls?.length && content.trim() && !["length","max_tokens","content_filter"].includes(data?.choices?.[0]?.finish_reason)) {recordModelTokens(opts,data?.usage);return content;}
      if (res.ok && message?.tool_calls?.length) {
        last = "provider returned native tool_calls, but no compatible tool-call payload was supplied";
      } else if(res.ok && ["length","max_tokens"].includes(data?.choices?.[0]?.finish_reason)){
        recordModelTokens(opts,data?.usage);
        last="completion token limit reached before a final answer";
      } else if(res.ok){
        last="provider returned an empty or unsupported final response";
      } else {
        // Do not leak raw upstream JSON (it can include reasoning or private data).
        last=`HTTP ${res.status}: ${res.status===401||res.status===403?"invalid key or access denied":res.status===402?"payment required or insufficient credits":res.status===429?"rate limited":"model provider request failed"}`;
      }
    } catch (e) {
      last = e?.name === "AbortError" || String(e?.message || "").includes("timeout")
        ? "timeout: model provider exceeded request deadline"
        : cfg.xkiro ? "network: xKiro request failed" : cfg.bynara ? "network: Bynara request failed" : "network: provider request failed";
    }
    if (attempt < attempts - 1) await new Promise((r) => setTimeout(r, 700));
  }
  console.error("AI_ERROR", last);
  return `${AI_ERR} ${last}`;
}

function parseJSON(raw) {
  try {
    const cleaned = String(raw).replace(/<think>[\s\S]*?<\/think>/g, "").replace(/```json|```/g, "").trim();
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start < 0 || end < start) return null;
    return JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    return null;
  }
}

async function getSetting(env, key) {
  const r = await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first();
  return r ? r.value : null;
}

async function setSetting(env, key, value) {
  await env.DB.prepare(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  ).bind(key, value).run();
}

async function saveMessage(env, chatId, role, content) {
  await env.DB.prepare(
    "INSERT INTO messages (chat_id, role, content, created_at) VALUES (?, ?, ?, ?)"
  ).bind(chatId, role, content, Date.now()).run();
  // Preserve bounded, redacted excerpts before old messages are trimmed.
  if(role==="assistant")await archiveOldMessages(env,chatId);
}

async function typing(env, chatId) {
  return fetch(`https://api.telegram.org/bot${env.TELEGRAM_TOKEN}/sendChatAction`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, action: "typing" })
  });
}
