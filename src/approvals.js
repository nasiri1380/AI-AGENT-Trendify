// ==================== تأیید کاربر (دکمه‌ها) ====================

async function requestImprovementApproval(env, chatId, tool) {
  if (!env.GITHUB_TOKEN) return {text:"برای ساخت Pull Request، توکن GitHub در Worker تنظیم نشده است.",markup:null};
  const title=String(tool.title||"").trim().slice(0,120);
  const summary=String(tool.summary||"").trim().slice(0,1600);
  const risk=String(tool.risk||"").trim().slice(0,1000);
  const testPlan=String(tool.test_plan||"").trim().slice(0,1600);
  const files=Array.isArray(tool.files)?tool.files.slice(0,5):[];
  if(!title||!summary||!testPlan||!files.length)return {text:"پیشنهاد ناقص است؛ عنوان، شرح، برنامه آزمون و حداقل یک فایل لازم است.",markup:null};
  if(files.some(file=>!repairModules.some(m=>file.path==="src/"+m+".js")))return {text:"تغییر فقط در ماژول‌های مجاز src امکان‌پذیر است."};
  let editsTotal=0;
  for(const file of files){
    if(!Array.isArray(file.edits)||!file.edits.length||file.edits.length>20)return {text:"برای هر فایل ۱ تا ۲۰ ویرایش FIND/REPLACE لازم است.",markup:null};
    editsTotal+=file.edits.length;
    for(const edit of file.edits)if(typeof edit?.find!=="string"||!edit.find||typeof edit?.replace!=="string"||edit.find.length>20000||edit.replace.length>30000)return {text:"ساختار یکی از ویرایش‌ها نامعتبر یا بیش از حد بزرگ است.",markup:null};
  }
  if(editsTotal>40)return {text:"حداکثر ۴۰ ویرایش در یک پیشنهاد مجاز است.",markup:null};
  const preview=files.map(f=>f.path+"\n"+f.edits.map(e=>"− "+e.find+"\n＋ "+e.replace).join("\n")).join("\n\n");
  if(preview.length>10000)return {text:"تغییر را به چند بخش کوچک‌تر تقسیم کن."};
  const expected=tool.pinned||(await githubRepoRequest(env,"git/ref/heads/main")).object.sha;
  if(!/^[a-f0-9]{40}$/.test(expected))return {text:"نسخه پایه مشخص نشد."};
  const id=crypto.randomUUID().replace(/-/g,"").slice(0,16),now=Date.now();
  await env.DB.prepare("INSERT INTO improvement_proposals(id,title,summary,risk,test_plan,files_json,status,created_at,updated_at) VALUES(?,?,?,?,?,?,'awaiting_approval',?,?)")
    .bind(id,title,summary,risk,testPlan,JSON.stringify(files),now,now).run();
  const pendingId=await createPending(env,chatId,"improvement",{proposalId:id,expected});
  await saveMessage(env,chatId,"assistant","(منتظر تأیید مالک برای ساخت Pull Request بهبود)\n"+LEARN_MARK+" {}");
  return {text:"🛠 پیشنهاد تغییر آماده بررسی است\n\n"+title+"\n"+summary+"\n\nریسک: "+(risk||"مشخص نشده")+"\n\nبرنامه آزمون: "+testPlan+"\n\n"+expected.slice(0,8)+"\n"+preview+"\n\nپس از تأیید، فقط یک شاخه و Pull Request ساخته می‌شود؛ انتشار مستقیم انجام نمی‌شود.",markup:buttons(pendingId,"✅ ساخت Pull Request","❌ رد پیشنهاد")};
}

async function githubRepoRequest(env,path,init={}) {
  const codeRepo=String(env.CODE_REPO||"nasiri1380/AI-AGENT-Trendify");
  if(!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(codeRepo))throw new Error("CODE_REPO نامعتبر است");
  const res=await fetch("https://api.github.com/repos/"+codeRepo+"/"+path,{
    signal:AbortSignal.timeout(12000),redirect:"error",...init,headers:{Authorization:"Bearer "+env.GITHUB_TOKEN,Accept:"application/vnd.github+json","X-GitHub-Api-Version":"2022-11-28","User-Agent":"trendify-agent",...(init.headers||{})}
  });
  const raw=await res.text();let data={};try{data=raw?JSON.parse(raw):{}}catch{}
  if(!res.ok)throw new Error("GitHub API HTTP "+res.status+": "+String(data.message||raw).slice(0,300));
  return data;
}

async function createPending(env, chatId, kind, payload) {
  const id = crypto.randomUUID().replace(/-/g, "").slice(0, 8);
  await env.DB.prepare("INSERT INTO pending (id, chat_id, kind, payload, created_at) VALUES (?, ?, ?, ?, ?)")
    .bind(id, chatId, kind, JSON.stringify(payload), Date.now()).run();
  return id;
}

async function requestApproval(env, chatId, userText, tool, prep) {
  const id = await createPending(env, chatId, "http", {
    service: String(tool.service).toLowerCase(), method: prep.method, path: tool.path, query: tool.query, body: tool.body
  });
  const bodyPart = prep.bodyText ? `\nBody:\n${prep.bodyText.slice(0, 800)}` : "";
  const text = `🔐 برای ادامه تأیید تو لازم است\nسرویس: ${tool.service}\n${prep.method} ${prep.url}${bodyPart}\n\nانجام بدهم؟`;
  await saveMessage(env, chatId, "assistant", `(منتظر تأیید کاربر برای ${prep.method} روی ${tool.service})\n${LEARN_MARK} {}`);
  return { text, markup: buttons(id, "✅ تأیید و اجرا", "❌ رد") };
}

async function handleCallback(env, cq) {
  const chatId = String(cq.message.chat.id);
  const [act, id] = String(cq.data || "").split(":");
  await tg(env, "answerCallbackQuery", { callback_query_id: cq.id }).catch(() => {});
  if((act==="brainup"||act==="braindown")&&String(cq.from?.id)===chatId)return rateBrain(env,chatId,id,act==="brainup"?1:-1);
  if(["flowok","flowstop","flowpause","flowresume"].includes(act)){
    if(String(cq.from?.id)!==chatId||!ownsJob(env,chatId))return;
    return flowCommand(env,chatId,({flowok:"approve ",flowstop:"cancel ",flowpause:"pause ",flowresume:"resume "}[act])+id+" "+String(cq.data).split(":")[2]);
  }
  if(act==="ui"){
    const ref=String(cq.data).split(":")[2]||"";
    if(id==="sources")return sourceDocument(env,chatId,ref);
    if(["up","down"].includes(id)){
      await manageDurableJob(env,chatId,ref,"rate",id==="up"?1:-1);
      return tg(env,"editMessageReplyMarkup",{chat_id:chatId,message_id:cq.message.message_id,reply_markup:{inline_keyboard:[[nav("✓ بازخورد ثبت شد","jobs"),nav("خانه","home")]]}});
    }
    return panel(env,chatId,id,ref,cq.message.message_id);
  }
  await tg(env, "editMessageReplyMarkup", {
    chat_id: chatId, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [] }
  }).catch(() => {});

  if (!["ap","rj"].includes(act)||!id) return;
  const row = await env.DB.prepare("SELECT * FROM pending WHERE id = ? AND chat_id = ?").bind(id,chatId).first();
  if (!row || Date.now() - row.created_at > PENDING_TTL) {
    if (row) await env.DB.prepare("DELETE FROM pending WHERE id = ? AND chat_id = ?").bind(id,chatId).run();
    return send(env, chatId, "این درخواست منقضی شده یا قبلاً پردازش شده است.");
  }
  const claim=await env.DB.prepare("DELETE FROM pending WHERE id = ? AND chat_id = ? AND created_at = ?").bind(id,chatId,row.created_at).run();
  if(!(claim.meta?.changes>0))return send(env,chatId,"این درخواست قبلاً پردازش شده است.");

  const payload = JSON.parse(row.payload);
  if (act !== "ap" && row.kind !== "improvement" && row.kind !== "rollback" && row.kind !== "restore") return send(env, chatId, "لغو شد ❌");

  if(row.kind==="forgetflow"){
    await env.DB.prepare("DELETE FROM repair_recipes WHERE id=?").bind(payload.id).run();
    return send(env,chatId,"فرایند حذف شد.");
  }
  if(row.kind==="recipe"){
    if(!validRecipe(payload))return send(env,chatId,"تعریف نامعتبر است.");
    const rid=crypto.randomUUID().slice(0,8);
    const installed=await env.DB.prepare("INSERT INTO repair_recipes(id,title,data,enabled,created) SELECT ?,?,?,1,? WHERE (SELECT count(*) FROM repair_recipes)<100").bind(rid,payload.title,JSON.stringify(payload),Date.now()).run();
    if(!installed.meta.changes)return send(env,chatId,"ظرفیت ۱۰۰ فرایند تکمیل شده است. یکی را با /forgetflow شناسه حذف کن.");
    await repairCount(env,"recipe","installed");
    return send(env,chatId,"فرایند فعال شد.\n/use "+rid+" متن ورودی\n/disable "+rid);
  }
  if (row.kind === "restore") {
    if (act !== "ap") return send(env, chatId, "بازگردانی لغو شد؛ هیچ داده‌ای تغییر نکرد.");
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const safetyPath = `restore-safety/${stamp}/`;
      const saved = await backupToGitHub(env, safetyPath);
      if (!saved) throw new Error("ساخت نسخه پشتیبان ایمنی ممکن نشد؛ هیچ داده‌ای بازیابی نشد.");
      const restored = await restoreFromGitHub(env);
      return send(env, chatId, `بازیابی تأییدشده انجام شد ✅\n${restored.skills} اسکیل · ${restored.memories} حافظه · ${restored.agentMemories} حافظه تیم · ${restored.automations} اتوماسیون · ${restored.models} تنظیم مدل\nنسخه قبل از بازیابی در GitHub ذخیره شد: ${safetyPath}`);
    } catch (e) {
      return send(env, chatId, "بازیابی ناموفق بود: " + String(e?.message || e).slice(0, 450));
    }
  }

  if (row.kind === "rollback") {
    if(act!=="ap")return send(env,chatId,"بازگردانی لغو شد.");
    try{
      const ctx=await getCloudflareContext(env);
      if(ctx.account!==payload.account||payload.script!=="ai-agent"||!/^[a-f0-9-]{36}$/i.test(payload.versionId))throw new Error("درخواست بازگردانی معتبر نیست.");
      const path="/accounts/"+ctx.account+"/workers/scripts/ai-agent/deployments";
      const response=await cfFetch(env,ctx.d,path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({strategy:"percentage",versions:[{version_id:payload.versionId,percentage:100}],annotations:{"workers/message":"Owner-approved rollback to previous version"}})});
      let data={};try{data=JSON.parse(response.text)}catch{}
      await audit(env,"cloudflare","POST","cloudflare:worker/ai-agent/rollback",response.status,true).catch(()=>{});
      if(response.status===403)throw new Error("توکن Cloudflare مجوز Workers Scripts: Edit ندارد؛ مجوز را اضافه و اتصال Cloudflare را به‌روزرسانی کن.");if(response.status<200||response.status>=300||data.success===false)throw new Error(String(data.errors?.[0]?.message||response.text||("HTTP "+response.status)).slice(0,350));
      return send(env,chatId,"بازگردانی با موفقیت ثبت شد ✅\nWorker ai-agent اکنون به نسخه قبلی هدایت می‌شود.");
    }catch(e){return send(env,chatId,"بازگردانی ناموفق بود: "+String(e?.message||e).slice(0,450));}
  }

  if (row.kind === "improvement") {
    const proposal=await env.DB.prepare("SELECT * FROM improvement_proposals WHERE id=?").bind(payload.proposalId).first();
    if(!proposal)return send(env,chatId,"پیشنهاد بهبود پیدا نشد.");
    if(act!=="ap"){
      await env.DB.prepare("UPDATE improvement_proposals SET status='rejected',updated_at=? WHERE id=?").bind(Date.now(),proposal.id).run();
      return send(env,chatId,"پیشنهاد بهبود رد شد.");
    }
    const claimPR=await env.DB.prepare("UPDATE improvement_proposals SET status='creating',updated_at=? WHERE id=? AND status='awaiting_approval'").bind(Date.now(),proposal.id).run();
    if(!claimPR.meta.changes)return send(env,chatId,"پیشنهاد قبلاً پردازش شده است.");
    try{
      const pr=await publishRepair(env,proposal,payload.expected);
      await env.DB.prepare("UPDATE improvement_proposals SET status='pr_open',pr_url=?,pr_number=?,updated_at=? WHERE id=?").bind(pr.url,pr.number,Date.now(),proposal.id).run();
      return send(env,chatId,"پیش‌نویس Pull Request ساخته شد ✅\n"+pr.url+"\n/checkpr "+pr.number+"\n\nپس از بررسی تغییرات و موفقیت آزمون‌های CI، ادغام را خودت انجام بده. انتشار خودکار انجام نشده است.");
    }catch(e){
      await env.DB.prepare("UPDATE improvement_proposals SET status='failed',risk=?,updated_at=? WHERE id=?").bind((proposal.risk+"\nخطا: "+String(e?.message||e)).slice(0,1400),Date.now(),proposal.id).run();
      return send(env,chatId,"ساخت Pull Request ناموفق بود: "+String(e?.message||e).slice(0,500));
    }
  }

  if (row.kind === "planner") {
    if(!isPlannerMutation(payload.action))return send(env,chatId,"درخواست برنامه‌ریز نامعتبر است.");
    return send(env,chatId,await toolPersonalPlanner(env,payload,chatId));
  }
  if (row.kind === "browser") {
    const result=await toolBrowse(env,chatId,payload,payload.sessionId);
    return send(env,chatId,result);
  }

  if (row.kind === "learn") {
    const r = await applyLearning(env, payload,{approved:true});
    return send(env, chatId, r.changes ? `ذخیره شد ✅\n🧠 ${r.summary.join(" · ")}` : "چیز جدیدی برای ذخیره نبود.");
  }

  if (row.kind === "deploy") {
    const d = await buildDeploy(env, payload);
    if (d.error) return send(env, chatId, "خطا: " + d.error);
    const result = await execDeploy(env, d);
    const follow = `[سیستم] کاربر دیپلوی را تأیید کرد و اجرا شد (Worker «${d.name}»).\nنتیجه:\n${result}\n\n` +
      "نتیجه را کوتاه برای کاربر بگو: اگر موفق بود آدرس سایت را بده؛ اگر نه علت و راه‌حل را بگو.";
    const out = await agentTurn(env, chatId, follow);
    return send(env, chatId, out.text, out.markup);
  }

  if (row.kind === "code") {
    const result = await runOnExecutor(env, chatId, payload, true);
    const follow = `[سیستم] کاربر اجرای کد را پس از مشاهده کد تأیید کرد. نتیجه اجرا:\n${result}\n\nخروجی را خلاصه کن، خطاها را توضیح بده و اگر فایل خروجی ارسال شده نامش را بگو.`;
    const out = await agentTurn(env, chatId, follow);
    return send(env, chatId, out.text, out.markup);
  }

  if (row.kind === "http") {
    const prep = await buildRequest(env, payload);
    if (prep.error) return send(env, chatId, "خطا: " + prep.error);
    const result = await execHttp(env, payload.service, prep, true);
    const follow = `[سیستم] کاربر این درخواست را تأیید کرد و اجرا شد:\n${prep.method} ${prep.url}\nنتیجه:\n${result}\n\n` +
      "نتیجه را برای کاربر خلاصه کن و اگر کار چندمرحله‌ای بود ادامه بده.";
    const out = await agentTurn(env, chatId, follow);
    return send(env, chatId, out.text, out.markup);
  }
}

