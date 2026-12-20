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
  const context=vm.createContext({URL,Request,Response,Headers,Blob,FormData,AbortController,TextEncoder,TextDecoder,Uint8Array,ArrayBuffer,DataView,crypto:webcrypto,btoa,atob,setTimeout,clearTimeout,console,Intl,Date:TestDate,JSON,Map,Set,Math,Number,String,Object,RegExp,Promise,Error,TypeError,parseInt,isNaN,fetch:telegram,DecompressionStream});
  vm.runInContext(src.replace(/^export default \{$/m,"globalThis.__worker = {"),context);
  function prepare(q){let args=[];return {bind(...a){args=a;return this},async all(){return {results:sql.prepare(q).all(...args)}},async first(){return sql.prepare(q).get(...args)??null},async run(){return {meta:{changes:Number(sql.prepare(q).run(...args).changes)}}}}}
  const env={DB:{prepare,async batch(stmts){const r=[];for(const st of stmts)r.push(await st.run());return r}},OWNER_ID:"123",TELEGRAM_TOKEN:"test-token",TIMEZONE:"Asia/Tehran",GITHUB_TOKEN:"fake"};
  return {context,env,sql,calls,tick:(n)=>{now+=n},setFail:(next)=>{failure=next},now:()=>now};
}
const select=(db)=>db.prepare("SELECT * FROM planner_reminders ORDER BY created_at").all();
test("legacy reminder schema migrates without deleting existing unsent rows",async()=>{
  const t=makeEnv({oldSchema:true});t.sql.prepare("INSERT INTO planner_reminders VALUES('old','123','legacy','',?,NULL,?)").run(t.now()+60000,t.now());
  await t.context.ensureSchema(t.env);
  const [r]=select(t.sql);assert.equal(r.id,"old");assert.equal(r.sent_at,null);assert.equal(r.attempts,0);
});
test("relative reminders are based on server time, and local times use Asia/Tehran",async()=>{
  const t=makeEnv();await t.context.ensureSchema(t.env);
  const fn=vm.runInContext("reminderTimestamp",t.context);
  assert.equal(fn({in_minutes:2},t.now(),"Asia/Tehran"),t.now()+120000);
  assert.equal(fn({remind_at:"2026-12-20T21:00"},t.now(),"Asia/Tehran"),Date.parse("2026-12-20T17:30:00Z"));
  assert.equal(fn({remind_at:"2026-12-20T21:00:00+03:30"},t.now(),"Asia/Tehran"),Date.parse("2026-12-20T17:30:00Z"));
  assert.ok(Number.isNaN(fn({remind_at:"2026-02-30T21:00"},t.now(),"Asia/Tehran")));
  const reply=await t.context.createPlannerReminder(t.env,{title:"test",in_minutes:2},"123");
  assert.match(reply,/ثبت شد/);assert.equal(select(t.sql)[0].remind_at,t.now()+120000);
});
test("due reminders go out from one-minute cron, never prematurely or twice",async()=>{
  const t=makeEnv();await t.context.ensureSchema(t.env);
  await t.context.createPlannerReminder(t.env,{title:"test",message:"body",in_minutes:2},"123");
  const handler=t.context.__worker.scheduled; const run=async()=>{let future;await handler({cron:"* * * * *",scheduledTime:t.now()},{...t.env},{waitUntil(p){future=p}});await future};
  await run();assert.equal(t.calls.length,0);
  t.tick(120000);await Promise.all([run(),run()]);
  assert.equal(t.calls.length,1);assert.match(t.calls[0].text,/\n/);assert.ok(select(t.sql)[0].sent_at);
  await run();assert.equal(t.calls.length,1);assert.ok(t.sql.prepare("SELECT value FROM settings WHERE key='planner_reminder_tick'").get());
});
test("Telegram failure leaves reminder unsent and retries, then marks successful delivery",async()=>{
  const t=makeEnv({fail:true});await t.context.ensureSchema(t.env);
  await t.context.createPlannerReminder(t.env,{title:"retry",in_minutes:1},"123");
  t.tick(60000);await t.context.runDuePlannerReminders(t.env,t.now());
  let r=select(t.sql)[0];assert.equal(r.sent_at,null);assert.equal(r.attempts,1);assert.equal(r.last_error,"HTTP 503");assert.equal(r.claimed_at,null);
  await t.context.runDuePlannerReminders(t.env,t.now());assert.equal(t.calls.length,1);
  t.tick(60001);t.setFail(false);await t.context.runDuePlannerReminders(t.env,t.now());
  r=select(t.sql)[0];assert.ok(r.sent_at);assert.equal(r.attempts,2);assert.equal(r.last_error,null);assert.equal(t.calls.length,2);
});
test("abandoned claims expire so a crash cannot lose a reminder",async()=>{
  const t=makeEnv();await t.context.ensureSchema(t.env);
  await t.context.createPlannerReminder(t.env,{title:"lease",in_minutes:1},"123");t.tick(60000);
  t.sql.prepare("UPDATE planner_reminders SET claimed_at=?,claim_token='dead',attempts=1").run(t.now());
  await t.context.runDuePlannerReminders(t.env,t.now());assert.equal(t.calls.length,0);
  t.tick(120001);await t.context.runDuePlannerReminders(t.env,t.now());
  assert.equal(t.calls.length,1);assert.ok(select(t.sql)[0].sent_at);
});
test("normal HH:MM routine is accepted; two materializers do not create duplicates",async()=>{
  const t=makeEnv();await t.context.ensureSchema(t.env);
  const result=await t.context.toolPersonalPlanner(t.env,{action:"create_routine",title:"class",weekday:1,start_time:"09:30",duration_minutes:60},"123");
  assert.match(result,/ذخیره شد/);
  await Promise.all([t.context.materializePlannerRoutines(t.env,t.now()),t.context.materializePlannerRoutines(t.env,t.now())]);
  assert.equal(t.sql.prepare("SELECT count(*) AS n FROM planner_events").get().n,t.sql.prepare("SELECT count(*) AS n FROM planner_routine_instances").get().n);
  assert.ok(t.sql.prepare("SELECT count(*) AS n FROM planner_events").get().n>0);
});
test("overlap and recovery buffer cannot be bypassed by concurrent inserts",async()=>{
  const t=makeEnv();await t.context.ensureSchema(t.env);const start=t.now()+3600000;
  const insert=(id,s,e,title="class")=>t.context.insertPlannerEvent(t.env,{id,title,notes:"",start:s,end:e,source:"telegram"});
  const results=await Promise.all([insert("a",start,start+3600000),insert("b",start,start+3600000)]);
  assert.equal(results.filter(Boolean).length,1);
  await t.context.toolPersonalPlanner(t.env,{action:"set_recovery_buffer",activity:"class",minutes:30},"123");
  assert.equal(await insert("c",start+3600000,start+7200000,"study"),false);
  assert.equal(await insert("d",start+5400000,start+7200000,"study"),true);
});
test("propose_patch parser and mirror-file approval work",async()=>{
  const t=makeEnv();await t.context.ensureSchema(t.env);
  assert.equal(t.context.parseToolCall('###TOOL### {"tool":"propose_patch","title":"test"}').tool,"propose_patch");
  assert.equal(t.context.parseToolCall('<tool_call>{"name":"propose_patch","arguments":{}}</tool_call>').tool,"propose_patch");
  const files=["ai.js","AIUPDATE.js","ai (7).js"].map(path=>({path,edits:[{find:"old",replace:"new"}]}));
  const res=await t.context.requestImprovementApproval(t.env,"123",{title:"test",summary:"test",test_plan:"test",files});
  assert.match(res.text,/پیشنهاد تغییر آماده/);assert.ok(res.markup);
  assert.equal(t.sql.prepare("SELECT count(*) n FROM improvement_proposals").get().n,1);
});
test("browser mutation cannot execute without same-session confirmation",async()=>{
  const t=makeEnv();await t.context.ensureSchema(t.env);
  await t.context.setSetting(t.env,"browser_session_123",JSON.stringify({id:"current",host:"example.com"}));
  const action={action:"click",selector:"button",approved:true};
  assert.match(await t.context.toolBrowse(t.env,"123",action),/تأیید تازه/);
  assert.match(await t.context.toolBrowse(t.env,"123",action,"old"),/تأیید تازه/);
  assert.equal(t.calls.length,0);
});
test("atomic pending approval cannot be consumed twice",async()=>{
  const t=makeEnv();await t.context.ensureSchema(t.env);
  const id=await t.context.createPending(t.env,"123","learn",{memories:["test"],skills:[]});
  const cb={message:{chat:{id:123},message_id:1},data:"ap:"+id,id:"callback"};
  await Promise.all([t.context.handleCallback(t.env,cb),t.context.handleCallback(t.env,cb)]);
  assert.equal(t.sql.prepare("SELECT count(*) n FROM memories").get().n,1);
  assert.equal(t.sql.prepare("SELECT count(*) n FROM pending").get().n,0);
  assert.equal(t.calls.filter(x=>String(x.text||"").includes("ذخیره شد")).length,1);
});

test("natural Persian reminders recognize relative durations and explicit requests",()=>{
  const t=makeEnv();
  const cases=[
    ["دو دقیقه دیگه بهم یاد اوری کن گاز رو خاموش کنم",2,"گاز رو خاموش کنم"],
    ["دو دقیقه دیگه بهم یاد آوری کن شیر آب رو ببندم",2,"شیر آب رو ببندم"],
    ["۲ دقیقه بعد یادآوری کن مطالعه کنم",2,"مطالعه کنم"],
    ["بعد از ٢ دقیقه بهم یادآوری کن که کتاب بخونم",2,"کتاب بخونم"],
    ["لطفاً یادم بنداز یه دقیقه دیگه آب بخورم",1,"آب بخورم"],
    ["نیم ساعت دیگه یادم بینداز تماس بگیرم",30,"تماس بگیرم"],
    ["بیست و پنج دقیقه دیگر یادآوری کن استراحت کنم",25,"استراحت کنم"],
    ["دو ساعت بعد بهم یادآوری کن دارو را بررسی کنم",120,"دارو را بررسی کنم"],
    ["میشه یادم بندازی؟",null,null],
    ["چرا وقتی میگم دو دقیقه دیگه بهم یادآوری کن کار نمیکنه؟",null,null],
    ["مثلا دو دقیقه دیگه یادآوری کن مطالعه کنم",null,null],
    ["دو دقیقه دیگه یادآوری نکن مطالعه کنم",null,null],
    ["دو دقیقه دیگه یه جلسه مطالعه ثبت کن",null,null],
    ["دو دقیقه دیگه یادم بنداز سه ساعت بعد تماس بگیرم",null,null],
    ["فردا ساعت ۹ یادآوری کن مطالعه کنم",null,null],
    ["دو دقیقه دیگه یادم بنداز",null,null],
    ["اگر گفتم دو دقیقه دیگه یادآوری کن مطالعه کنم",null,null],
    ["۰ دقیقه دیگه یادآوری کن مطالعه کنم",null,null]
  ];
  for(const [input,minutes,title] of cases){
    const r=t.context.parseRelativeReminderRequest(input);
    if(minutes===null)assert.equal(r,null,input);
    else{assert.equal(r?.in_minutes,minutes,input);assert.equal(r.title,title,input);}
  }
});
test("a Telegram natural-language reminder registers and delivers without any LLM",async()=>{
  const t=makeEnv();
  t.env.WEBHOOK_SECRET="test-secret";
  const payload={update_id:80,message:{message_id:81,chat:{id:123},from:{id:123},text:"دو دقیقه دیگه بهم یاد آوری کن مطالعه کنم"}};
  const req=()=>new Request("https://worker.example/",{method:"POST",headers:{"Content-Type":"application/json","X-Telegram-Bot-Api-Secret-Token":"test-secret"},body:JSON.stringify(payload)});
  const pending=[];const ctx={waitUntil(p){pending.push(p)}};
  const result=await t.context.__worker.fetch(req(),t.env,ctx);await Promise.all(pending);
  assert.equal(result.status,200);const [r]=select(t.sql);
  assert.equal(r.title,"مطالعه کنم");assert.equal(r.remind_at,t.now()+120000);
  assert.equal(t.calls.filter(c=>String(c.text).includes("ثبت شد")).length,1);
  await t.context.__worker.fetch(req(),t.env,ctx);
  assert.equal(select(t.sql).length,1);
  t.tick(119999);await t.context.runDuePlannerReminders(t.env,t.now());
  assert.equal(select(t.sql)[0].sent_at,null);
  t.tick(1);await t.context.runDuePlannerReminders(t.env,t.now());
  assert.ok(select(t.sql)[0].sent_at);
  assert.equal(t.calls.filter(c=>String(c.text).includes("⏰ یادآوری")).length,1);
});
test("direct registration is idempotent across webhook retries, without moving the due time",async()=>{
  const t=makeEnv();await t.context.ensureSchema(t.env);
  const request={title:"مطالعه",in_minutes:2};
  const original=t.now()+120000;
  const replies=await Promise.all([1,2].map(()=>t.context.createPlannerReminder(t.env,request,"123",t.now(),undefined,"message:99")));
  assert.equal(replies[0],replies[1]);assert.equal(select(t.sql).length,1);
  t.tick(180000);
  await t.context.createPlannerReminder(t.env,request,"123",t.now(),undefined,"message:99");
  assert.equal(select(t.sql).length,1);assert.equal(select(t.sql)[0].remind_at,original);
});
