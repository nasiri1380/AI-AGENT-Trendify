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
test("Telegram start > menu > team > reply > task and project chat",async()=>{
 const t=makeEnv();Object.assign(t.env,{TELEGRAM_TOKEN:"555:test",WEBHOOK_SECRET:"local",VAULT_KEY:"local"});
 const chat={id:123},from={id:123};let uid=0;
 const send=async object=>{
 const jobs=[];let ans=await t.context.__worker.fetch(new Request("https://worker.example/",{method:"POST",headers:{"Content-Type":"application/json","X-Telegram-Bot-Api-Secret-Token":"local"},body:JSON.stringify({update_id:++uid,...object})}),t.env,{waitUntil(p){jobs.push(p)}});
 await Promise.all(jobs);assert.equal(ans.status,200);return t.calls.at(-1)};
 const msg=(text,reply_to_message)=>send({message:{message_id:uid+10,chat,from,text,reply_to_message}});
 const click=data=>send({callback_query:{data,id:String(uid),message:{chat,message_id:42},from}});
 const home=await msg("/start");assert.equal(home.reply_markup.inline_keyboard.length,3);
 await click("ui:tools");const team=await click("ui:team");
 const created=await msg("تحلیل فروش دوره", {...team,from:{id:555,is_bot:true}});
 assert.match(created.text,/صف/);
 assert.equal(JSON.parse(t.sql.prepare("SELECT steps_json FROM durable_jobs").get().steps_json).length,4);
 await msg("/project demo");await msg("/note testing");
 t.context.callAI=async(e,m,o)=>{assert.match(m[0].content,/testing/);return "Hello"};
 const out=await msg("سلام");assert.match(out.text,/Hello/);
 assert.equal(t.sql.prepare("SELECT count(*) n FROM turn_inbox").get().n,0);
});
