// ==================== یادگیری ====================

const clip = (v, n) => (typeof v === "string" ? v.trim().slice(0, n) : "");

function learningNeedsApproval(data){
  return [data?.delete_memories,data?.delete_skills,data?.skills].some(x=>Array.isArray(x)&&x.length>0);
}
async function applyLearning(env, data, opts = {}) {
  const now = Date.now();
  const stmts = [];
  const summary = [];

  const [memRows, skillRows] = await Promise.all([
    env.DB.prepare("SELECT id,content,category FROM memories").all(),
    env.DB.prepare("SELECT name, instructions FROM skills").all()
  ]);
  const memSet = new Set(memRows.results.map((m) => normalizeRecall(m.content)));
  const skillMap = new Map(skillRows.results.map((s) => [s.name, s.instructions]));
  let memRoom = MAX_MEMORIES - memRows.results.length;

  for (const m of (Array.isArray(data.memories) ? data.memories : []).slice(0, 5)) {
    const raw=clip(typeof m==="string"?m:m?.content,300),t=redactRecall(raw);
    const key=normalizeRecall(t);
    if(t&&raw===t&&memRoom>0&&!memSet.has(key)){
      const category=recallCategory(t,typeof m==="object"?m?.category:"");
      stmts.push(env.DB.prepare("INSERT OR IGNORE INTO memories (content,created_at,category) VALUES (?,?,?)").bind(t,now,category));
      memSet.add(key);
      memRoom--;
      summary.push(opts.dryRun?`حافظه: ${t}`:"یک مورد به حافظه اضافه شد.");
    }
  }
  for (const id of (opts.dryRun||opts.approved?Array.isArray(data.delete_memories)?data.delete_memories:[]:[]).slice(0,5)) {
    if (Number.isInteger(id)&&memRows.results.some(m=>m.id===id)) {
      stmts.push(env.DB.prepare("DELETE FROM memories WHERE id = ?").bind(id));
      summary.push(opts.dryRun?`حذف حافظه #${id}: ${clip(memRows.results.find(m=>m.id===id)?.content,300)}`:`فراموش شد: #${id}`);
    }
  }
  for (const s of (opts.dryRun||opts.approved?Array.isArray(data.skills)?data.skills:[]:[]).slice(0,3)) {
    const name = clip(s && s.name, 60);
    const ins = clip(s && s.instructions, 1200);
    if (!name || !ins) continue;
    if (!skillMap.has(name) && skillMap.size >= MAX_SKILLS) continue;
    if (skillMap.get(name) === ins) continue;
    stmts.push(
      env.DB.prepare(
        "INSERT INTO skills (name, instructions, updated_at) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET instructions = excluded.instructions, updated_at = excluded.updated_at"
      ).bind(name, ins, now)
    );
    summary.push(opts.dryRun?`مهارت «${name}»: ${ins}`:`اسکیل: ${name}`);
  }
  for (const n of (opts.dryRun||opts.approved?Array.isArray(data.delete_skills)?data.delete_skills:[]:[]).slice(0,3)) {
    if (typeof n === "string" && skillMap.has(n)) {
      stmts.push(env.DB.prepare("DELETE FROM skills WHERE name = ?").bind(n));
      summary.push(opts.dryRun?`حذف مهارت «${n}»: ${clip(skillMap.get(n),1200)}`:`حذف اسکیل: ${n}`);
    }
  }

  if (stmts.length && !opts.dryRun){
    const results=await env.DB.batch(stmts);
    for(let i=results.length-1;i>=0;i--)if(results[i].meta?.changes===0)summary.splice(i,1);
    return {changes:summary.length,summary};
  }
  return { changes: stmts.length, summary };
}

// برای دستور /learn (تماس جداگانه و صریح)
async function reflect(env, userText) {
  const [memories, skills] = await Promise.all([
    retrieveRecall(env,String(env.OWNER_ID||""),userText,{saved:true,history:false}).then(x=>({results:x.memories})),
    env.DB.prepare("SELECT name, instructions FROM skills ORDER BY name").all()
  ]);

  const prompt = `تو بخش «یادگیری» یک ایجنت هستی. دستور کاربر را بررسی کن و تصمیم بگیر چه چیزی ذخیره شود.
- اطلاعات پایدار → memories. روش کاری یا رفتار خواسته‌شده → skills (name کوتاه و instructions روشن).
- خروجی فقط یک JSON معتبر باشد، بدون هیچ متن اضافه:
{"memories":[],"delete_memories":[],"skills":[],"delete_skills":[]}

حافظه‌های فعلی:
${memories.results.map((m) => `[${m.id}] ${m.content}`).join("\n") || "(خالی)"}

اسکیل‌های فعلی:
${skills.results.map((s) => `${s.name}: ${s.instructions}`).join("\n") || "(خالی)"}

دستور کاربر: ${userText}`;

  const raw = await callAI(env, [{ role: "user", content: prompt }], { temperature: 0.2, max_tokens: 1500 });
  await setSetting(env, "last_reflection", String(raw).slice(0, 1500));
  const data = parseJSON(raw);
  if (!data) return { ok: false, raw, changes: 0, summary: [] };
  if(learningNeedsApproval(data)){
    const r=await applyLearning(env,data,{dryRun:true});
    return {ok:true,raw,...r,review:r.changes?data:null};
  }
  const r = await applyLearning(env, data);
  return { ok: true, raw, ...r };
}

// ==================== پاکسازی شبانه + گزارش هفتگی ====================
async function nightlyMaintenance(env, scheduledTime) {
  const [memories, skills, lastRaw, mx] = await Promise.all([
    env.DB.prepare("SELECT id, content, created_at FROM memories ORDER BY id DESC LIMIT 80").all(),
    env.DB.prepare("SELECT name, instructions, updated_at FROM skills ORDER BY name").all(),
    getSetting(env, "last_consolidation"),
    env.DB.prepare(
      "SELECT MAX(t) AS t FROM (SELECT MAX(created_at) AS t FROM memories UNION ALL SELECT MAX(updated_at) AS t FROM skills)"
    ).first()
  ]);

  const last = parseInt(lastRaw || "0", 10);
  const changed = ((mx && mx.t) || 0) > last;

  // فقط وقتی چیزی عوض شده و حافظه به‌اندازه کافی بزرگ است (صرفه‌جویی در سهمیه)
  if (changed && (memories.results.length > 10 || skills.results.length > 5)) {
    const prompt = `نمونه محدود حافظه و اسکیل‌های زیر را فقط برای پیشنهاد مرور کن: موارد تکراری را مشخص کن و متن‌ها را کوتاه و دقیق کن. داده‌های خارج از این نمونه نباید حذف یا جایگزین شوند. چیز مهمی را حذف نکن و چیزی از خودت اضافه نکن. سقف: ${MAX_MEMORIES} حافظه و ${MAX_SKILLS} اسکیل.
خروجی فقط JSON معتبر: {"memories":["..."],"skills":[{"name":"...","instructions":"..."}]}

حافظه‌ها:
${memories.results.map((m) => `- ${m.content}`).join("\n")}

اسکیل‌ها:
${skills.results.map((s) => `${s.name}: ${s.instructions}`).join("\n")}`;

    const raw = await callAI(env, [{ role: "user", content: prompt }], { temperature: 0.1, max_tokens: 3000 });
    const data = parseJSON(raw);

    if (data && Array.isArray(data.memories) && Array.isArray(data.skills)) {
      // Automatic model rewrites cannot reliably preserve IDs/categories or distinguish disabled skills.
      // Save a review-only draft; no destructive writes to memories/skills happen unattended.
      const proposal={
        memories:data.memories.slice(0,MAX_MEMORIES).map(x=>clip(x,300)).filter(Boolean),
        skills:data.skills.slice(0,MAX_SKILLS).map(x=>({name:clip(x?.name,60),instructions:clip(x?.instructions,1200)})).filter(x=>x.name&&x.instructions)
      };
      await setSetting(env,"last_consolidation_proposal",JSON.stringify(proposal));
      await setSetting(env,"last_consolidation",String(Date.now()));
    }
  }

  if(env.OWNER_ID)await archiveOldMessages(env,String(env.OWNER_ID));

  await env.DB.prepare("DELETE FROM pending WHERE created_at < ?").bind(Date.now() - 86400000).run();
  await env.DB.prepare("DELETE FROM settings WHERE key LIKE 'planner_last_turn:%' AND json_valid(value) AND CAST(json_extract(value,'$.at') AS INTEGER)<?").bind(Date.now()-2*3600000).run().catch(()=>{});
  await env.DB.prepare("UPDATE improvement_proposals SET status='expired',updated_at=? WHERE status='awaiting_approval' AND created_at<?").bind(Date.now(),Date.now()-PENDING_TTL).run().catch(()=>{});
  await env.DB.prepare("UPDATE agent_tasks SET status='interrupted',updated_at=? WHERE status='running' AND updated_at<?").bind(Date.now(),Date.now()-30*60000).run().catch(()=>{});
  await env.DB.prepare("DELETE FROM agent_tasks WHERE created_at < ? AND status <> 'running'").bind(Date.now()-90*86400000).run().catch(()=>{});
  await env.DB.prepare("DELETE FROM improvement_proposals WHERE status IN ('rejected','expired','failed') AND created_at < ?").bind(Date.now()-90*86400000).run().catch(()=>{});
  await env.DB.prepare("DELETE FROM usage_daily WHERE day < date('now','-180 day')").run().catch(()=>{});
  await env.DB.prepare("DELETE FROM provider_events WHERE ts < ?").bind(Date.now()-180*86400000).run().catch(()=>{});
  await env.DB.batch([
    env.DB.prepare("DELETE FROM experience_daily WHERE day<?").bind(new Date(Date.now()-180*86400000).toISOString().slice(0,10)),
    env.DB.prepare("DELETE FROM proactive_slots WHERE created_at<?").bind(Date.now()-14*86400000),
    env.DB.prepare("DELETE FROM proactive_outbox WHERE created_at<?").bind(Date.now()-14*86400000)
  ]).catch(()=>{});

  await env.DB.prepare("DELETE FROM repair_counts WHERE last_at<?").bind(Date.now()-30*86400000).run().catch(()=>{});
  await backupToGitHub(env).catch((e) => console.error("backup failed", e));

  // جمعه‌ها (UTC) گزارش هفتگی
  if (env.OWNER_ID && new Date(scheduledTime || Date.now()).getUTCDay() === 5) {
    await send(env, String(env.OWNER_ID), await weeklyReport(env));
  }
}

async function weeklyReport(env) {
  const since = Date.now() - 7 * 86400000;
  const [newMem, newSkills, totM, totS, msgs] = await Promise.all([
    env.DB.prepare("SELECT content FROM memories WHERE created_at > ? ORDER BY id DESC LIMIT 10").bind(since).all(),
    env.DB.prepare("SELECT name FROM skills WHERE updated_at > ? ORDER BY updated_at DESC LIMIT 10").bind(since).all(),
    env.DB.prepare("SELECT COUNT(*) AS c FROM memories").first(),
    env.DB.prepare("SELECT COUNT(*) AS c FROM skills").first(),
    env.DB.prepare("SELECT COUNT(*) AS c FROM messages WHERE role = 'user' AND created_at > ?").bind(since).first()
  ]);

  let t = "📊 گزارش هفتگی من\n\n";
  t += `پیام‌های این هفته: ${(msgs && msgs.c) || 0}\n`;
  t += `کل حافظه: ${(totM && totM.c) || 0} مورد | کل اسکیل: ${(totS && totS.c) || 0} مورد\n\n`;
  t += newMem.results.length
    ? "🧠 چیزهای تازه‌ای که یاد گرفتم:\n" + newMem.results.map((m) => `• ${m.content}`).join("\n") + "\n\n"
    : "🧠 این هفته حافظه‌ی تازه‌ای نداشتم.\n\n";
  t += newSkills.results.length
    ? "🛠 اسکیل‌های ساخته/اصلاح‌شده:\n" + newSkills.results.map((s) => `• ${s.name}`).join("\n") + "\n\n"
    : "🛠 این هفته اسکیل جدیدی نساختم.\n\n";
  t += "اگر چیزی اشتباه است: /memories و /forget شماره، یا /skills و /delskill نام.";
  return t;
}
