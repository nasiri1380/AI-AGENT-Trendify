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
  const context=vm.createContext({URL,URLSearchParams,Request,Response,Headers,Blob,FormData,AbortController,TextEncoder,TextDecoder,Uint8Array,ArrayBuffer,DataView,crypto:webcrypto,btoa,atob,setTimeout,clearTimeout,console,Intl,Date:TestDate,JSON,Map,Set,Math,Number,String,Object,RegExp,Promise,Error,TypeError,parseInt,isNaN,fetch:telegram,DecompressionStream});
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

const groqEndpoint="https://api.groq.com/openai/v1/chat/completions";
const groqModel="qwen/qwen3.8-27b";
const answer=(content="OK")=>Response.json({choices:[{message:{content}}],usage:{prompt_tokens:4,completion_tokens:1,total_tokens:5}});
test("Groq is the third route only after DeepSeek and Workers AI fail",async()=>{
  const t=makeEnv(); await t.context.ensureSchema(t.env);
  t.env.KAYA_API_KEY="synthetic-kaya";t.env.GROQ_API_KEY="synthetic-groq";
  t.env.AI_API_KEY="obsolete-google-key";t.env.AI_API_URL="https://old.example.invalid";
  const routes=[];
  t.env.AI={run:async()=>{routes.push("workers");throw Error("synthetic Workers AI failure")}};
  t.context.fetch=async(url,options)=>{
    if(url===groqEndpoint){
      routes.push("groq");
      const body=JSON.parse(options.body);
      assert.equal(options.headers.Authorization,"Bearer synthetic-groq");
      assert.equal(options.redirect,"manual");
      assert.equal(body.model,groqModel);assert.equal(body.reasoning_effort,"none");assert.equal(body.max_completion_tokens,1500);assert.equal(body.max_tokens,undefined);
      return answer();
    }
    assert.ok(String(url).startsWith("https://kayaai.ir/"));routes.push("deepseek");
    return Response.json({error:"synthetic outage"},{status:503});
  };
  const trace={};const result=await t.context.callAI(t.env,[{role:"user",content:"سلام"}],{trace});
  assert.equal(result,"OK");assert.deepEqual(routes,["deepseek","workers","groq"]);
  assert.equal(trace.provider,"Groq");assert.equal(trace.primary,groqModel);
  assert.equal(t.sql.prepare("SELECT provider FROM provider_events WHERE ok=1").get().provider,"Groq");
});
test("healthy primary and first fallback never call Groq",async()=>{
  const t=makeEnv();await t.context.ensureSchema(t.env);t.env.KAYA_API_KEY="fake";t.env.GROQ_API_KEY="fake";
  let calls=0;t.context.fetch=async(url)=>{calls++;assert.ok(String(url).startsWith("https://kayaai.ir/"));return answer("primary")};
  t.env.AI={run:async()=>{throw Error("must not call")}};
  assert.equal(await t.context.callAI(t.env,[{role:"user",content:"test"}]),"primary");assert.equal(calls,1);
  delete t.env.KAYA_API_KEY;
  t.env.AI={run:async()=>({response:"first fallback"})};
  assert.equal(await t.context.callAI(t.env,[{role:"user",content:"test"}]),"first fallback");assert.equal(calls,1);
});
test("Groq vision uses the same endpoint and skips text-only DeepSeek",async()=>{
  const t=makeEnv();await t.context.ensureSchema(t.env);t.env.KAYA_API_KEY="fake";t.env.GROQ_API_KEY="synthetic";
  const messages=[{role:"user",content:[{type:"text",text:"تصویر چیست؟"},{type:"image_url",image_url:{url:"data:image/png;base64,AAAA"}}]}];
  t.context.fetch=async(url,options)=>{assert.equal(url,groqEndpoint);assert.deepEqual(JSON.parse(options.body).messages,messages);return answer("vision")};
  const trace={};assert.equal(await t.context.callAI(t.env,messages,{trace}),"vision");assert.match(trace.route,/vision fallback/);
});
test("obsolete Google credentials are ignored and disabled Groq is not called",async()=>{
  const t=makeEnv();await t.context.ensureSchema(t.env);
  t.env.AI_API_KEY="obsolete-key";t.env.AI_API_URL="https://old.example.invalid";t.env.AI_MODEL="obsolete-model";
  let calls=0;t.context.fetch=async()=>{calls++;return answer()};
  const input=[{role:"user",content:"test"}];
  assert.match(await t.context.callAI(t.env,input),/GROQ_API_KEY/);assert.equal(calls,0);
  t.env.GROQ_API_KEY="synthetic";
  t.sql.prepare("INSERT INTO model_settings VALUES('groq',NULL,0,?)").run(t.now());
  assert.match(await t.context.callAI(t.env,input),/GROQ_API_KEY/);assert.equal(calls,0);
});
test("dashboard securely stores Groq key and reports the new routing order",async()=>{
  const t=makeEnv();await t.context.ensureSchema(t.env);t.env.VAULT_KEY="synthetic-vault-key-with-enough-entropy";
  // Produce valid Telegram init-data in the same manner as the Telegram web app.
  const params=new URLSearchParams({auth_date:String(Math.floor(t.now()/1000)),user:JSON.stringify({id:123,first_name:"Test"})});
  const data=[...params.entries()].sort((a,b)=>a[0].localeCompare(b[0])).map(([k,v])=>k+"="+v).join("\n");
  const hmacKey=await t.context.dashSign(new TextEncoder().encode("WebAppData"),t.env.TELEGRAM_TOKEN);
  params.set("hash",Array.from(new Uint8Array(await t.context.dashSign(hmacKey,data)),x=>x.toString(16).padStart(2,"0")).join(""));
  const api=async(path,method="GET",body)=>{const url="https://worker.example/api/dashboard/"+path;return t.context.dashboardApi(new Request(url,{method,headers:{"X-Tg-Init":params.toString(),"Content-Type":"application/json"},...(body?{body:JSON.stringify(body)}:{})}),t.env,new URL(url))};
  let res=await api("models");let modelInfo=await res.json();assert.deepEqual(modelInfo.route,["deepseek","qwen","groq","sambanova"]);assert.equal(modelInfo.items[3].keyConfigured,false);assert.equal(modelInfo.items[2].keyConfigured,false);
  res=await api("models/groq","POST",{key:"synthetic-vault-groq",enabled:true});assert.equal(res.status,200);
  const stored=t.sql.prepare("SELECT secret_enc FROM model_settings WHERE provider='groq'").get().secret_enc;
  assert.ok(stored);assert.notEqual(stored,"synthetic-vault-groq");
  modelInfo=await (await api("models")).json();assert.equal(modelInfo.items[2].keySource,"vault");assert.equal(modelInfo.items[2].keyConfigured,true);
  assert.ok(!JSON.stringify(modelInfo).includes("synthetic-vault-groq"));
  t.context.fetch=async(url,options)=>{assert.equal(url,groqEndpoint);assert.equal(options.headers.Authorization,"Bearer synthetic-vault-groq");return answer()};
  assert.equal(await t.context.callAI(t.env,[{role:"user",content:"test"}]),"OK");
  assert.equal((await api("models/gemini","POST",{enabled:true,key:"old"})).status,404);
});
test("Groq rate limits are diagnosed without leaking upstream content or credentials",async()=>{
  const t=makeEnv();await t.context.ensureSchema(t.env);t.env.GROQ_API_KEY="synthetic-secret";
  t.context.fetch=async()=>Response.json({error:{message:"synthetic-secret private message"}},{status:429});
  const r=await t.context.callAI(t.env,[{role:"user",content:"test"}]);
  assert.match(r,/HTTP 429/);assert.ok(!r.includes("synthetic-secret"));assert.ok(!r.includes("private message"));
  assert.equal(t.sql.prepare("SELECT error_code FROM provider_events WHERE provider='Groq'").get().error_code,"HTTP 429");
});

test("Groq uses Workers-compatible manual redirects and refuses redirect hops",async()=>{
  const t=makeEnv();await t.context.ensureSchema(t.env);
  t.env.GROQ_API_KEY="synthetic-groq";
  let calls=0;
  t.context.fetch=async(url,opts)=>{
    calls++;assert.equal(url,groqEndpoint);assert.equal(opts.redirect,"manual");
    return new Response(null,{status:307,headers:{Location:"https://unexpected.example/"}});
  };
  const result=await t.context.callAI(t.env,[{role:"user",content:"test"}]);
  assert.match(result,/HTTP 307: Groq redirect refused/);assert.equal(calls,1);
});
test("reasoning-only truncated completions are diagnosed without exposing reasoning text",async()=>{
  const t=makeEnv();await t.context.ensureSchema(t.env);
  const truncated={choices:[{finish_reason:"length",message:{content:null,reasoning_content:"private synthetic reasoning"}}],usage:{prompt_tokens:12,completion_tokens:32,total_tokens:44}};
  t.env.AI={run:async()=>truncated};
  const qwen=await t.context.callWorkersAI(t.env,[{role:"user",content:"test"}],{max_tokens:32});
  assert.match(qwen,/completion token limit/);assert.ok(!qwen.includes("private synthetic reasoning"));
  t.context.fetch=async()=>Response.json(truncated);
  const deepseek=await t.context.callProvider({url:"https://example.invalid",key:"fake",model:"test"},[{role:"user",content:"test"}],{max_tokens:32},1);
  assert.match(deepseek,/completion token limit/);assert.ok(!deepseek.includes("private synthetic reasoning"));assert.ok(!deepseek.includes("HTTP 200"));
});
test("model test independently probes all four routes with enough completion tokens and actual line breaks",async()=>{
  const t=makeEnv();await t.context.ensureSchema(t.env);t.env.KAYA_API_KEY="fake";t.env.GROQ_API_KEY="fake";t.env.SAMBANOVA_API_KEY="fake";
  const probes=[];let output;
  t.env.AI={run:async(model,body)=>{probes.push("workers");assert.equal(body.max_completion_tokens,512);return {choices:[{message:{content:"OK"}}]}}};
  t.context.fetch=async(url,opts)=>{
    const body=JSON.parse(opts.body);
    if(String(url).includes("api.telegram.org")){output=body.text;return Response.json({ok:true,result:{message_id:42}})}
    if(url===groqEndpoint){probes.push("groq");assert.equal(opts.redirect,"manual");assert.equal(body.max_completion_tokens,128);assert.equal(body.reasoning_effort,"none");}
    else if(url===sambaEndpoint){probes.push("sambanova");assert.equal(body.max_tokens,1024);assert.equal(body.model,"GLM-5.3");assert.equal(opts.redirect,"manual");}
    else{probes.push("deepseek");assert.equal(body.max_tokens,1024);}
    assert.equal(body.messages[0].content,"Reply with exactly OK.");return answer();
  };
  await t.context.handleCommand(t.env,"123","/model test",1234);
  assert.deepEqual(probes.sort(),["deepseek","groq","sambanova","workers"]);
  for(const name of ["DeepSeek","Workers AI / Qwen","Groq","SambaNova"])assert.ok(output.includes(name+": ✅"),output);
  assert.ok(output.includes("\n"));assert.ok(!output.includes("\\n"));
});

const sambaEndpoint="https://api.sambanova.ai/v1/chat/completions";
test("SambaNova is last after all three existing providers fail",async()=>{
  const t=makeEnv();await t.context.ensureSchema(t.env);
  t.env.KAYA_API_KEY="synthetic-kaya";t.env.GROQ_API_KEY="synthetic-groq";t.env.SAMBANOVA_API_KEY="synthetic-samba";
  const calls=[];t.env.AI={run:async()=>{calls.push("workers");throw Error("synthetic outage")}};
  t.context.fetch=async(url,opts)=>{
    if(url===sambaEndpoint){
      calls.push("sambanova");assert.equal(opts.headers.Authorization,"Bearer synthetic-samba");
      assert.equal(opts.redirect,"manual");const body=JSON.parse(opts.body);
      assert.equal(body.model,"GLM-5.3");assert.equal(body.reasoning_effort,"low");assert.equal(body.stream,false);assert.equal(body.max_tokens,1500);
      return answer("samba response");
    }
    if(url===groqEndpoint){calls.push("groq");assert.equal(opts.headers.Authorization,"Bearer synthetic-groq")}
    else{calls.push("deepseek");assert.equal(opts.headers.Authorization,"Bearer synthetic-kaya")}
    return Response.json({error:"synthetic outage"},{status:503});
  };
  const trace={};assert.equal(await t.context.callAI(t.env,[{role:"user",content:"سلام"}],{trace}),"samba response");
  assert.deepEqual(calls,["deepseek","workers","groq","sambanova"]);assert.equal(trace.provider,"SambaNova");assert.equal(trace.primary,"GLM-5.3");
  assert.equal(t.sql.prepare("SELECT provider FROM provider_events WHERE ok=1").get().provider,"SambaNova");
});
test("SambaNova is not invoked for images, disabled settings, or healthy earlier route",async()=>{
  const t=makeEnv();await t.context.ensureSchema(t.env);t.env.SAMBANOVA_API_KEY="synthetic";
  let sambaCalls=0;t.context.fetch=async(url)=>{assert.equal(url,sambaEndpoint);sambaCalls++;return answer()};
  const vision=[{role:"user",content:[{type:"image_url",image_url:{url:"data:image/png;base64,AAAA"}}]}];
  assert.match(await t.context.callAI(t.env,vision),/AI_ERROR/);assert.equal(sambaCalls,0);
  const message=[{role:"user",content:"hello"}];
  t.env.AI={run:async()=>({response:"healthy first fallback"})};
  assert.equal(await t.context.callAI(t.env,message),"healthy first fallback");assert.equal(sambaCalls,0);
  delete t.env.AI;t.sql.prepare("INSERT INTO model_settings VALUES('sambanova',NULL,0,?)").run(t.now());
  assert.match(await t.context.callAI(t.env,message),/SAMBANOVA_API_KEY/);assert.equal(sambaCalls,0);
});
test("routing reserves time for a configured SambaNova fallback when the first three time out",async()=>{
  const t=makeEnv();await t.context.ensureSchema(t.env);t.env.KAYA_API_KEY="fake";t.env.GROQ_API_KEY="fake";t.env.SAMBANOVA_API_KEY="fake";t.env.AI={run:async()=>{}};
  const deadline=t.now()+40000;const paths=[];
  const fail=(name,opts)=>{paths.push(name);t.tick(opts.timeout_ms);return vm.runInContext("AI_ERR",t.context)+" timeout: synthetic"};
  t.context.callProvider=async(cfg,messages,opts)=>cfg.samba?(paths.push("samba"),assert.ok(deadline-t.now()>=9000),"OK"):fail("deepseek",opts);
  t.context.callWorkersAI=async(env,messages,opts)=>fail("workers",opts);
  t.context.callGroq=async(key,messages,opts)=>fail("groq",opts);
  assert.equal(await t.context.callAI(t.env,[{role:"user",content:"test"}],{timeout_ms:12000,deadline_ms:deadline}),"OK");
  assert.deepEqual(paths,["deepseek","workers","groq","samba"]);
});
test("SambaNova uses its encrypted vault credential and rejects redirects",async()=>{
  const t=makeEnv();await t.context.ensureSchema(t.env);t.env.VAULT_KEY="synthetic-vault-key-with-enough-entropy";
  const params=new URLSearchParams({auth_date:String(Math.floor(t.now()/1000)),user:JSON.stringify({id:123,first_name:"Test"})});
  const data=[...params.entries()].sort((a,b)=>a[0].localeCompare(b[0])).map(([k,v])=>k+"="+v).join("\n");
  const hmacKey=await t.context.dashSign(new TextEncoder().encode("WebAppData"),t.env.TELEGRAM_TOKEN);
  params.set("hash",Array.from(new Uint8Array(await t.context.dashSign(hmacKey,data)),x=>x.toString(16).padStart(2,"0")).join(""));
  const api=async(path,method="GET",body)=>{const url="https://worker.example/api/dashboard/"+path;return t.context.dashboardApi(new Request(url,{method,headers:{"X-Tg-Init":params.toString(),"Content-Type":"application/json"},...(body?{body:JSON.stringify(body)}:{})}),t.env,new URL(url))};
  const r=await api("models/sambanova","POST",{key:"synthetic-samba-vault",enabled:true});assert.equal(r.status,200);
  const vault=t.sql.prepare("SELECT secret_enc FROM model_settings WHERE provider='sambanova'").get().secret_enc;assert.ok(vault);assert.notEqual(vault,"synthetic-samba-vault");
  const info=await (await api("models")).json();assert.equal(info.items[3].keySource,"vault");assert.ok(!JSON.stringify(info).includes("synthetic-samba-vault"));
  let requests=0;t.context.fetch=async(url,opts)=>{requests++;assert.equal(url,sambaEndpoint);assert.equal(opts.headers.Authorization,"Bearer synthetic-samba-vault");assert.equal(opts.redirect,"manual");return new Response(null,{status:307,headers:{Location:"https://unexpected.example/"}})};
  const result=await t.context.callAI(t.env,[{role:"user",content:"test"}]);assert.match(result,/HTTP 307: SambaNova redirect refused/);assert.equal(requests,1);
});

test("SambaNova allows 45-second independent diagnostics, while other providers remain capped at 20 seconds",async()=>{
  const t=makeEnv();await t.context.ensureSchema(t.env);
  const deadlines=[];t.context.setTimeout=(fn,ms)=>{deadlines.push(ms);return 1};t.context.clearTimeout=()=>{};
  t.context.fetch=async()=>answer();
  const messages=[{role:"user",content:"test"}];
  assert.equal(await t.context.callSambaNova("fake",messages,{timeout_ms:45000}),"OK");
  assert.equal(await t.context.callGroq("fake",messages,{timeout_ms:45000}),"OK");
  assert.equal(await t.context.callSambaNova("fake",messages,{timeout_ms:45000,deadline_ms:t.now()+9000}),"OK");
  assert.deepEqual(deadlines,[45000,20000,9000]);
});
test("the final SambaNova route can use the remaining total deadline",async()=>{
  const t=makeEnv();await t.context.ensureSchema(t.env);t.env.SAMBANOVA_API_KEY="synthetic";
  const timers=[];t.context.setTimeout=(fn,ms)=>{timers.push(ms);return 1};t.context.clearTimeout=()=>{};
  t.context.fetch=async(url)=>{assert.equal(url,sambaEndpoint);return answer()};
  assert.equal(await t.context.callAI(t.env,[{role:"user",content:"test"}],{timeout_ms:12000,deadline_ms:t.now()+40000}),"OK");
  assert.deepEqual(timers,[39500]);
});
test("queued live diagnostics are atomically claimed, never repeated, and expire",async()=>{
  const t=makeEnv();await t.context.ensureSchema(t.env);t.env.SAMBANOVA_API_KEY="synthetic";
  let n=0;t.context.fetch=async(url,opts)=>{
    n++;assert.equal(url,sambaEndpoint);assert.equal(JSON.parse(opts.body).messages[0].content,"Reply with exactly OK.");
    return answer("OK");
  };
  await t.context.runPendingSambaNovaProbe(t.env);assert.equal(n,0);
  const key="ops_sambanova_probe_pending";
  await t.context.setSetting(t.env,key,JSON.stringify({id:"probe-ok",expires_at:t.now()+60000}));
  await Promise.all([t.context.runPendingSambaNovaProbe(t.env),t.context.runPendingSambaNovaProbe(t.env)]);
  assert.equal(n,1);assert.equal(await t.context.getSetting(t.env,key),null);
  const d=JSON.parse(await t.context.getSetting(t.env,"ops_sambanova_probe_result"));assert.equal(d.id,"probe-ok");assert.equal(d.model,"GLM-5.3");assert.equal(d.ok,true);assert.equal(d.state,"finished");assert.ok(!JSON.stringify(d).includes("synthetic"));
  await t.context.setSetting(t.env,key,JSON.stringify({id:"probe-expired",expires_at:t.now()-1}));await t.context.runPendingSambaNovaProbe(t.env);assert.equal(n,1);
});

test("GLM-5.3 billing rejection is clearly reported without exposing upstream data",async()=>{
  const t=makeEnv();await t.context.ensureSchema(t.env);t.env.SAMBANOVA_API_KEY="synthetic";
  t.context.fetch=async(url,opts)=>{
    assert.equal(url,sambaEndpoint);assert.equal(JSON.parse(opts.body).model,"GLM-5.3");
    return Response.json({error:{message:"private billing data"}},{status:402});
  };
  const result=await t.context.callAI(t.env,[{role:"user",content:"test"}]);
  assert.match(result,/HTTP 402: payment required or insufficient credits/);assert.ok(!result.includes("private billing data"));
  assert.equal(t.sql.prepare("SELECT error_code FROM provider_events WHERE provider='SambaNova'").get().error_code,"HTTP 402");
});
