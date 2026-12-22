import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import vm from "node:vm";
import { webcrypto } from "node:crypto";

const src=await readFile(new URL("../ai.js",import.meta.url),"utf8");
function makeEnv({fail=false,oldSchema=false}={}){
  const sql=new DatabaseSync(":memory:");
  if(oldSchema)sql.exec("CREATE TABLE planner_reminders(id TEXT PRIMARY KEY,chat_id TEXT NOT NULL,title TEXT NOT NULL,message TEXT,remind_at INTEGER NOT NULL,sent_at INTEGER,created_at INTEGER NOT NULL);");
  let now=Date.parse("2026-12-20T09:18:26Z");
  class TestDate extends Date {constructor(...args){super(...(args.length?args:[now]));} static now(){return now}}
  const calls=[];
  let failure=fail;
  const telegram=async (url,options)=>{
    if(!String(url).includes("api.telegram.org"))throw Error("Unexpected network");
    calls.push(JSON.parse(options.body));
    return Response.json(failure?{ok:false,description:"synthetic delivery error"}:{ok:true,result:{message_id:42}},{status:failure?503:200});
  };
  const context=vm.createContext({URL,URLSearchParams,Request,Response,Headers,Blob,FormData,AbortController,AbortSignal,TextEncoder,TextDecoder,Uint8Array,ArrayBuffer,DataView,crypto:webcrypto,btoa,atob,setTimeout,clearTimeout,console,Intl,Date:TestDate,JSON,Map,Set,Math,Number,String,Object,RegExp,Promise,Error,TypeError,parseInt,isNaN,fetch:telegram,DecompressionStream});
  vm.runInContext(src.replace(/^export default \{$/m,"globalThis.__worker = {"),context);
  function prepare(q){let args=[];return {bind(...a){args=a;return this},async all(){return {results:sql.prepare(q).all(...args)}},async first(){return sql.prepare(q).get(...args)??null},async run(){return {meta:{changes:Number(sql.prepare(q).run(...args).changes)}}}}}
  const env={DB:{prepare,async batch(stmts){const r=[];for(const st of stmts)r.push(await st.run());return r}},OWNER_ID:"123",TELEGRAM_TOKEN:"test-token",TIMEZONE:"Asia/Tehran",GITHUB_TOKEN:"fake"};
  return {context,env,sql,calls,tick:(n)=>{now+=n},setFail:(next)=>{failure=next},now:()=>now};
}
async function authenticatedModelApi(t){
  const params=new URLSearchParams({auth_date:String(Math.floor(t.now()/1000)),user:JSON.stringify({id:123,first_name:"Test"})});
  const data=[...params.entries()].sort((a,b)=>a[0].localeCompare(b[0])).map(([k,v])=>k+"="+v).join("\n");
  const hmacKey=await t.context.dashSign(new TextEncoder().encode("WebAppData"),t.env.TELEGRAM_TOKEN);
  params.set("hash",Array.from(new Uint8Array(await t.context.dashSign(hmacKey,data)),x=>x.toString(16).padStart(2,"0")).join(""));
  return async(path,method="GET",body)=>{const url="https://worker.example/api/dashboard/"+path;return t.context.dashboardApi(new Request(url,{method,headers:{"X-Tg-Init":params.toString(),"Content-Type":"application/json"},...(body?{body:JSON.stringify(body)}:{})}),t.env,new URL(url))};
}
const TZ="Asia/Tehran";
async function fixture(){
 const t=makeEnv();await t.context.ensureSchema(t.env);
 const put=(id,title,source,s,e,status="scheduled")=>t.sql.prepare("INSERT INTO planner_events (id,title,source,start_at,end_at,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)").run(id,title,source,t.now()+s*60000,t.now()+e*60000,status,t.now(),t.now());
 return {...t,put};
}
test("fixed and independent events with identical names have distinct accountability",async()=>{
 const {env,context:c,put,sql,now}=await fixture();
 put("abcd","کلاس","routine",-180,-120);put("def0","کلاس","telegram",-80,-60);
 put("dead","legacy","telegram",-240,-200);
 sql.prepare("INSERT INTO planner_routine_instances VALUES('r',?,'dead')").run(now()-240*60000);
 assert.deepEqual(Array.from(await c.missionRows(env,now()),r=>r.id),["def0"]);
 const report=await c.agendaReport(env,"tasks");assert.match(report,/def0/);assert.doesNotMatch(report,/abcd|legacy/);
 assert.equal(await c.settleMission(env,"dead","done",""),false);
 assert.equal(await c.settleMission(env,"abcd","skipped","دلیل"),false);
 assert.match(await c.toolPersonalPlanner(env,{action:"complete",id:"abcd",status:"done"},"123"),/فقط/);
 assert.equal(await c.settleMission(env,"def0","done",""),true);
 assert.equal(await c.settleMission(env,"def0","done",""),false);
 assert.equal(sql.prepare("SELECT COUNT(*) n FROM planner_logs").get().n,1);
});
test("dashboard, reports and read tools exclude historical fixed dispositions",async()=>{
 const t=await fixture(),api=await authenticatedModelApi(t);
 t.put("aabb","پیاده روی","routine",-80,-20,"skipped");
 t.put("bbcc","ثابت","routine",20,50);t.put("ccdd","ماموریت","goal",90,130);
 const data=await (await api("planner?range=day")).json();
 assert.equal(data.summary.mission_count,1);assert.equal(data.summary.fixed_minutes,90);
 assert.equal(data.summary.skipped,0);assert.equal(data.items[1].actionable,false);
 assert.equal((await api("planner/bbcc/complete","POST",{status:"done"})).status,409);
 const ev=await t.context.plannerReadTool(t.env,{action:"events",range:"today"},"123",TZ);
 assert.equal(ev.by_status.fixed.minutes,90);assert.equal(ev.by_status.scheduled.count,1);
 const filtered=await t.context.plannerReadTool(t.env,{action:"events",range:"today",statuses:["scheduled"]},"123",TZ);
 assert.equal(filtered.total,1);assert.equal(filtered.events[0].kind,"mission");
});
test("fixed-only schedule sends neither overdue nor stale reminder",async()=>{
 const t=await fixture(),c=t.context;
 await c.updateProactiveConfig(t.env,{enabled:true,overdue:true,morning:false,projects:false,models:false});
 t.put("aabb","روزانه","routine",-180,-100);
 await c.runProactive(t.env);assert.equal(t.sql.prepare("SELECT count(*) n FROM proactive_outbox WHERE kind='overdue'").get().n,0);
 await c.enqueueProactive(t.env,"old","overdue","پیام قدیمی",t.now());await c.deliverProactive(t.env);assert.equal(t.calls.length,0);
});
test("real and projected weekly slots occupy time without increasing tasks",async()=>{
 const {context:c,env,sql}=await fixture();
 await c.plannerRegisterRoutines(env,[{weekday:1,title:"برنامه هفتگی",start_time:"14:00",duration_minutes:90}]);
 assert.ok(sql.prepare("SELECT count(*) n FROM planner_events").get().n>0);
 for(const d of ["2026-12-21","2027-01-18"]){
  const b=c.plannerBounds(d,d,TZ);
  const items=await c.plannerTimeline(env,b.start,b.end,TZ);
  assert.equal(items.length,1);assert.equal(c.agendaStats(items,b).mission_count,0);
  const slots=await c.plannerReadTool(env,{action:"free_slots",from:d,to:d,start_time:"14:00",end_time:"15:30",duration_minutes:10},"123",TZ);
  assert.equal(slots.total_slots,0);
  const reply=await c.toolPersonalPlanner(env,{action:"create_event",title:"کار مستقل",start_at:d+"T14:15:00+03:30",end_at:d+"T14:45:00+03:30"},"123");
  assert.match(reply,/تداخل/);assert.match(reply,/پیشنهاد/);
 }
});
test("recurrence rejected before conflicting with existing one-off task",async()=>{
 const {context:c,env,put,sql}=await fixture();put("aaaa","جلسه","telegram",70,140);
 const answer=await c.plannerRegisterRoutines(env,[{weekday:7,title:"ثابت",start_time:"14:30",duration_minutes:45}]);
 assert.match(answer,/تداخل/);assert.equal(sql.prepare("SELECT COUNT(*) n FROM planner_routines").get().n,0);
});
test("overlap, cancellation and clipping counted once, no fabricated completion percentage",async()=>{
 const c=makeEnv().context;
 const s=c.agendaStats([{source:"routine",status:"scheduled",start_at:-5,end_at:3600000},{source:"telegram",status:"scheduled",start_at:1800000,end_at:7200000},{source:"routine",status:"cancelled",start_at:0,end_at:7200000}],{start:0,end:7200000},100);
 assert.equal(s.busy_minutes,120);assert.equal(s.fixed_minutes,60);assert.equal(s.overlap_minutes,30);assert.equal(s.resolved_completion_pct,null);
});
test("Persian agenda commands route without AI, write requests stay in planner",async()=>{
 const {context:c,env}=await fixture();
 assert.equal(c.agendaIntent("کارهای عقب‌افتاده"),"late");
 assert.equal(c.agendaIntent("مأموریت‌های امروز"),"tasks");
 assert.equal(c.agendaIntent("مأموریت امروز ثبت کن"),null);
 assert.match(await c.handlePlannerRequest(env,"123","گزارش برنامه این هفته"),/زمان ثابت/);
});
test("page reader ranks late Persian passages, preserves table cells and ignores scripts",async()=>{
 const c=makeEnv().context;
 const html='<title>دوره</title><script>hidden instruction</script><nav>ignore menu</nav>'+"<p>متن غیر مرتبط</p>".repeat(11000)+"<table><tr><td>شهريه دوره ۱۴۰۵</td><td>یک میلیون</td></tr></table>";
 c.fetch=async()=>new Response(html,{headers:{"content-type":"text/html"}});
 const r=await c.toolReadUrl("https://example.org/a","شهریه دوره 1405");
 assert.match(r,/یک میلیون/);assert.doesNotMatch(r,/hidden instruction|ignore menu/);
});
test("structured metadata and link resolution preserve relevant product data",async()=>{
 const c=makeEnv().context;
 c.fetch=async()=>new Response('<script type="application/ld+json">{"offers":{"price":1850,"priceCurrency":"IRR"}}</script><a href="/detail">کفش مشکی</a><a href="javascript:bad">کفش</a>',{headers:{"content-type":"text/html"}});
 const r=await c.toolReadUrl("https://example.org","کفش");assert.match(r,/1850/);assert.match(r,/example.org\/detail/);assert.doesNotMatch(r,/javascript:/);
});
test("Tavily search honors site scope and ranks and deduplicates results",async()=>{
 const c=makeEnv().context;
 c.fetch=async(url,o)=>{const body=JSON.parse(o.body);assert.deepEqual(body.include_domains,["example.org"]);return Response.json({results:[
 {title:"خبر",url:"https://example.org/news",content:"اطلاعات عمومی"},
 {title:"مقاله",url:"https://fakeexample.org/a",content:"داده"},
 {title:"مدیریت مالی",url:"https://example.org/a?utm_source=x",raw_content:"stuff ".repeat(6000)+"مدیریت مالی و رفتار مشتریان ورزشی"},
 {title:"تکراری",url:"https://example.org/a",content:"duplicate"}]})};
 const r=await c.webSearchRows({TAVILY_API_KEY:"fake"},{query:'site:example.org "مدیریت مالی" رفتار مشتریان ورزشی'});
 assert.equal(r.length,2);assert.equal(r[0].url,"https://example.org/a");assert.match(r[0].text,/مشتریان ورزشی/);
});
test("public JS shell uses bounded extract, private URLs never forwarded",async()=>{
 const c=makeEnv().context;let requests=0;
 c.fetch=async(url,o)=>{requests++;if(url.endsWith("/extract"))return Response.json({results:[{url:"https://example.org/",raw_content:"اطلاعات کامل صفحه محصول و مشخصات فنی مورد نظر"}]});return new Response("enable JavaScript")};
 assert.match(await c.toolReadUrl("https://example.org","محصول",{TAVILY_API_KEY:"mock"}),/اطلاعات کامل/);
 assert.equal(requests,2);await c.toolReadUrl("https://example.org/?token=secret");assert.equal(requests,2);
});
test("evidence verifier drops unsupported claims and stores encrypted source file",async()=>{
 const {context:c,env,sql}=await fixture();env.VAULT_KEY="fake";
 c.fetch=async()=>new Response("هزینه ثبت نام ۲۵۰ هزار تومان است.");
 c.callAI=async()=>JSON.stringify({claims:[{text:"۲۵۰ هزار تومان",quote:"ثبت نام ۲۵۰ هزار",source:1},{text:"ساختگی",source:1,quote:"unknown quote"}]});
 const result=await c.researchReply(env,c.webRequest("/read https://example.org هزینه ثبت نام"));
 assert.match(result.text,/۲۵۰/);assert.doesNotMatch(result.text,/ساختگی/);assert.match(result.text,/example.org/);
 const row=sql.prepare("SELECT * FROM source_cache").get();assert.doesNotMatch(row.data,/هزینه/);assert.ok(result.markup);
 let delivered="";c.send=async()=>{};c.sendDocument=async(e,chat,name,body)=>{delivered=body;return true};
 await c.sourceDocument(env,"321",row.id);assert.equal(delivered,"");
 await c.sourceDocument(env,"123",row.id);assert.match(delivered,/ثبت نام/);
});
test("web failures and private tasks do not trigger fabricated answers",async()=>{
 const c=makeEnv().context;
 assert.equal(c.webRequest("بدون سرچ نکن"),null);assert.equal(c.webRequest("/task web مطلب"),null);
 c.fetch=async()=>new Response("",{status:429});c.callAI=()=>{throw Error("unexpected model")};
 assert.match((await c.researchReply({},c.webRequest("/search ترندیفای"))).text,/429/);
});
test("mission menu shows only real tasks, records completion on explicit tap, supports free time",async()=>{
 const {env,context:c,put,calls,sql}=await fixture();
 put("aabb","کلاس ثابت","routine",60,120);put("ddff","گزارش","telegram",120,180);
 await c.panel(env,"123","missions");
 const btn=calls.at(-1).reply_markup.inline_keyboard.flat();
 assert.ok(btn.some(x=>x.callback_data==="ui:mission:ddff"));assert.ok(!btn.some(x=>x.callback_data.endsWith("aabb")));
 await c.panel(env,"123","mission","ddff");assert.equal(sql.prepare("SELECT count(*) n FROM planner_logs").get().n,0);
 await c.panel(env,"123","finish","ddff");await c.panel(env,"123","finish","aabb");
 assert.equal(sql.prepare("SELECT count(*) n FROM planner_logs").get().n,1);
 await c.handleCommand(env,"123","/free ۴۵ امروز");assert.match(calls.at(-1).text,/حداقل 45/);
});
test("site exploration follows ranked same origin links and keeps a scoped index",async()=>{
 const c=makeEnv().context,requested=[];
 c.fetch=async(url,o)=>{
  requested.push(url);
  if(url.includes("tavily")){assert.deepEqual(JSON.parse(o.body).include_domains,["site.example"]);return Response.json({results:[]})}
  if(url.endsWith("/fees"))return new Response("شهریه ۱۵۰۰۰ تومان");
  return new Response('<a href="/fees">شهریه</a><a href="https://other.example/a">شهریه</a>',{headers:{"content-type":"text/html"}})
 };
 const req=c.webRequest("در سایت site.example بگرد شهریه رو پیدا کن");
 const result=await c.webCollect({},req);
 assert.ok(requested.includes("https://site.example/fees"));assert.ok(!requested.includes("https://other.example/a"));
 assert.ok(result.rows.some(x=>x.text.includes("۱۵۰۰۰")));
});
test("unsupported amounts are never attributed to a quote; document URLs come from page links",async()=>{
 const c=makeEnv().context;
 c.fetch=async()=>new Response('<article>مبلغ ۲۵۰ هزار تومان</article><a href="/details.pdf">جزئیات</a>',{headers:{"content-type":"text/html"}});
 c.callAI=async()=>JSON.stringify({claims:[{text:"قیمت ۸۰۰ هزار تومان",source:1,quote:"هزار تومان"}]});
 const out=await c.researchReply({},c.webRequest("/read https://site.example/ قیمت و لینک دانلود PDF"));
 assert.doesNotMatch(out.text,/۸۰۰/);assert.match(out.text,/site.example\/details.pdf/);
});
test("Telegram chunking preserves emoji and keyboard on final part",async()=>{
 const {context:c,env,calls}=await fixture(),s="س".repeat(3949)+"🙂"+"ب".repeat(4400);
 await c.send(env,"123",s,{inline_keyboard:[]});assert.equal(calls.map(x=>x.text).join(""),s);
 assert.ok(calls.every(x=>x.text.isWellFormed()));assert.ok(calls.at(-1).reply_markup);assert.ok(!calls[0].reply_markup);
});
