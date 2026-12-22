// Commit one authenticated manifest last. Large snapshots use immutable chunk paths.
async function sealBackup(env,prefix,files){
  const packed=await encryptSecret(env,JSON.stringify({version:2,files}));
  const manifest={version:2};
  if(packed.length<=850000)manifest.payload=packed;
  else{
    manifest.id=crypto.randomUUID();
    manifest.parts=Math.ceil(packed.length/800000);
    if(manifest.parts>24)throw Error("حجم نسخه پشتیبان بیش از حد مجاز است.");
    for(let i=0;i<manifest.parts;i++)await ghWrite(env,prefix+"blocks/"+manifest.id+"/"+i,packed.slice(i*800000,(i+1)*800000));
  }
  await ghWrite(env,prefix+"snapshot.enc.json",JSON.stringify(manifest));
}
async function openBackup(env,prefix=""){
  const file=await ghRead(env,prefix+"snapshot.enc.json");
  if(!file)return null;
  const manifest=JSON.parse(file.text);
  if(manifest.version!==2)throw Error("نسخه پشتیبان ناشناخته است");
  let payload=manifest.payload;
  if(!payload){
    if(!/^[a-f0-9-]{36}$/.test(manifest.id)||!Number.isInteger(manifest.parts)||manifest.parts<1||manifest.parts>24)throw Error("نسخه پشتیبان ناقص است");
    payload="";
    for(let i=0;i<manifest.parts;i++)payload+=(await ghRead(env,prefix+"blocks/"+manifest.id+"/"+i)).text;
  }
  const data=JSON.parse(await decryptSecret(env,payload));
  if(data.version!==2||!data.files?.["planner.enc.json"]||!data.files["memories.json"])throw Error("نسخه پشتیبان معتبر نیست");
  return data.files;
}
async function restoreWorkspace(env,files,stmts){
  const planner=JSON.parse(await decryptSecret(env,JSON.parse(files["planner.enc.json"]).ciphertext));
  if(planner.version!==1)throw Error("نسخه تقویم نامعتبر است");
  const sets={...planner.tables,workspaces:JSON.parse(files["workspaces.json"])};
  for(const name of ["planner_goals","planner_events","planner_logs","planner_preferences","planner_routines","planner_routine_instances","planner_reminders","workspaces"]){
    if(!Array.isArray(sets[name]))throw Error("جدول پشتیبان ناقص است");
    const columns=(await env.DB.prepare("PRAGMA table_info("+name+")").all()).results.map(x=>x.name);
    for(const row of sets[name]){
      if(name==="planner_reminders"){
        row.chat_id=String(env.OWNER_ID);
        if(!row.sent_at&&row.remind_at<Date.now())continue;
      }
      if(name==="workspaces")row.owner=String(env.OWNER_ID);
      const keys=columns.filter(k=>Object.hasOwn(row,k)&&/^\w+$/.test(k));
      if(!keys.length)throw Error("داده ناقص است");
      stmts.push(env.DB.prepare("INSERT OR IGNORE INTO "+name+"("+keys.join(",")+") VALUES("+keys.map(()=>"?").join(",")+")").bind(...keys.map(k=>row[k])));
    }
  }
}
