// Only registered capabilities can be scheduled. No raw SQL, URLs with credentials,
// arbitrary code, or service tokens are accepted as execution instructions.
const flowTools=new Map();
function registerStep(name,description,fields,permission,execute){
  if(flowTools.has(name))throw Error("duplicate tool");
  const write=["write","delete"].includes(permission);
  flowTools.set(name,{name,description,fields,permission,execute,write,
    timeout:write?0:14500,retries:write?0:1,idempotency:write?"receipt":"read",
    output:{ok:"boolean",data:"string",error:"string"},errors:["invalid","conflict","timeout","unavailable","unverified"]});
}
function checkedStep(step){
  const def=flowTools.get(step?.tool),a=step?.args??{};
  if(!def||!a||typeof a!=="object"||Array.isArray(a)||Object.keys(a).some(k=>!Object.hasOwn(def.fields,k)))throw Error("invalid");
  for(const [k,type] of Object.entries(def.fields)){
    if(type.endsWith("?")&&!Object.hasOwn(a,k))continue;
    const v=a[k];
    if(type.startsWith("text")?typeof v!=="string"||!v.trim()||v.length>800||redactRecall(v)!==v||/[\u202a-\u202e\u2066-\u2069]/u.test(v):
      !Number.isSafeInteger(v)||v<1)throw Error("invalid");
  }
  if(a.url&&!webSafeURL(a.url))throw Error("invalid");
  if(a.at&&!/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?(Z|[+-]\d\d:\d\d)$/.test(a.at))throw Error("invalid");
  if(a.at&&(!Number.isFinite(Date.parse(a.at))||new Date(a.at.slice(0,10)+"T00:00:00Z").toISOString().slice(0,10)!==a.at.slice(0,10)))throw Error("invalid");
  if(a.category&&!["preference","profile","goal","experience","project","knowledge","general"].includes(a.category))throw Error("invalid");
  if(a.confidence>100||a.days>3650)throw Error("invalid");
  return def;
}
function flowCatalog(){
  return [...flowTools.values()].map(d=>d.name+" "+JSON.stringify(d.fields)+" "+d.permission+" "+d.description).join("\n");
}
registerStep("clock","current local time",{},"read",({env})=>nowString(env));
registerStep("web_search","public sources",{query:"text"},"external",({env},a)=>toolWebSearch(env,a));
registerStep("read_url","public page",{url:"text",query:"text?"},"external",({env},a)=>toolReadUrl(a.url,a.query||"",env));
registerStep("history","conversation search",{query:"text"},"private",({env,scope},a)=>toolSearchHistory(env,a.query,scope));
registerStep("agenda","today's schedule",{},"private",({env})=>agendaReport(env,"today",""));
registerStep("tasks","open tasks",{},"private",({env})=>agendaReport(env,"tasks",""));
registerStep("reminders","pending reminders",{},"private",async({env,chat})=>
  (await env.DB.prepare("SELECT id,title,remind_at FROM planner_reminders WHERE chat_id=? AND sent_at IS NULL ORDER BY remind_at LIMIT 30").bind(chat).all()).results);
registerStep("memory","semantic recall or filter",{query:"text?",category:"text?"},"private",async({env,chat},a)=>{
  const found=a.query?await retrieveRecall(env,chat,a.query,{timeout_ms:2000}):null;
  const rows=(await env.DB.prepare("SELECT m.id,m.category,m.content,p.source,p.confidence,p.expires FROM memories m LEFT JOIN fact_meta p ON m.id=p.id WHERE (p.expires IS NULL OR p.expires>?) AND (? IS NULL OR m.category=?) ORDER BY m.id DESC LIMIT ?").bind(Date.now(),a.category||null,a.category||null,MAX_MEMORIES).all()).results;
  return (found?found.memories.map(x=>rows.find(y=>y.id===x.id)).filter(Boolean):rows).slice(0,12);
});
const factFields={content:"text",category:"text?",confidence:"int?",days:"int?",key:"text?"};
registerStep("remember","unique key per fact",factFields,"write",changeFact);
registerStep("correct","replace by id",{...factFields,id:"int"},"write",changeFact);
registerStep("forget","remove by id",{id:"int"},"delete",changeFact);
registerStep("remind","ISO time with offset",{title:"text",at:"text"},"write",changeReminder);
registerStep("reschedule","ISO time with offset",{id:"text",at:"text"},"write",changeReminder);
registerStep("cancel_reminder","pending only",{id:"text"},"delete",changeReminder);

async function changeFact(c,a){
  const {env,step,key}=c,db=env.DB;
  const old=a.id?await db.prepare("SELECT content FROM memories WHERE id=?").bind(a.id).first():null;
  if(a.id&&(!old||old.content!==step.before))throw Error("conflict");
  if(step.tool==="forget"){
    return [db.prepare("DELETE FROM memories WHERE id=? AND content=?").bind(a.id,old.content),
      "NOT EXISTS(SELECT 1 FROM memories WHERE id=?)",[a.id],"حافظه حذف شد · "+a.id];
  }
  const content=a.content.trim(),category=a.category||recallCategory(content);
  const slot=a.key?normalizeRecall(a.key):null;
  if(slot&&await db.prepare("SELECT 1 FROM fact_meta WHERE slot=? AND id!=?").bind(slot,a.id||0).first())throw Error("conflict");
  if(!a.id){
    const records=(await db.prepare("SELECT id,content FROM memories LIMIT ?").bind(MAX_MEMORIES).all()).results;
    if(records.some(x=>normalizeRecall(x.content)===normalizeRecall(content))||records.length>=MAX_MEMORIES)throw Error("conflict");
  }
  const stmt=a.id?db.prepare("UPDATE memories SET content=?,category=? WHERE id=? AND content=?").bind(content,category,a.id,old.content):
    db.prepare("INSERT INTO memories(content,category,created_at) VALUES(?,?,?)").bind(content,category,Date.now());
  const meta=db.prepare("INSERT INTO fact_meta(id,source,confidence,expires,slot) SELECT id,?,?,?,? FROM memories WHERE changes()=1 AND content=? AND (? IS NULL OR id=?) ON CONFLICT(id) DO UPDATE SET source=excluded.source,confidence=excluded.confidence,expires=excluded.expires,slot=coalesce(excluded.slot,slot)")
    .bind(key,a.confidence||null,a.days?Date.now()+86400000*a.days:null,slot,content,a.id||null,a.id||null);
  return [a.id?[await priorFact(env,a.id,old.content),stmt,meta]:[stmt,meta],"EXISTS(SELECT 1 FROM fact_meta p JOIN memories m ON m.id=p.id WHERE p.source=? AND m.content=?)",[key,content],"حافظه ثبت شد · "+content];
}
async function changeReminder({env,chat,step,key},a){
  const id=a.id||key,at=Date.parse(a.at),db=env.DB;
  if(a.at&&(!Number.isFinite(at)||at<=Date.now()))throw Error("invalid");
  const where=" WHERE id=? AND chat_id=? AND sent_at IS NULL AND claimed_at IS NULL AND title=? AND remind_at=?";
  const params=[id,chat,step.before?.title??"",step.before?.remind_at??0];
  if(step.tool==="cancel_reminder")return [db.prepare("DELETE FROM planner_reminders"+where).bind(...params),
    "NOT EXISTS(SELECT 1 FROM planner_reminders WHERE id=?)",[id],"یادآور لغو شد · "+id];
  const stmt=a.id?db.prepare("UPDATE planner_reminders SET remind_at=?,next_attempt_at=NULL,last_error=NULL,attempts=0"+where).bind(at,...params):
    db.prepare("INSERT INTO planner_reminders(id,chat_id,title,message,remind_at,created_at) VALUES(?,?,?,?,?,?)").bind(id,chat,a.title,a.title,at,Date.now());
  return [stmt,"EXISTS(SELECT 1 FROM planner_reminders WHERE id=? AND chat_id=? AND remind_at=? AND sent_at IS NULL)",[id,chat,at],"یادآور ثبت شد · "+id+" · "+a.at];
}
// D1 batch rolls back both mutation and receipt on lost lease, conflict or duplicate.
async function commitStep(c,def){
  const {env,key,id,lease,step}=c,db=env.DB;
  const prior=await db.prepare("SELECT result FROM flow_receipts WHERE token=?").bind(key).first();
  if(prior)return decryptSecret(env,prior.result);
  const [stmt,check,params,result]=await def.execute(c,step.args);
  const receipt=db.prepare("INSERT INTO flow_receipts(token,result) VALUES(?,CASE WHEN changes()=1 AND EXISTS(SELECT 1 FROM flows WHERE id=? AND lease=? AND status='running' AND due>?) AND "+check+" THEN ? ELSE NULL END)")
    .bind(key,id,lease,Date.now(),...params,await encryptSecret(env,result));
  await db.batch([...[stmt].flat(),receipt]);
  if(await decryptSecret(env,(await db.prepare("SELECT result FROM flow_receipts WHERE token=?").bind(key).first()).result)!==result)throw Error("unverified");
  return result;
}
registerStep("schedule","task, ISO offset and duration",{title:"text",at:"text",minutes:"int",goalId:"text?"},"write",async({env,key,chat,f},a)=>{
  const start=Date.parse(a.at),end=start+a.minutes*60000,now=Date.now();
  if(!Number.isFinite(start)||start<=now||a.minutes>1440)throw Error("invalid");
  if((await plannerBusyBlocks(env,start,end)).length||(await examBlocks(env,chat,f.project,await plannerTimezone(env),start,end)).length)throw Error("conflict");
  if(a.goalId&&!await env.DB.prepare("SELECT id FROM planner_goals WHERE id=? AND status='active' AND (deadline_at IS NULL OR deadline_at>=?)").bind(a.goalId,end).first())throw Error("conflict");
  const stmt=env.DB.prepare("INSERT INTO planner_events(id,title,start_at,end_at,status,source,goal_id,created_at,updated_at) SELECT ?,?,?,?,'scheduled','workflow',?,?,? WHERE "+PLANNER_CONFLICT_SQL)
    .bind(key,a.title,start,end,a.goalId||null,now,now,"",end,start,start);
  return [stmt,"EXISTS(SELECT 1 FROM planner_events WHERE id=? AND start_at=? AND end_at=?)",[key,start,end],"کار ثبت شد · "+a.title+" · "+a.at];
});
registerStep("read_file","pinned Telegram document",{find:"text?"},"private",async({env,f,scope},a)=>{
  const ref=f.document;
  if(!ref?.file_id||Date.now()-ref.ts>86400000)throw Error("invalid");
  const download=await telegramBytes(env,ref.file_id,MAX_FILE_BYTES,BIG_MSG);
  if(download.error)throw Error("unavailable");
  const parsed=await extractText(ref.name,ref.mime||"",download.buf,env);
  if(parsed.error||!parsed.text)throw Error("unverified");
  const offset=a.find?parsed.text.indexOf(a.find):0;
  if(offset<0)throw Error("unverified");
  return parsed.text.slice(Math.max(0,offset-300),offset+2600);
});
