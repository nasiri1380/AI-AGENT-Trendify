async function activeProject(env,chat){
  return await getSetting(env,"project:"+chat)||"";
}
async function projectSummary(env,chat){
  const current=await activeProject(env,chat);
  const rows=(await env.DB.prepare("SELECT name,notes FROM workspaces WHERE owner=? ORDER BY touched DESC LIMIT 20").bind(chat).all()).results;
  return "📁 پروژه‌ها\n"+(rows.map(x=>(x.name===current?"● ":"○ ")+x.name).join("\n")||"هنوز پروژه‌ای نساختی.")+
    "\n\n/project نام — ایجاد یا انتخاب\n/note متن — ذخیره در پروژه\n/project off — خروج\n\n"+(rows.find(x=>x.name===current)?.notes||"").slice(-2400);
}
async function projectCommand(env,chat,cmd,arg){
  if(!ownsJob(env,chat))return;
  if(!arg)return panel(env,chat,"projects");
  if(redactRecall(arg)!==arg||arg.length>1500)return send(env,chat,"متن کوتاه و بدون اطلاعات ورود بفرست.");
  if(cmd==="/note"){
    const name=await activeProject(env,chat);
    if(!name)return send(env,chat,"اول با /project نام پروژه رو انتخاب کن.");
    await env.DB.prepare("UPDATE workspaces SET notes=substr(notes||char(10)||?,-8000),touched=? WHERE owner=? AND name=?").bind(arg,Date.now(),chat,name).run();
  }else{
    if(arg.length>50)return send(env,chat,"نام پروژه حداکثر ۵۰ کاراکتره.");
    const name=arg==="off"?"":arg;
    if(name)await env.DB.prepare("INSERT INTO workspaces(owner,name,notes,touched) VALUES(?,?,'',?) ON CONFLICT(owner,name) DO UPDATE SET touched=excluded.touched").bind(chat,name,Date.now()).run();
    await setSetting(env,"project:"+chat,name);
  }
  return panel(env,chat,"projects");
}
async function projectNotes(env,chat,name){
  if(!name)return "";
  const row=await env.DB.prepare("SELECT notes FROM workspaces WHERE owner=? AND name=?").bind(chat,name).first();
  return JSON.stringify({name,notes:row?.notes||""});
}
// One encrypted owner inbox. Stale leases are not automatically replayed:
// an interrupted agent turn may have already performed an external action.
async function enqueueTurn(env,chat,update,text,reference=null){
  const project=await activeProject(env,chat);
  const payload=await encryptSecret(env,JSON.stringify({text,project,reference}));
  await env.DB.prepare("INSERT OR IGNORE INTO turn_inbox(owner,uid,payload,created) VALUES(?,?,?,?)").bind(chat,update,payload,Date.now()).run();
}
async function drainInbox(env,chat){
  if(!ownsJob(env,chat))return;
  const now=Date.now(),token=crypto.randomUUID();
  const head=await env.DB.prepare("SELECT * FROM turn_inbox WHERE owner=? ORDER BY seq LIMIT 1").bind(chat).first();
  if(!head||head.until_ms>now)return;
  const win=await env.DB.prepare("UPDATE turn_inbox SET lease=?,until_ms=? WHERE seq=? AND until_ms<=? AND seq=(SELECT min(seq) FROM turn_inbox WHERE owner=?)").bind(token,now+180000,head.seq,now,chat).run();
  if(!win.meta.changes)return;
  const clear=()=>env.DB.prepare("DELETE FROM turn_inbox WHERE seq=? AND lease=?").bind(head.seq,token).run();
  try{
    if(head.lease&&!head.reply){
      await send(env,chat,"پردازش قبلی قطع شد. برای جلوگیری از تکرار عملیات، وضعیت رو بررسی کن و در صورت نیاز دوباره درخواست بده.");
      return await clear();
    }
    let out;
    if(head.reply)out=JSON.parse(await decryptSecret(env,head.reply));
    else{
      const data=JSON.parse(await decryptSecret(env,head.payload));
      out=await agentTurn(env,chat,data.text,{project:data.project,reference:data.reference});
      const saved=await env.DB.prepare("UPDATE turn_inbox SET reply=?,payload='' WHERE seq=? AND lease=?").bind(await encryptSecret(env,JSON.stringify(out)),head.seq,token).run();
      if(!saved.meta.changes)return;
    }
    // Persist delivery position with the encrypted reply, including the last ack
    // so a failed cleanup does not replay an already delivered response.
    await send(env,chat,out.text,out.markup,{next:out.delivered||0,ack:async delivered=>{
      const sealed=await encryptSecret(env,JSON.stringify({...out,delivered}));
      const result=await env.DB.prepare("UPDATE turn_inbox SET reply=?,until_ms=? WHERE seq=? AND lease=?").bind(sealed,Date.now()+180000,head.seq,token).run();
      if(!result.meta?.changes)throw Error("lease expired");
    }});
    await clear();
  }catch{
    await env.DB.prepare("UPDATE turn_inbox SET until_ms=? WHERE seq=? AND lease=?").bind(Date.now()+30000,head.seq,token).run();
  }
}
