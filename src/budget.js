// Per-invocation state never lives on the shared Workers env.
const usageProfiles={
 eco:{tokens:120000,turn:30000,web:10,burst:3,images:3,speech:15,embeddings:25,label:"اقتصادی"},
 balanced:{tokens:300000,turn:60000,web:30,burst:6,images:8,speech:40,embeddings:80,label:"متعادل"},
 max:{tokens:900000,turn:150000,web:100,burst:15,images:25,speech:100,embeddings:200,label:"حداکثر قدرت"}
};
function usageScope(env){
  return Object.assign(Object.create(env),{meter:{spent:{},pending:new Map()}});
}
async function limitsFor(env){
  if(!env.meter)return {mode:"balanced",...usageProfiles.balanced};
  return env.meter.limits??=(async()=>{
    const cfg=jobJSON(await getSetting(env,"budget_config"),null);
    const mode=Object.hasOwn(usageProfiles,cfg?.mode)?cfg.mode:"balanced";
    return {mode,...usageProfiles[mode],...cfg?.custom};
  })();
}
function usageDay(){return new Date(Date.now()+12600000).toISOString().slice(0,10)}
const resourceNames={tokens:"توکن متن",web:"درخواست Tavily",images:"تصویر",speech:"پردازش صوت",embeddings:"بردارسازی"};
async function reserveCost(env,kind,n=1){
  if(!env.meter)return async()=>{};
  const cfg=await limitsFor(env),day=usageDay(),m=env.meter.spent;
  const per={tokens:cfg.turn,web:cfg.burst,images:1,speech:3,embeddings:6}[kind];
  const error=()=>Error("سقف "+resourceNames[kind]+" برای این درخواست یا امروز کافی نیست. /budget");
  if(!Number.isSafeInteger(n)||n<1||(m[kind]||0)+n>per||n>cfg[kind])throw error();
  m[kind]=(m[kind]||0)+n;
  let result;
  try{
    result=await env.DB.prepare("INSERT INTO budget_daily(day,kind,spent,calls) VALUES(?,?,?,1) ON CONFLICT(day,kind) DO UPDATE SET spent=spent+excluded.spent,calls=calls+1 WHERE spent+excluded.spent<=?").bind(day,kind,n,cfg[kind]).run();
  }catch{m[kind]-=n;throw Error("ثبت سهمیه ممکن نشد. /budget")}
  if(!result.meta?.changes){m[kind]-=n;throw error()}
  let settled=false;
  return async actual=>{
    if(settled||!Number.isSafeInteger(actual)||actual<0)return;
    settled=true;
    const diff=actual-n;
    try{
      await env.DB.prepare("UPDATE budget_daily SET spent=spent+?,reported=reported+? WHERE day=? AND kind=?").bind(diff,actual,day,kind).run();
      m[kind]+=diff;
    }catch{ /* Retain the original reservation if accounting is unavailable. */ }
  };
}
function estimateInput(messages){
  let size=0,images=0;
  for(const m of messages){
    const parts=Array.isArray(m.content)?m.content:[m.content];
    for(const p of parts){
      if(p?.type==="image_url"||p?.type==="input_image"){images++;continue}
      size+=byteSize(typeof p==="string"?p:JSON.stringify(p??""));
    }
  }
  return Math.ceil(size/2)+images*2400+messages.length*8+32;
}
async function invokeModelRoute(env,route,messages,opts){
  if(env.AI_DAILY_MICRO_USD&&!env.meter)env=usageScope(env);
  if(!env.meter)return rawModelRoute(env,route,messages,opts);
  const trace=opts.trace||{};
  delete trace.usage;
  let settle;
  try{settle=await reserveCost(env,"tokens",estimateInput(messages)+(opts.max_tokens??1500))}
  catch(e){return AI_ERR+" "+e.message}
  let price;
  try{price=await reserveModelPrice(env,route,estimateInput(messages)*2+(opts.max_tokens??1500))}
  catch{await settle(0);return AI_ERR+" هزینه یا تعرفه مجاز نیست. /budget"}
  let answer;
  try{answer=await rawModelRoute(env,route,messages,{...opts,trace});return answer}
  finally{
    const rejected=answer&&isAIError(answer)&&/^HTTP (401|402|403|413|429)\b/.test(answer.slice(AI_ERR.length).trim());
    if(trace.usage?.total_tokens>0)await settle(trace.usage.total_tokens);
    else if(rejected)await settle(0);
    if(price)await price(trace);
  }
}
async function budgetStatus(env){
  const cfg=await limitsFor(env);
  const rows=(await env.DB.prepare("SELECT * FROM budget_daily WHERE day=?").bind(usageDay()).all()).results;
  const lines=Object.entries(resourceNames).map(([k,label])=>{
    const r=rows.find(x=>x.kind===k);
    return label+" · "+(r?.spent||0).toLocaleString("fa-IR")+" از "+cfg[k].toLocaleString("fa-IR")+(k==="tokens"?"\nگزارش‌شده توسط مدل‌ها "+(r?.reported||0)+" · سایر مصرف‌ها برآوردی است":"");
  });
  if(env.AI_DAILY_MICRO_USD)lines.push("هزینه مدل‌ها به میکرودلار · "+(rows.find(x=>x.kind==="micro_usd")?.spent||0)+" از "+env.AI_DAILY_MICRO_USD);
  return ["مدیریت مصرف · "+cfg.label,"امروز به وقت تهران",...lines,"سقف هر اجرا "+cfg.turn+" توکن و "+cfg.burst+" درخواست وب","/budget eco | balanced | max","تنظیم دستی با /budget set و به ترتیب توکن روز، توکن اجرا، وب روز، تصویر، صوت و بردارسازی","/budget set 300000 60000 30 8 40 80","تغییر حالت، سقف‌های دستی را جایگزین می‌کند. مصرف امروز حفظ می‌شود."].join("\n");
}
async function budgetCommand(env,chat,text){
  if(!ownsJob(env,chat)||!/^\/budget(?:@\w+)?(?:\s|$)/i.test(text))return false;
  const [,mode,...args]=normalizeReminderText(text).trim().split(/\s+/);
  let next;
  if(mode==="set"){
    const [tokens,turn,web,images,speech,embeddings]=args.map(Number);
    if(args.length!==6||args.some(x=>!/^\d+$/.test(x)||Number(x)>100000000)||turn>tokens){
      await send(env,chat,"شش عدد صحیح نامنفی بده. سقف اجرا نباید از روز بیشتر باشد. /budget");return true;
    }
    next={mode:(await limitsFor(env)).mode,custom:{tokens,turn,web,images,speech,embeddings}};
  }else if(Object.hasOwn(usageProfiles,mode)&&!args.length)next={mode};
  if(mode&&!next){await send(env,chat,"حالت نامعتبر است. /budget eco یا /budget balanced یا /budget max");return true}
  if(next){await setSetting(env,"budget_config",JSON.stringify(next));env.meter.limits=null}
  await send(env,chat,await budgetStatus(env));return true;
}
// Reuse only identical public retrieval requests, never personalized model answers.
async function webSearchRows(env,options){
  if(!env.meter)return uncachedSearchRows(env,options);
  const query=String(options.query||"").trim().replace(/\s+/g," ");
  const normalized=/["«»]|site:|https?:/i.test(query)?query:normalizeReminderText(query).replace(/^لطفا\s+/,"").replace(/\s+(?:را جستجو کن|رو سرچ کن)$/,"");
  const bypass=options.fresh||options.topic==="news"||options.time_range||/قیمت|موجودی|خبر|جدید|آخرین|امروز|لحظه|استعلام|الان|فردا|هوا|نرخ|تازه|ساعت|تومان|دلار|زنده|جدیدترین|روز|price|current|latest|stock|weather|live|news|today|now/i.test(query);
  const id="web:"+Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify({...options,query:normalized})))),b=>b.toString(16).padStart(2,"0")).join("");
  const pending=env.meter.pending;
  if(pending.has(id))return JSON.parse(JSON.stringify(await pending.get(id)));
  const work=(async()=>{
    if(!bypass&&env.VAULT_KEY){
      try{
        const row=await env.DB.prepare("SELECT data FROM source_cache WHERE id=? AND owner=? AND expires>?").bind(id,String(env.OWNER_ID),Date.now()).first();
        if(row)return JSON.parse(await decryptSecret(env,row.data));
      }catch{}
    }
    const rows=await uncachedSearchRows(env,options);
    if(!bypass&&env.VAULT_KEY&&rows.length){
      try{
        const data=await encryptSecret(env,JSON.stringify(rows));
        await env.DB.prepare("INSERT OR REPLACE INTO source_cache(id,owner,data,expires) VALUES(?,?,?,?)").bind(id,String(env.OWNER_ID),data,Date.now()+600000).run();
      }catch{}
    }
    return rows;
  })();
  pending.set(id,work);
  try{return await work}finally{pending.delete(id)}
}
