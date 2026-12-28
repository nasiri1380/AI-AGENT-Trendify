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
test("home panel, allowlisted navigation and scoped Telegram commands",async()=>{
 const t=makeEnv();await t.context.ensureSchema(t.env);
 await t.context.handleCommand(t.env,"123","/start",12);
 assert.equal(t.calls[0].scope.chat_id,"123");
 assert.equal(t.calls[1].menu_button.type,"web_app");
 const home=t.calls[2];assert.ok(home.reply_markup.inline_keyboard.flat().some(x=>x.web_app));
 for(const key of ["tools","memory","projects","models","plan","jobs","team","research","new"]){
  await t.context.handleCallback(t.env,{id:"a",data:"ui:"+key,message:{chat:{id:123},message_id:4}});
  const m=t.calls.at(-1);assert.equal(m.message_id,4);
  for(const x of m.reply_markup.inline_keyboard.flat())if(x.callback_data)assert.ok(Buffer.byteLength(x.callback_data)<=64);
 }
 const message=t.calls.at(-1);
 assert.equal(t.context.replyMode({reply_to_message:{...message,from:{id:123,is_bot:true}}},{TELEGRAM_TOKEN:"123:test"}),"new");
 assert.equal(t.context.replyMode({reply_to_message:{...message,from:{id:321,is_bot:true}}},{TELEGRAM_TOKEN:"123:test"}),null);
});
test("project notes do not cross scopes",async()=>{
 const t=makeEnv();await t.context.ensureSchema(t.env);
 for(const name of ["alpha","beta"]){
  await t.context.projectCommand(t.env,"123","/project",name);
  await t.context.projectCommand(t.env,"123","/note","note-"+name);
 }
 assert.equal(await t.context.activeProject(t.env,"123"),"beta");
 assert.doesNotMatch(await t.context.projectNotes(t.env,"123","beta"),/alpha/);
 await t.context.projectCommand(t.env,"123","/project","off");
 assert.equal(await t.context.activeProject(t.env,"123"),"");
});
test("encrypted FIFO claims once, failed delivery retries saved result only",async()=>{
 const t=makeEnv();t.env.VAULT_KEY="test";await t.context.ensureSchema(t.env);
 let seen=[];t.context.agentTurn=async(e,c,text)=>{seen.push(text);return {text:"answer "+text}};
 for(let i of [1,1,2])await t.context.enqueueTurn(t.env,"123",i,"private"+i);
 assert.doesNotMatch(JSON.stringify(t.sql.prepare("SELECT * FROM turn_inbox").all()),/private/);
 t.setFail(true);
 await Promise.all([1,2].map(()=>t.context.drainInbox(t.env,"123")));
 assert.deepEqual(seen,["private1"]);t.setFail(false);t.tick(31000);
 await t.context.drainInbox(t.env,"123");await t.context.drainInbox(t.env,"123");
 assert.deepEqual(seen,["private1","private2"]);assert.equal(t.sql.prepare("SELECT count(*) n FROM turn_inbox").get().n,0);
});
test("context budget preserves system, original request, tool results and smaller retry",async()=>{
 const t=makeEnv();
 const messages=[{role:"system",content:"rules"},{role:"user",content:"request"},{role:"assistant",content:"tool"},{role:"user",content:"نتیجه ابزار "+"ب".repeat(40000)+"end"}];
 const a=t.context.packContext(messages,"groq"),b=t.context.packContext(messages,"groq",true);
 assert.equal(a[0].content,"rules");assert.ok(b.some(x=>x.content==="request"));assert.ok(b.at(-1).content.endsWith("end"));
 assert.ok(Buffer.byteLength(JSON.stringify(b))<Buffer.byteLength(JSON.stringify(a)));
 assert.equal(messages.at(-1).content.includes("کوتاه"),false);
});
test("413 retries once with compact input and same provider",async()=>{
 const t=makeEnv();await t.context.ensureSchema(t.env);t.env.KAYA_API_KEY="mock";
 const sizes=[];t.context.invokeModelRoute=async(e,r,m)=>{sizes.push(m.at(-1).content.length);return sizes.length===1?"⚠️ AI_ERROR HTTP 413":"OK"};
 assert.equal(await t.context.callAI(t.env,[{role:"user",content:"X".repeat(90000)}]),"OK");
 assert.equal(sizes.length,2);assert.ok(sizes[1]<sizes[0]);
});
test("task routing respects manual settings and uses sufficiently sampled successes",async()=>{
 const t=makeEnv();await t.context.ensureSchema(t.env);
 const candidates=[{id:"deepseek",ready:true},{id:"groq",ready:true}];
 for(let i=0;i<7;i++)await t.context.recordExperience(t.env,"model","groq","coding",true,200);
 assert.equal((await t.context.smartOrder(t.env,candidates,"auto","coding"))[0].id,"groq");
 assert.equal((await t.context.smartOrder(t.env,candidates,"deepseek","coding"))[0].id,"deepseek");
 assert.equal((await t.context.smartOrder(t.env,candidates,"auto","planning"))[0].id,"deepseek");
});
test("encrypted snapshot restores notes and memory, fails closed with wrong key",async()=>{
 const t=makeEnv();await t.context.ensureSchema(t.env);Object.assign(t.env,{GITHUB_REPO:"mock",VAULT_KEY:"key"});
 let files=new Map();t.context.ghWrite=async(e,k,v)=>files.set(k,v);
 t.context.ghRead=async(e,k)=>files.has(k)?{text:files.get(k)}:null;
 await t.context.projectCommand(t.env,"123","/project","project-A");
 t.sql.prepare("INSERT INTO memories(content,created_at,category) VALUES('private-memory',0,'general')").run();
 const schedule=await t.context.examStorageKey(t.env,"123");
 await t.context.setSetting(t.env,schedule,JSON.stringify({rows:[{title:"private-exam-title",key:"2027-01-26",minute:480,end:540}]}));
 await t.context.backupToGitHub(t.env);assert.equal(files.size,1);assert.doesNotMatch(files.get("snapshot.enc.json"),/private-memory|project-A|private-exam-title/);
 t.sql.exec("DELETE FROM workspaces; DELETE FROM memories; DELETE FROM settings WHERE key GLOB 'exam_schedule:*'");
 await t.context.restoreFromGitHub(t.env);
 assert.equal(t.sql.prepare("SELECT name FROM workspaces").get().name,"project-A");
 assert.equal((await t.context.storedExams(t.env,"123"))[0].title,"private-exam-title");
 assert.equal(t.sql.prepare("SELECT content FROM memories").get().content,"private-memory");
 t.env.VAULT_KEY="wrong";await assert.rejects(t.context.restoreFromGitHub(t.env));
});
test("specialist stages include independent review, final synthesis and feedback",async()=>{
 const t=makeEnv();await t.context.ensureSchema(t.env);
 const j=await t.context.createDurableJob(t.env,"123","code review",{team:true});
 assert.equal(j.total,4);let roles=[];t.context.callAI=async(e,m,o)=>{roles.push(m[0].content);o.trace.used="groq";return "result"};
 for(let i=0;i<4;i++)await t.context.runDurableJob(t.env,"123",j.id);
 assert.match(roles[1],/software engineer/);assert.match(roles[2],/critical reviewer/);
 await t.context.handleCallback(t.env,{id:"cb",data:"ui:up:"+j.id,message:{chat:{id:123},message_id:4}});
 assert.equal((await t.context.getDurableJob(t.env,"123",j.id)).rating,1);
});
test("research flags unsupported links and single domain",()=>{
 const t=makeEnv();const r=t.context.auditResearch("see https://example.org",["https://example.com/"]);
 assert.match(r,/دامنه/);assert.match(r,/لینک/);
});
test("Scoped graph reads two hops without mixing projects",async()=>{
 const {context:c,env}=makeEnv();await c.ensureSchema(env);
 for(const q of ["alpha | owns | beta","beta | requires | gamma"])await c.assistantRoute(env,"123",{},"/linkfact "+q);
 assert.equal((await c.graphContext(env,'["123",""]',"alpha")).length,2);
 assert.equal((await c.graphContext(env,'["123","other"]',"alpha")).length,0);
});
test("image studio posts reference as multipart, returns binary to Telegram",async()=>{
 const {context:c,env}=makeEnv();let data,output;
 c.fetchTelegramImage=async()=>({b64:"AQID",mime:"image/png"});
 env.AI={run:async(_,x)=>{data=await new Response(x.multipart.body,{headers:{"content-type":x.multipart.contentType}}).formData();return {image:"iVBORw0KGgo="}}};
 c.sendBinaryDocument=async(e,ch,name)=>{output=name;return true};
 await c.imageStudio(env,"123",{photo:[{}]},"افقی",true);
 assert.equal(data.get("input_image_0").size,3);assert.equal(data.get("width"),"1536");assert.equal(output,"Trendify.png");
});
test("music only sends a saved Telegram file, link intent bypasses library",async()=>{
 const {env,context:c,calls}=makeEnv();await c.ensureSchema(env);
 await c.assistantRoute(env,"123",{audio:{file_id:"owned"}},"/saveaudio sunrise");
 await c.musicFromLibrary(env,"آهنگ sunrise");assert.equal(calls.at(-1).audio,"owned");
 assert.equal(c.wantsLink("لینک آهنگ"),true);assert.equal(c.wantsLink("خودشو نه لینک"),false);
});
test("PDF delivery refuses HTML, permits bounded PDF, never follows redirect",async()=>{
 const {env,context:c}=makeEnv();let count=0;
 c.sendBinaryDocument=async()=>{count++;return true};
 const rows=[{title:"manual",url:"https://manual.example/manual.pdf"}];
 for(const data of ["<html>","%PDF-1.7\n"+"X".repeat(54)+"%%EOF"]){
   c.fetch=async(u,o)=>{assert.equal(o.redirect,"manual");return new Response(data)};
   await c.deliverPublicPdf(env,rows,"manual");
 }assert.equal(count,1);
});
test("four independent product queries deduplicate sources; verifier rejects partial support",async()=>{
 const {env,context:c}=makeEnv();let n=0;
 c.webSearchRows=async()=>{n++;return [{url:"https://a.example/",text:"گوشی"}]};
 assert.equal((await c.searchAcross(env,"قیمت گوشی")).rows.length,1);assert.equal(n,4);
 c.callAI=async()=>JSON.stringify({keep:[1]});
 assert.equal((await c.verifyEvidence(env,["a","b"],[],"q",Date.now()+1e11)).join(),"b");
});
test("partial completion cannot count as a final response",async()=>{
 const {env,context:c}=makeEnv();
 env.AI={run:async()=>({choices:[{message:{content:"half"},finish_reason:"length"}]})};
 assert.ok(vm.runInContext("isAIError",c)(await c.callWorkersAI(env,[])));
});
test("watch avoids duplicate notifications for unchanged sources",async()=>{
 const {env,context:c,sql,now}=makeEnv();await c.ensureSchema(env);
 c.webSearchRows=async()=>[{url:"https://example.org",title:"News",text:"update"}];
 await c.assistantRoute(env,"123",{},"/watch اخبار علمی");
 for(const d of ["1","2"])await c.followUpTick(env,d,now());
 assert.equal(sql.prepare("select count(*) n from proactive_outbox where kind='watch'").get().n,1);
 await c.assistantRoute(env,"123",{},"/watch off");
 assert.equal(sql.prepare("select count(*) n from proactive_outbox where kind='watch'").get().n,0);
});

test("PDF upload preserves caption and document MIME",async()=>{
 const {env,context:c}=makeEnv();let file;
 c.fetch=async(u,o)=>{
   if(String(u).includes("api.telegram.org")){file=o.body;return Response.json({ok:true})}
   return new Response("%PDF-1.6"+" ".repeat(120)+"%%EOF")
 };
 await c.deliverPublicPdf(env,[{url:"https://manual.example/manual.pdf",title:"manual"}],"manual");
 assert.equal(file.get("document").type,"application/pdf");
 assert.match(file.get("caption"),/manual/);
});
test("PDF extraction accepts only real headers and handles conversion failures",async()=>{
 const {env,context:c}=makeEnv();let n=0;
 env.AI={toMarkdown:async({blob})=>{n++;assert.equal(blob.type,"application/pdf");return {format:"markdown",data:"درس"}}};
 const b=new TextEncoder().encode("%PDF-1.7");
 assert.ok((await c.extractText("x.pdf","",b.slice(1),env)).error);
 assert.equal((await c.extractText("x.pdf","",b,env)).text,"درس");
 assert.equal(n,1);env.AI.toMarkdown=async()=>({format:"error",data:"internal"});
 assert.ok((await c.extractText("x.pdf","",b,env)).error);
});
test("fresh task occurs once in model input, resumable next turn",async()=>{
 const {env,context:c}=makeEnv();await c.ensureSchema(env);
 const q="برایم یک داستان کوتاه بنویس";let inputs=[];
 c.callAI=async(e,m)=>{inputs.push(JSON.stringify(m));return "یک داستان کوتاه"};
 await c.agentTurnInner(env,"123",q,false,null,null);
 assert.equal(inputs[0].split(q).length,2);
 assert.equal(JSON.parse(await c.getSetting(env,"current_task")).text,q);
});
test("packing does not reinsert duplicate excerpts or stale photos",()=>{
 const {context:c}=makeEnv(),a={role:"user",content:"test phrase"};
 assert.equal(c.packContext([a,{role:"user",content:[{type:"image_url"}]},a],"auto").length,1);
});
test("graph restore rejects another owner or malformed edges",()=>{
 const {env,context:c}=makeEnv();const row={key:'graph:["123",""]',value:'[["a","b","c"]]'};
 assert.ok(c.validGraphBackup(env,row));assert.ok(!c.validGraphBackup(env,{...row,key:'graph:["456",""]'}));
 assert.ok(!c.validGraphBackup(env,{...row,value:'[{}]'}));
});
test("currency and scale must match the cited price",()=>{
 const {context:c}=makeEnv();
 assert.equal(c.priceSupported("۱۲ میلیون تومان","۱۲ میلیون ریال"),false);
 assert.equal(c.priceSupported("۱۲ میلیون تومان","۱۲ هزار تومان"),false);
 assert.equal(c.priceSupported("۱۲ میلیون تومان","12 میلیون تومان"),true);
});
test("daily risk flags near deadlines even with a booked session",()=>{
 const {context:c}=makeEnv(),g={next_at:12,deadline_at:15,weekly_minutes:90,done_minutes:30};
 assert.equal(c.goalRisk(g,10).rank,2);assert.equal(c.goalRisk(g,16).rank,3);
 assert.equal(c.goalRisk({...g,done_minutes:90},10).rank,0);
});
test("repair cannot chain through inserted text or overlap",()=>{
 const {context:c}=makeEnv();
 assert.throws(()=>c.checkedPatch("abcd",[{find:"abc",replace:"xx"},{find:"xx",replace:"test"}]));
 assert.throws(()=>c.checkedPatch("abcd",[{find:"abc",replace:"xx"},{find:"cd",replace:"test"}]));
});
test("MCP rejects foreign chats, private destinations and unknown tools before transport",async()=>{
 const {env,context:c}=makeEnv();let n=0;c.fetch=async()=>{n++;throw Error()};
 env.MCP_URL="https://127.0.0.1/api";env.MCP_READ_TOOLS="lookup";
 await c.mcpRead(env,"123","lookup");env.MCP_URL="https://example.org/api";
 await c.mcpRead(env,"456","lookup");await c.mcpRead(env,"123","write");
 assert.equal(n,0);
});
test("MCP negotiates session and only invokes approved read tools",async()=>{
 const {env,context:c}=makeEnv();env.MCP_URL="https://example.org/mcp";env.MCP_READ_TOOLS="lookup,write";let calls=[];
 c.fetch=async(u,o)=>{
   const {method,id,params}=JSON.parse(o.body);calls.push(method);
   if(id!==1)assert.equal(o.headers["Mcp-Session-Id"],"sid");
   if(!id)return new Response(null,{status:202});
   const result=id===1?{protocolVersion:params.protocolVersion,capabilities:{tools:{}}}:id===2?{tools:[{name:"lookup",annotations:{readOnlyHint:true}},{name:"write"}]}:{content:[{type:"text",text:"result"}]};
   return Response.json({jsonrpc:"2.0",id,result},{headers:{"Mcp-Session-Id":"sid"}});
 };
 assert.match(await c.mcpRead(env,"123","lookup {}"),/result/);
 await c.mcpRead(env,"123","write");
 assert.equal(calls.filter(x=>x==="tools/call").length,1);
});
