// ==================== کامندها ====================

async function getCloudflareContext(env) {
  const service=String(env.BROWSER_SERVICE||"cloudflare").toLowerCase();
  const cred=await getCredential(env,service);
  if(!cred)throw new Error("سرویس Cloudflare متصل نیست.");
  const base=new URL(cred.base_url);
  if(base.hostname!=="api.cloudflare.com"||base.protocol!=="https:")throw new Error("سرویس Cloudflare معتبر نیست.");
  const basePath=base.pathname.endsWith("/")?base.pathname.slice(0,-1):base.pathname;
  const d={cred,base:base.origin+basePath};
  let account=String(env.CF_ACCOUNT_ID||(await getSetting(env,"cf_account_id"))||"");
  if(!account){
    const response=await cfFetch(env,d,"/accounts");
    try{account=JSON.parse(response.text)?.result?.[0]?.id||"";}catch{}
    if(account)await setSetting(env,"cf_account_id",account);
  }
  if(!/^[a-f0-9]{32}$/i.test(account))throw new Error("شناسه حساب Cloudflare پیدا نشد.");
  return {service,cred,d,account};
}

async function requestRollbackApproval(env,chatId) {
  try{
    const ctx=await getCloudflareContext(env);
    const path="/accounts/"+ctx.account+"/workers/scripts/ai-agent/deployments";
    const response=await cfFetch(env,ctx.d,path);
    if(response.status===403)throw new Error("توکن Cloudflare ذخیره‌شده برای این عملیات به مجوزهای Workers Scripts: Read و Workers Scripts: Edit نیاز دارد.");if(response.status<200||response.status>=300)throw new Error("خواندن تاریخچه انتشار ناموفق بود (HTTP "+response.status+").");
    const data=JSON.parse(response.text),deployments=Array.isArray(data.result?.deployments)?data.result.deployments:[];
    deployments.sort((a,b)=>Date.parse(b.created_on)-Date.parse(a.created_on));
    if(deployments.length<2)return send(env,chatId,"نسخه قبلی برای بازگردانی پیدا نشد.");
    const current=deployments[0],previous=deployments[1],version=previous.versions?.[0]?.version_id;
    if(!version)return send(env,chatId,"نسخه قابل بازگردانی در انتشار قبلی پیدا نشد.");
    const id=await createPending(env,chatId,"rollback",{account:ctx.account,script:"ai-agent",versionId:version,previousDeployment:previous.id,currentDeployment:current.id});
    const text="⚠️ تأیید بازگردانی نسخه\nWorker: ai-agent\nنسخه فعلی: "+new Date(current.created_on).toLocaleString("fa-IR")+"\nنسخه قبلی: "+new Date(previous.created_on).toLocaleString("fa-IR")+"\n\nترافیک Worker به نسخه قبلی منتقل شود؟";
    await saveMessage(env,chatId,"assistant","(منتظر تأیید مالک برای بازگردانی Worker)\n"+LEARN_MARK+" {}");
    return send(env,chatId,text,buttons(id,"⏪ بازگردانی","❌ لغو"));
  }catch(e){return send(env,chatId,"آماده‌سازی بازگردانی ناموفق بود: "+String(e?.message||e).slice(0,400));}
}

async function handleCommand(env, chatId, text, msgId) {
  const [cmd, ...rest] = text.split(/\s+/);
  const arg = rest.join(" ").trim();

  switch (cmd.split("@")[0]) {
    case "/versions":return factHistory(env,chatId,arg);
    case "/mcp":if(ownsJob(env,chatId))return send(env,chatId,await mcpRead(env,chatId,arg));return;
    case "/brain":if(arg==="tools")return send(env,chatId,capabilitySummary(env,await activeProject(env,chatId)));return arg==="stats"?brainStats(env,chatId):brainPanel(env,chatId);
    case "/flow":return flowCommand(env,chatId,arg);
    case "/free":{
      const tokens=normalizeReminderText(arg).split(/\s+/);
      const duration=/^\d+$/.test(tokens[0])?Number(tokens.shift()):60;
      return send(env,chatId,await agendaWindows(env,tokens.join(" "),duration));
    }
    case "/agenda":case "/missions":case "/fixed":case "/overdue":
      return send(env,chatId,await agendaReport(env,({"/agenda":"today","/missions":"tasks","/fixed":"fixed","/overdue":"late"})[cmd.split("@")[0]],arg));
    case "/calendar": return send(env,chatId,await handlePlannerRequest(env,chatId,"تقویم "+arg,{force:true})||PLANNER_HELP);
    case "/plan":
    case "/planner": {
      const request=text.replace(/^\S+\s*/,"");
      return send(env,chatId,await handlePlannerRequest(env,chatId,request,{force:true,requestKey:Number.isInteger(msgId)?"message:"+msgId:null})||PLANNER_HELP);
    }
    case "/remind": {
      const normalized=arg.replace(/[۰-۹]/g,c=>String("۰۱۲۳۴۵۶۷۸۹".indexOf(c))).replace(/[٠-٩]/g,c=>String("٠١٢٣٤٥٦٧٨٩".indexOf(c)));
      const m=normalized.match(/^(\d+(?:\.\d+)?)\s*(?:m|دقیقه)?\s+(.+)$/i);
      if(!m)return send(env,chatId,"نمونه: /remind 2 مطالعه کتاب (یادآوری پس از ۲ دقیقه)");
      return send(env,chatId,await createPlannerReminder(env,{title:m[2],in_minutes:Number(m[1])},chatId,Date.now(),undefined,Number.isInteger(msgId)?"message:"+msgId:null));
    }
    case "/reminders":
      return send(env,chatId,await plannerReminderStatus(env));
    case "/memoryreview": {
      const draft=await getSetting(env,"last_consolidation_proposal");
      return send(env,chatId,draft?"طرح پیشنهادی مرتب‌سازی (هیچ حافظه یا اسکیلی خودکار حذف نشده):\n"+draft.slice(0,12000):"هنوز طرح پیشنهادی ثبت نشده.");
    }
    case "/rollback":
      return requestRollbackApproval(env,chatId);

    case "/dashboard": {
      const url = "https://ai-agent.7apdry7og7gb5wbuwav3ts.workers.dev/app";
      await tg(env, "setChatMenuButton", { chat_id: chatId, menu_button: { type: "web_app", text: "داشبورد", web_app: { url } } }).catch(() => {});
      return send(env, chatId, "داشبورد مدیریت آماده است.", { inline_keyboard: [[{ text: "باز کردن داشبورد", web_app: { url } }]] });
    }

    case "/start": return startPanel(env,chatId);
    case "/menu": return panel(env,chatId);
    case "/project": case "/note": return projectCommand(env,chatId,cmd.split("@")[0],arg);
    case "/help":
      return send(env, chatId,
        "سلام! من یک ایجنت همه‌کاره‌ام: یاد می‌گیرم، در وب جستجو می‌کنم و خودم را آپدیت می‌کنم.\n\n" +
        "/skills لیست اسکیل‌ها\n/memories لیست حافظه\n/persona [متن | reset] شخصیت\n" +
        "/learn متن ← یک دستور/اسکیل مستقیم یاد بده\n/delskill نام ← حذف اسکیل\n/forget شماره ← حذف یک حافظه\n" +
        "/recall عبارت — جست‌وجوی هوشمند حافظه\n/reset پاک کردن تاریخچه گفتگو\n/report گزارش یادگیری هفته\n/quiet و /verbose نمایش یا پنهان کردن پیام «🧠 یاد گرفتم»\n" +
        "/connect نام آدرس توکن ← اتصال یک سرویس\n/services سرویس‌های متصل\n/disconnect نام ← قطع و حذف توکن\n/audit تاریخچه کارهایی که روی سرویس‌ها کردم\n/dashboard داشبورد مدیریتی امن\n/remind 2 متن ← ثبت مستقیم یادآوری (دقیقه)\n/reminders وضعیت ارسال یادآوری‌ها\n/plan راهنمای برنامه‌ریز هوشمند\n/calendar تقویم شمسی\n" +
        "/voice وضعیت و تست صدای فارسی\n/task new متن — وظیفه پایدار؛ /tasks وضعیت\n/proactive اعلان‌ها؛ /experience تجربه عملکرد\n/model وضعیت و انتخاب مدل (/model auto یا /model test)\n/debug آخرین خروجی یادگیری\n/improve تحلیل خطاها و پیشنهاد بهبود با سه نقش موازی\n/rollback بازگردانی Worker به نسخه قبلی با تأیید\n/backup بکاپ فوری گیت‌هاب\n/restore بازگردانی از گیت‌هاب");

    case "/skills": {
      const r = await env.DB.prepare("SELECT name, instructions, enabled FROM skills ORDER BY name").all();
      return send(env, chatId, r.results.length
        ? r.results.map((s) => `• ${s.name} ${s.enabled ? "[فعال]" : "[غیرفعال]"}\n${s.instructions}`).join("\n\n")
        : "هنوز اسکیلی ندارم.");
    }

    case "/memories": {
      const r = await env.DB.prepare("SELECT id, content FROM memories ORDER BY id").all();
      return send(env, chatId, r.results.length
        ? r.results.map((m) => `[${m.id}] ${m.content}`).join("\n")
        : "حافظه خالی است.");
    }

    case "/persona": {
      if (arg === "reset") {
        await env.DB.prepare("DELETE FROM settings WHERE key = 'persona'").run();
        return send(env, chatId, "شخصیت به حالت پیش‌فرض برگشت.");
      }
      if (arg) {
        await setSetting(env, "persona", arg.slice(0, 2000));
        return send(env, chatId, "شخصیت جدید ذخیره شد ✅");
      }
      return send(env, chatId, ((await getSetting(env, "persona")) || BASE_PERSONA) +
        "\n\n(برای تغییر: /persona متن جدید — برای بازگشت: /persona reset)");
    }

    case "/learn": {
      if (!arg) return send(env, chatId, "مثال: /learn همیشه جواب‌ها را کوتاه و با بولت بنویس");
      const r = await reflect(env, arg).catch((e) => ({ ok: false, raw: "خطا: " + e.message, changes: 0, summary: [] }));
      if (!r.ok) return send(env, chatId, "یادگیری ناموفق بود ❌\nخروجی مدل:\n" + String(r.raw).slice(0, 800));
      if(r.review){
        const id=await createPending(env,chatId,"learn",r.review);
        return send(env,chatId,"🧠 پیشنهاد تغییر حافظه یا مهارت:\n"+r.summary.join("\n"),buttons(id,"✅ ذخیره","❌ لغو"));
      }
      return send(env, chatId, r.changes
        ? `یاد گرفتم ✅\n🧠 ${r.summary.join(" · ")}`
        : "مدل تصمیم گرفت چیزی ذخیره نکند. خروجی:\n" + String(r.raw).slice(0, 800));
    }

    case "/delskill":
      await env.DB.prepare("DELETE FROM skills WHERE name = ?").bind(arg).run();
      return send(env, chatId, "انجام شد.");

    case "/forget":
      await env.DB.prepare("DELETE FROM memories WHERE id = ?").bind(parseInt(arg, 10) || -1).run();
      return send(env, chatId, "انجام شد.");

    case "/reset":
      {const name=await activeProject(env,chatId);
      if(name){
        const scope=chatId+"/p/"+name;
        await env.DB.batch([env.DB.prepare("DELETE FROM messages WHERE chat_id=?").bind(scope),env.DB.prepare("DELETE FROM memory_archive WHERE chat_id=?").bind(scope),...["last_file","file_ref","current_task"].map(key=>env.DB.prepare("DELETE FROM settings WHERE key=?").bind(key+":"+scope))]);
        return send(env,chatId,"تاریخچه این پروژه پاک شد. یادداشت‌ها باقی موند.");
      }}
      await env.DB.prepare("DELETE FROM settings WHERE key IN (?,?,?,?)").bind("planner_last_turn:"+String(chatId),"last_file","file_ref","current_task").run();
      await env.DB.prepare("DELETE FROM pending WHERE chat_id=? AND kind='planner_ai'").bind(String(chatId)).run().catch(()=>{});
      await env.DB.batch([env.DB.prepare("DELETE FROM messages WHERE chat_id = ?").bind(chatId),env.DB.prepare("DELETE FROM memory_archive WHERE chat_id=?").bind(chatId),env.DB.prepare("DELETE FROM durable_jobs WHERE chat_id=? AND kind='chat'").bind(chatId)]);
      return send(env, chatId, "تاریخچه گفتگو، فایل اخیر و گزیده‌های آرشیوی پاک شدند (حافظه، اسکیل‌ها و وظایف بلندمدت حفظ شدند).");

    case "/recall": {
      if(!arg)return send(env,chatId,"برای جست‌وجوی حافظه و گفتگوهای قدیمی: /recall عبارت\nحالت معنایی از بخش حافظه مینی‌اپ قابل مدیریت است.");
      const project=await activeProject(env,chatId);
      const found=await retrieveRecall(env,project?chatId+"/p/"+project:chatId,arg,{saved:!project,includeRecent:true,timeout_ms:4500});
      const hits=found.ranked.slice(0,8);
      return send(env,chatId,hits.length?"🧠 "+(found.semantic?"جست‌وجوی معنایی و متنی":"جست‌وجوی متنی")+"\n"+hits.map(x=>"• "+(x.kind==="memory"?"حافظه #"+x.id:"گفتگو · "+new Date(x.created_at).toISOString().slice(0,10))+"\n"+x.content.slice(0,500)).join("\n\n"):"مورد مرتبطی پیدا نشد.");
    }
    case "/report":
      return send(env, chatId, await weeklyReport(env));

    case "/quiet":
      await setSetting(env, "show_learning", "0");
      return send(env, chatId, "دیگر زیر پاسخ‌ها «🧠 یاد گرفتم» را نشان نمی‌دهم.");

    case "/verbose":
      await setSetting(env, "show_learning", "1");
      return send(env, chatId, "از این به بعد هر وقت چیزی یاد بگیرم زیر پاسخ می‌نویسم.");

    case "/debug":
      return send(env, chatId, "آخرین خروجی خام یادگیری:\n\n" + ((await getSetting(env, "last_reflection")) || "(هنوز چیزی اجرا نشده)"));

    case "/improve": {
      const since = new Date(Date.now() - 14 * 86400000).toISOString().slice(0, 10);
      const [usage, errors, providerEvents] = await Promise.all([
        env.DB.prepare("SELECT model,SUM(requests) requests,SUM(ok) ok,SUM(fail) fail,SUM(ms_total) ms_total,MAX(ms_max) ms_max FROM usage_daily WHERE day>=? GROUP BY model ORDER BY requests DESC").bind(since).all(),
        env.DB.prepare("SELECT content,created_at FROM messages WHERE role='assistant' AND (content LIKE '%AI_ERROR%' OR content LIKE '%خطای داخلی%' OR content LIKE '%ناموفق%') ORDER BY id DESC LIMIT 20").all(),
        env.DB.prepare("SELECT provider,model,COUNT(*) attempts,SUM(ok) ok,SUM(CASE WHEN ok=0 THEN 1 ELSE 0 END) fail,AVG(latency_ms) avg_ms,MAX(latency_ms) max_ms FROM provider_events WHERE ts>=? GROUP BY provider,model ORDER BY fail DESC,attempts DESC").bind(Date.now()-14*86400000).all()
      ]);
      const context = JSON.stringify({
        period_days:14,
        provider_usage:usage.results,
        provider_attempts:providerEvents.results,
        recent_errors:(errors.results||[]).map(x=>({at:new Date(x.created_at).toISOString(),text:String(x.content).slice(0,500)}))
      });
      const independent = await toolDelegate(env,{role:"team",task:"گزارش سلامت و بهبود ایجنت را فقط بر اساس داده‌های زیر تهیه کن. سه نقش پژوهشگر، توسعه‌دهنده و بازبین را جداگانه اجرا کن. موارد پرتکرار، ریشه احتمالی، اولویت، آزمون پیشنهادی و ریسک را مشخص کن. هیچ تغییری را خودکار اعمال نکن. داده‌ها:\\n"+context});
      const report = await callAI(env,[
        {role:"system",content:"تو مسئول جمع‌بندی گزارش بهبود یک AI Agent هستی. فقط بر اساس شواهد گزارش بده؛ موارد حدسی را صریحاً حدس بنام. اولویت‌ها و آزمون‌های قابل اجرا را کوتاه بنویس. هیچ ادعای اصلاح انجام‌شده نکن."},
        {role:"user",content:independent}
      ],{max_tokens:1200,temperature:0.2});
      const finalText=isAIError(report)?independent:report;
      await setSetting(env,"last_improvement_review",String(finalText).slice(0,12000));
      return send(env,chatId,"🧰 گزارش خودارزیابی و پیشنهاد بهبود\\n\\n"+String(finalText).slice(0,3500));
    }

    case "/backup": {
      const ok = await backupToGitHub(env).catch((e) => e.message);
      return send(env, chatId, ok === true ? "بکاپ در گیت‌هاب ذخیره شد ✅"
        : ok === false ? "GITHUB_TOKEN یا GITHUB_REPO تنظیم نشده."
        : "خطا در بکاپ: " + ok);
    }

    case "/restore":
      return requestRestoreApproval(env, chatId);

    case "/connect": {
      const p = arg.split(/\s+/).filter(Boolean);
      if (p.length < 3) {
        return send(env, chatId,
          "فرمت: /connect نام آدرس_پایه توکن [نام_هدر] [پیشوند]\n\n" +
          "مثال گیت‌هاب:\n/connect github https://api.github.com ghp_xxxx\n\n" +
          "پیش‌فرض: هدر Authorization با پیشوند Bearer. برای APIهایی که X-Api-Key می‌خواهند:\n/connect نام https://api.site.com کلید X-Api-Key\n\n" +
          "⚠️ توکن را با کمترین دسترسی لازم بساز. بعد از ذخیره، پیام حاوی توکن را از چت پاک می‌کنم.");
      }
      if (!env.VAULT_KEY) {
        return send(env, chatId, "اول باید یک Secret به نام VAULT_KEY (یک رشته‌ی تصادفی بلند) در کلودفلر بسازی تا توکن‌ها رمزنگاری شوند.");
      }
      const [rawName, url, token, header = "Authorization", prefixArg] = p;
      const name = rawName.toLowerCase();
      if (!/^[a-z0-9_-]{2,30}$/.test(name)) return send(env, chatId, "نام باید ۲ تا ۳۰ حرف انگلیسی/عدد/خط‌تیره باشد.");
      let base;
      try { base = new URL(url); } catch { return send(env, chatId, "آدرس نامعتبر است."); }
      if (base.protocol !== "https:") return send(env, chatId, "فقط آدرس https پذیرفته می‌شود.");
      if (!/^[A-Za-z0-9-]{1,40}$/.test(header)) return send(env, chatId, "نام هدر نامعتبر است.");
      const prefix = prefixArg === undefined
        ? (header.toLowerCase() === "authorization" ? "Bearer " : "")
        : (prefixArg === "-" ? "" : prefixArg + " ");

      const enc = await encryptSecret(env, token);
      await env.DB.prepare(
        "INSERT INTO credentials (name, base_url, header, prefix, secret_enc, created_at) VALUES (?, ?, ?, ?, ?, ?) " +
        "ON CONFLICT(name) DO UPDATE SET base_url = excluded.base_url, header = excluded.header, prefix = excluded.prefix, secret_enc = excluded.secret_enc"
      ).bind(name, (base.origin + base.pathname).replace(/\/$/, ""), header, prefix, enc, Date.now()).run();

      if (msgId) await tg(env, "deleteMessage", { chat_id: chatId, message_id: msgId }).catch(() => {});
      return send(env, chatId, `✅ سرویس «${name}» متصل شد و توکن رمزنگاری و ذخیره شد. پیام حاوی توکن را پاک کردم.\nمی‌توانی بگویی مثلاً «ریپوهای من را در ${name} نشان بده».`);
    }

    case "/voice": return handleVoiceCommand(env,chatId,arg);

    case "/model": {
      const routes=await loadModelRoutes(env);
      if(arg&&arg!=="test"){
        const chosen=String(arg).trim().toLowerCase();
        if(!validModelPreference(chosen))return send(env,chatId,"انتخاب نامعتبر. /model auto | deepseek | qwen | groq | bynara | xkiro");
        if(chosen!=="auto"&&!routes.find(r=>r.id===chosen)?.ready)return send(env,chatId,"❌ مدل انتخابی هنوز فعال یا تنظیم نشده است.");
        await setSetting(env,MODEL_PREF_KEY,chosen);
      }
      const preferred=await modelPreference(env),order=orderedModels(preferred);
      let t="🧠 مسیریابی مدل‌ها\nحالت: "+(preferred==="auto"?"خودکار":routes.find(r=>r.id===preferred)?.name||preferred)+"\n";
      t+=order.map((id,i)=>{const r=routes.find(r=>r.id===id);return (i+1)+") "+r.name+": "+r.model+" — "+(r.ready?"فعال":"غیرفعال/تنظیم‌نشده")}).join("\n");
      t+="\n\nدر صورت خطا، مدل‌های فعال بعدی به‌ترتیب امتحان می‌شوند. تصاویر فقط به مدل‌های بینا ارسال می‌شوند.";
      if(arg==="test"){
        const results=await Promise.all(routes.map(r=>probeModelRoute(env,r)));
        t+="\n\n🔬 تست مستقل هر مسیر:\n"+results.map((r,i)=>(routes[i].id==="deepseek"?"DeepSeek":routes[i].id==="bynara"?"Bynara":routes[i].id==="groq"?"Groq":r.provider)+": "+(r.ok?"✅ پاسخ داد ("+(r.ms/1000).toFixed(1)+" ثانیه)":"❌ "+r.text)).join("\n");
      }else t+="\n\n/model test — تست مستقل\n/model auto — حالت خودکار\n/model deepseek | qwen | groq | bynara | xkiro — انتخاب دستی";
      return send(env,chatId,t);
    }

    case "/task":
    case "/tasks":
      if(!arg)return panel(env,chatId,"jobs");
      return handleDurableCommand(env,chatId,arg,msgId);
    case "/proactive":
      return handleProactiveCommand(env,chatId,arg);
    case "/experience":
      return send(env,chatId,await experienceText(env));

    case "/forgetfile":
      {const name=await activeProject(env,chatId),s=name?":"+chatId+"/p/"+name:"";
      await env.DB.prepare("DELETE FROM settings WHERE key IN (?,?)").bind("last_file"+s,"file_ref"+s).run();}
      return send(env, chatId, "فایل اخیر را فراموش کردم.");

    case "/cancel":
      {const name=await activeProject(env,chatId);
      await env.DB.prepare("DELETE FROM settings WHERE key=?").bind("current_task"+(name?":"+chatId+"/p/"+name:"")).run();
      await env.DB.prepare("DELETE FROM turn_inbox WHERE owner=? AND lease IS NULL").bind(chatId).run();}
      await env.DB.prepare("DELETE FROM pending").run();
      return send(env, chatId, "کار جاری و درخواست‌های منتظر تأیید لغو شد. برای لغو وظیفه بلندمدت: /task cancel شناسه");

    case "/services": {
      const l = await listServices(env);
      return send(env, chatId, l.length ? l.map((x) => `• ${x.name} → ${x.base_url}`).join("\n") : "هیچ سرویسی متصل نیست. با /connect اضافه کن.");
    }

    case "/disconnect":
      await env.DB.prepare("DELETE FROM credentials WHERE name = ?").bind(arg.toLowerCase()).run();
      return send(env, chatId, "اگر وجود داشت، حذف شد. (برای امنیت کامل، توکن را در خود سرویس هم revoke کن.)");

    case "/audit": {
      const r = await env.DB.prepare("SELECT ts, service, method, url, status, approved FROM audit ORDER BY id DESC LIMIT 10").all();
      return send(env, chatId, r.results.length
        ? r.results.map((a) => `${new Date(a.ts).toISOString().slice(5, 16).replace("T", " ")} ${a.approved ? "✅" : "•"} ${a.service} ${a.method} ${a.url.replace(/^https?:\/\//, "").slice(0, 70)} → ${a.status}`).join("\n")
        : "هنوز کاری روی سرویس‌ها انجام نشده.");
    }

    default:
      return send(env, chatId, "کامند ناشناخته. /start را بزن.");
  }
}
