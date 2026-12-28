// ==================== بکاپ و بازگردانی با گیت‌هاب ====================

const slug = (name) =>
  String(name).toLowerCase().replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "skill";

const b64enc = (str) => {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
};
const b64dec = (b64) => {
  const bin = atob(b64.replace(/\n/g, ""));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
};

function gh(env, path, init = {}) {
  const url = `https://api.github.com/repos/${env.GITHUB_REPO}/contents/` +
    path.split("/").map(encodeURIComponent).join("/");
  return fetch(url, {
    ...init,redirect:"manual",signal:AbortSignal.timeout(15000),
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "telegram-ai-agent",
      "Content-Type": "application/json"
    }
  });
}

async function ghRead(env, path) {
  const res = await gh(env, path);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GitHub ${res.status} on ${path}`);
  const j = await res.json();
  return { sha: j.sha, text: b64dec(j.content) };
}

async function ghList(env, dir) {
  const res = await gh(env, dir);
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`GitHub ${res.status} on ${dir}`);
  const j = await res.json();
  return Array.isArray(j) ? j : [];
}

async function ghWrite(env, path, content) {
  const existing = await ghRead(env, path);
  if (existing && existing.text === content) return;
  const res = await gh(env, path, {
    method: "PUT",
    body: JSON.stringify({
      message: `backup: ${path} (${new Date().toISOString().slice(0, 10)})`,
      content: b64enc(content),
      ...(existing ? { sha: existing.sha } : {})
    })
  });
  if (!res.ok) throw new Error(`GitHub write ${res.status} on ${path}`);
}

async function ghDelete(env, path, sha) {
  await gh(env, path, {
    method: "DELETE",
    body: JSON.stringify({ message: `backup: remove ${path}`, sha })
  });
}

async function backupToGitHub(env, prefix = "") {
  if (!env.GITHUB_TOKEN || !env.GITHUB_REPO) return false;
  const [memories, skills, persona, profilesRaw, activePersona, agentMemories, automations, modelSettings] = await Promise.all([
    env.DB.prepare("SELECT m.content,m.category,p.source,p.slot,p.expires,p.confidence FROM memories m LEFT JOIN fact_meta p ON p.id=m.id WHERE p.expires IS NULL OR p.expires>? ORDER BY m.id").bind(Date.now()).all(),
    env.DB.prepare("SELECT name,instructions,enabled FROM skills ORDER BY name").all(),
    getSetting(env, "persona"),
    getSetting(env, "persona_profiles"),
    getSetting(env, "persona_active"),
    env.DB.prepare("SELECT role,content,updated_at FROM agent_memories ORDER BY role").all(),
    env.DB.prepare("SELECT name,prompt,schedule,enabled,max_retries FROM automations ORDER BY created_at").all(),
    env.DB.prepare("SELECT provider,enabled FROM model_settings WHERE provider IN ('deepseek','qwen','groq','bynara','xkiro') ORDER BY provider").all()
  ]);
  let profiles = {};
  try { profiles = JSON.parse(profilesRaw || "{}") || {}; } catch {}
  const plannerTables=["planner_events","planner_goals","planner_logs","planner_preferences","planner_routines","planner_routine_instances","planner_reminders"];
  const plannerSnapshot={version:1,created_at:Date.now(),tables:{}};
  for(const table of plannerTables) {
    const fields=table==="planner_reminders"?"id,title,message,remind_at,sent_at,created_at":"*";
    plannerSnapshot.tables[table]=(await env.DB.prepare("SELECT "+fields+" FROM "+table).all()).results;
  }
  const files = {
    "planner.enc.json":JSON.stringify({version:1,algorithm:"AES-GCM",ciphertext:await encryptSecret(env,JSON.stringify(plannerSnapshot))},null,2),
    "persona.md": (persona || BASE_PERSONA) + "\n",
    "memories.md": memories.results.map((m) => "- " + m.content).join("\n") + "\n",
    "memories.json": JSON.stringify(memories.results, null, 2),
    "skills.json": JSON.stringify(skills.results, null, 2),
    "personas.json": JSON.stringify({ profiles, active: activePersona || "" }, null, 2),
    "agent_memories.json": JSON.stringify(agentMemories.results, null, 2),
    "automations.json": JSON.stringify(automations.results, null, 2),
    "models.json": JSON.stringify(modelSettings.results, null, 2)
  };
  files["workspaces.json"]=JSON.stringify((await env.DB.prepare("SELECT * FROM workspaces WHERE owner=?").bind(String(env.OWNER_ID)).all()).results);
  files["exam_schedules.json"]=JSON.stringify((await env.DB.prepare("SELECT key,value FROM settings WHERE key GLOB 'exam_schedule:*'").all()).results.filter(row=>jobJSON(row.key.slice("exam_schedule:".length),[])[0]===String(env.OWNER_ID)));
  files["relations.json"]=JSON.stringify((await env.DB.prepare("SELECT key,value FROM settings WHERE key LIKE 'graph:%'").all()).results);
  files["recipes.json"]=JSON.stringify((await env.DB.prepare("SELECT id,title,data,created FROM repair_recipes").all()).results);
  await sealBackup(env,prefix,files);








  return true;
}

async function requestRestoreApproval(env, chatId) {
  if (!env.GITHUB_TOKEN || !env.GITHUB_REPO) return send(env, chatId, "اتصال GitHub برای بازیابی بکاپ تنظیم نشده است.");
  try {
    const [memories, skills, personas, agentMemories, automations, models] = (await ghRead(env,"snapshot.enc.json"))?[true]:await Promise.all([
      ghRead(env, "memories.json"), ghRead(env, "skills.json"), ghRead(env, "personas.json"),
      ghRead(env, "agent_memories.json"), ghRead(env, "automations.json"), ghRead(env, "models.json")
    ]);
    if (![memories, skills, personas, agentMemories, automations, models].some(Boolean)) {
      return send(env, chatId, "هیچ بکاپ قابل‌بازیابی در GitHub پیدا نشد.");
    }
    const id = await createPending(env, chatId, "restore", {});
    return send(env, chatId,
      "⚠️ بازیابی بکاپ، داده‌های فعلی حافظه، اسکیل‌ها، شخصیت، تیم و اتوماسیون را با نسخه GitHub جایگزین می‌کند.\n\nتقویم و پروژه‌ها بدون جایگزینی رکوردهای موجود ادغام می‌شوند. قبل از بازیابی، یک نسخه ایمنی زمان‌دار از وضعیت فعلی در پوشه restore-safety ذخیره می‌کنم. ادامه بدهم؟",
      buttons(id, "✅ تأیید بازیابی", "❌ لغو"));
  } catch (e) {
    return send(env, chatId, "بررسی بکاپ ناموفق بود: " + String(e?.message || e).slice(0, 350));
  }
}

async function restoreFromGitHub(env) {
  if (!env.GITHUB_TOKEN || !env.GITHUB_REPO) throw new Error("GITHUB_TOKEN یا GITHUB_REPO تنظیم نشده");
  const now = Date.now(), stmts = [];
  const result = { skills: 0, memories: 0, persona: false, personaProfiles: 0, agentMemories: 0, automations: 0, models: 0 };
  const snapshot=await openBackup(env);
  const read=(env,path)=>snapshot?(Object.hasOwn(snapshot,path)?{text:snapshot[path]}:null):ghRead(env,path);
  for(const row of JSON.parse(snapshot?.["relations.json"]||"[]"))if(validGraphBackup(env,row))stmts.push(env.DB.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)").bind(row.key,row.value));
  for(const row of JSON.parse(snapshot?.["recipes.json"]||"[]")){
    if(/^[a-f0-9]{8}$/.test(row.id)&&validRecipe(jobJSON(row.data,null)))stmts.push(env.DB.prepare("INSERT OR IGNORE INTO repair_recipes(id,title,data,created,enabled) VALUES(?,?,?,?,0)").bind(row.id,row.title,row.data,row.created));
  }
  if(snapshot){
    await restoreWorkspace(env,snapshot,stmts);
    for(const row of JSON.parse(snapshot["exam_schedules.json"]||"[]")){
      const key=jobJSON(String(row.key).slice("exam_schedule:".length),null);
      if(!Array.isArray(key)||typeof key[1]!=="string"||!Array.isArray(jobJSON(row.value,null)?.rows))throw Error("برنامه امتحانات در بکاپ معتبر نیست");
      stmts.push(env.DB.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)").bind("exam_schedule:"+JSON.stringify([String(env.OWNER_ID),key[1]]),row.value));
    }
  }
  const [personaFile, memFile, memoriesJson, skillsJson, personasJson, agentMemoriesJson, automationsJson, modelsJson] = await Promise.all([
    read(env, "persona.md"), read(env, "memories.md"), read(env, "memories.json"),
    read(env, "skills.json"), read(env, "personas.json"), read(env, "agent_memories.json"),
    read(env, "automations.json"), read(env, "models.json")
  ]);
  const skillFiles = snapshot?[]:(await ghList(env, "skills")).filter((f) => f.name.endsWith(".md"));
  let parsedSkills = [];
  if (skillsJson) {
    try { const a=JSON.parse(skillsJson.text); if(Array.isArray(a)) parsedSkills=a.filter(x=>x&&x.name&&x.instructions).map(x=>({name:String(x.name),instructions:String(x.instructions),enabled:x.enabled===0?0:1})); } catch {}
  }
  if (!parsedSkills.length) {
    for (const f of skillFiles) {
      const file = await ghRead(env, f.path);
      if (!file) continue;
      const m = file.text.match(/^#\s*(.+?)\r?\n+([\s\S]*)$/);
      if (m && m[2].trim()) parsedSkills.push({ name:m[1].trim(), instructions:m[2].trim(), enabled:1 });
    }
  }
  if (parsedSkills.length) {
    stmts.push(env.DB.prepare("DELETE FROM skills"));
    for (const x of parsedSkills) stmts.push(env.DB.prepare(
      "INSERT OR REPLACE INTO skills (name,instructions,updated_at,enabled) VALUES (?,?,?,?)"
    ).bind(x.name,x.instructions,now,x.enabled));
    result.skills=parsedSkills.length;
  }
  let mems=[];
  if(memoriesJson){try{const a=JSON.parse(memoriesJson.text);if(Array.isArray(a))mems=a.filter(x=>x&&x.content).map(x=>({...x,content:String(x.content),category:String(x.category||"general")}));}catch{}}
  if(!mems.length&&memFile)mems=memFile.text.split("\n").filter(l=>l.startsWith("- ")).map(l=>({content:l.slice(2).trim(),category:"general"})).filter(x=>x.content);
  mems=mems.filter(x=>x.expires==null||Number.isSafeInteger(x.expires)&&x.expires>now);
  if(mems.length){
    stmts.push(env.DB.prepare("DELETE FROM memories"));
    for(const x of mems)stmts.push(env.DB.prepare("INSERT OR IGNORE INTO memories(content,created_at,category) VALUES(?,?,?)").bind(x.content,now,x.category));
    for(const x of mems)if(typeof x.source==="string")stmts.push(env.DB.prepare("INSERT OR IGNORE INTO fact_meta(id,source,slot,expires,confidence) SELECT id,?,?,?,? FROM memories WHERE content=?").bind(x.source,typeof x.slot==="string"?x.slot:null,x.expires??null,Number.isInteger(x.confidence)?x.confidence:null,x.content));
    result.memories=mems.length;
  }
  if(personasJson){
    try{
      const data=JSON.parse(personasJson.text),profiles=data&&data.profiles&&typeof data.profiles==="object"?data.profiles:{};
      const active=String(data.active||"");
      stmts.push(env.DB.prepare("INSERT INTO settings(key,value) VALUES('persona_profiles',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(JSON.stringify(profiles)));
      stmts.push(env.DB.prepare("INSERT INTO settings(key,value) VALUES('persona_active',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(active));
      if(active&&profiles[active]){
        stmts.push(env.DB.prepare("INSERT INTO settings(key,value) VALUES('persona',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(String(profiles[active])));
        result.persona=true;
      }else if(personaFile&&personaFile.text.trim()&&personaFile.text.trim()!==BASE_PERSONA){
        stmts.push(env.DB.prepare("INSERT INTO settings(key,value) VALUES('persona',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(personaFile.text.trim()));
        result.persona=true;
      }
      result.personaProfiles=Object.keys(profiles).length;
    }catch{}
  }else if(personaFile&&personaFile.text.trim()&&personaFile.text.trim()!==BASE_PERSONA){
    stmts.push(env.DB.prepare("INSERT INTO settings(key,value) VALUES('persona',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(personaFile.text.trim()));
    result.persona=true;
  }
  if(agentMemoriesJson){
    try{
      const data=JSON.parse(agentMemoriesJson.text);
      if(Array.isArray(data)){
        stmts.push(env.DB.prepare("DELETE FROM agent_memories"));
        for(const item of data){
          const role=String(item?.role||"");
          const content=String(item?.content||"").slice(-5000);
          if(["researcher","developer","reviewer"].includes(role)&&content)stmts.push(env.DB.prepare("INSERT INTO agent_memories(role,content,updated_at) VALUES(?,?,?)").bind(role,content,now));
        }
        result.agentMemories=data.filter(x=>x&&["researcher","developer","reviewer"].includes(String(x.role))&&String(x.content||"").trim()).length;
      }
    }catch{}
  }
  if(automationsJson){
    try{
      const data=JSON.parse(automationsJson.text);
      if(Array.isArray(data)){
        stmts.push(env.DB.prepare("DELETE FROM automations"));
        for(const item of data.slice(0,50)){
          const name=String(item?.name||"").trim().slice(0,80),prompt=String(item?.prompt||"").trim().slice(0,3000),schedule=String(item?.schedule||"").trim();
          const next=nextAutomationRun(schedule,now,env.TIMEZONE||"UTC");
          if(!name||!prompt||!next)continue;
          const id=crypto.randomUUID().replace(/-/g,"").slice(0,12),enabled=item.enabled===0?0:1,maxRetries=Math.max(1,Math.min(10,parseInt(item.max_retries,10)||3));
          stmts.push(env.DB.prepare("INSERT INTO automations(id,chat_id,name,prompt,schedule,enabled,next_run,retries,max_retries,created_at) VALUES(?,?,?,?,?,?,?,0,?,?)").bind(id,String(env.OWNER_ID),name,prompt,schedule,enabled,next,maxRetries,now));
          result.automations++;
        }
      }
    }catch{}
  }
  if(modelsJson){
    try{
      const data=JSON.parse(modelsJson.text);
      if(Array.isArray(data)){
        for(const item of data){
          const provider=String(item?.provider||"");
          if(!["deepseek","qwen","groq","bynara","xkiro"].includes(provider))continue;
          const enabled=item.enabled===0?0:1;
          stmts.push(env.DB.prepare("INSERT INTO model_settings(provider,secret_enc,enabled,updated_at) VALUES(?,NULL,?,?) ON CONFLICT(provider) DO UPDATE SET enabled=excluded.enabled,updated_at=excluded.updated_at").bind(provider,enabled,now));
          result.models++;
        }
      }
    }catch{}
  }
  if(stmts.length)await env.DB.batch(stmts);
  return result;
}

function validGraphBackup(env,row){
  if(typeof row?.key!=="string"||!row.key.startsWith("graph:")||typeof row.value!=="string")return false;
  const scope=jobJSON(row.key.slice(6),null),edges=jobJSON(row.value,null);
  return Array.isArray(scope)&&scope.length===2&&ownsJob(env,scope[0])&&typeof scope[1]==="string"&&
    Array.isArray(edges)&&edges.length<=100&&edges.every(e=>Array.isArray(e)&&e.length===3&&
      e.every(x=>typeof x==="string"&&x.trim()&&x.length<=90&&redactRecall(x)===x));
}
