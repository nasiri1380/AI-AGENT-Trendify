export default {
  async fetch(request, env, ctx) {
    env=usageScope(env);
    const u = new URL(request.url);
    if (u.pathname === "/app" || u.pathname === "/app/") return dashboardPage();
    if (u.pathname.startsWith("/api/dashboard/")) return dashboardApi(request, env, u, ctx);
    if (request.method !== "POST") {
      return new Response("Agent is running.", { status: 200 });
    }
    // Fail closed: a missing webhook secret must never expose an unauthenticated bot endpoint.
    if (!env.WEBHOOK_SECRET) {
      return new Response("Webhook secret is not configured", { status: 503 });
    }
    if (!constantTimeEqual(
      request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "",
      env.WEBHOOK_SECRET
    )) {
      return new Response("Forbidden", { status: 403 });
    }
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("Content-Type") || "")) {
      return new Response("Expected application/json", { status: 415 });
    }

    let notifyChat = null;
    let claimedUpdateId = null;
    let handlerFailed = false;
    try {
      let payload;
      try {
        payload = JSON.parse(await readLimitedBody(request, MAX_WEBHOOK_BYTES));
      } catch (err) {
        const tooLarge = err && err.code === "BODY_TOO_LARGE";
        return new Response(tooLarge ? "Payload too large" : "Invalid JSON", { status: tooLarge ? 413 : 400 });
      }
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        return new Response("Invalid update", { status: 400 });
      }
      const cq = payload.callback_query && typeof payload.callback_query === "object" ? payload.callback_query : null;
      const msg = payload.message && typeof payload.message === "object" ? payload.message : null;
      if (cq && (!cq.message?.chat?.id || !cq.from?.id || typeof cq.data !== "string" || cq.data.length > 256)) {
        return new Response("OK");
      }
      if (msg && !msg.chat?.id) return new Response("OK");
      const isImageMsg = !!(msg && (msg.photo || (msg.document && /^image\//.test(msg.document.mime_type || ""))));
      const isVoiceMsg=!!(msg&&(msg.voice||msg.audio));
      const isFileMsg = !!(msg && msg.document && !isImageMsg && !isVoiceMsg);
      if (!cq && !(msg && (msg.text || isImageMsg || isFileMsg || isVoiceMsg))) return new Response("OK");
      await ensureSchema(env);

      const chatId = String(cq ? cq.message?.chat?.id : msg.chat.id);

      if (!env.OWNER_ID) {
        if (msg) await send(env, chatId, `OWNER_ID تنظیم نشده. آیدی چت شما: ${chatId}\nاین را در متغیرها بگذارید و دوباره دیپلوی کنید.`);
        return new Response("OK");
      }
      if (msg?.from?.id!=null&&String(msg.from.id)!==String(env.OWNER_ID))return new Response("OK");
      if (chatId !== String(env.OWNER_ID)) return new Response("OK");
      if (cq && String(cq.from?.id) !== String(env.OWNER_ID)) return new Response("OK");
      notifyChat = chatId;

      // Deduplicate each Telegram update atomically; a global high-water mark can drop
      // concurrent/out-of-order updates, and must not advance before processing succeeds.
      if (typeof payload.update_id === "number") {
        const claim = await env.DB.prepare(
          "INSERT OR IGNORE INTO processed_updates (update_id, created_at) VALUES (?, ?)"
        ).bind(payload.update_id, Date.now()).run();
        if ((claim.meta?.changes || 0) === 0) return new Response("OK");
        claimedUpdateId = payload.update_id;
      }

      if (cq) {
        await handleCallback(env, cq);
        return new Response("OK");
      }

      if(msg.reply_to_message?.chat?.id!=null&&String(msg.reply_to_message.chat.id)!==chatId)delete msg.reply_to_message;
      if(msg.text&&await answerByReply(env,chatId,msg,msg.text.trim()))return new Response("OK");
      const reference=telegramReference(msg,env);
      let text = String(msg.text || msg.caption || "").trim();
      if(reference&&/^\/read(?:@\w+)?(?:\s|$)/i.test(text)&&!text.includes("://")){
        const url=(reference.selected||reference.original||"").match(/https?:\/\/[^\s<>"«»]+/i)?.[0];
        if(url&&!url.includes("[")&&webSafeURL(url))text+=" "+url;
      }
      ctx.waitUntil(typing(env, chatId));
      if(!isVoiceMsg&&!isFileMsg&&!isImageMsg&&await budgetCommand(env,chatId,text))return new Response('OK');
      if(!isVoiceMsg&&!isFileMsg&&!isImageMsg&&await repairCommand(env,chatId,text))return new Response("OK");
      if((text.startsWith("/")||!goalContract(text).noWeb&&!goalContract(text).noWrite)&&coreRoute(text)!=="plan"&&(!isVoiceMsg||msg.audio&&/^\/saveaudio(?:\s|$)/i.test(text))&&await assistantRoute(env,chatId,msg,text,reference))return new Response("OK");
      let voiceCfg=null;
      if(isVoiceMsg){
        voiceCfg=await getVoiceConfig(env);
        const transcription=await transcribeTelegramVoice(env,msg,voiceCfg);
        if(transcription.error){await send(env,chatId,"🎙 "+transcription.error);return new Response("OK");}
        text=transcription.text+(text?"\n"+text:"");
        // Show exactly what was heard; do not interpret speech as a privileged slash command.
        await send(env,chatId,"🎙 متن تشخیص داده‌شده:\n"+text);
      }

      const route=coreRoute(text,{reference,media:isImageMsg||isFileMsg});
      const readOnly=!text.startsWith("/")&&goalContract(text).noWrite;
      if(!reference&&!isImageMsg&&!isFileMsg&&!isVoiceMsg&&exactClock(text,env)){
        await send(env,chatId,exactClock(text,env));return new Response("OK");
      }
      if(reference&&(isVoiceMsg||isImageMsg||isFileMsg||!text.startsWith("/")||/^\/(?:plan|planner)(?:@\w+)?\s+\S/i.test(text))){
        if(!isVoiceMsg&&!isImageMsg&&!isFileMsg)text=text.replace(/^\/(?:plan|planner)(?:@\w+)?\s+/i,"");
        const out=await replyTurn(env,msg,chatId,text,reference,claimedUpdateId,isVoiceMsg);
        if(out){
          await send(env,chatId,out.text,out.markup);
          if(voiceCfg&&out.voiceText)ctx.waitUntil(respondWithVoice(env,chatId,out.voiceText,voiceCfg));
        }
        return new Response("OK");
      }
      if(!isImageMsg&&!isFileMsg&&!isVoiceMsg){
        const mode=replyMode(msg,env);
        if(["search","read"].includes(mode)&&!text.startsWith("/"))text="/"+mode+" "+text;
        if((!mode||mode==="search"||mode==="read")&&(route==="plan"||route==="research"||route==="explicit"&&webRequest(text))){
          if(claimedUpdateId!==null&&env.VAULT_KEY){
            await enqueueTurn(env,chatId,claimedUpdateId,text);
            await drainInbox(env,chatId).catch(()=>console.error("web deferred"));
          }else{
            const out=await agentTurn(env,chatId,text);await send(env,chatId,out.text,out.markup);
          }
          return new Response("OK");
        }
      }
      if (!isImageMsg && !isFileMsg && !isVoiceMsg && text.startsWith("/")) {
        await handleCommand(env, chatId, text, msg.message_id);
        return new Response("OK");
      }

      if(!isVoiceMsg&&!isFileMsg&&!isImageMsg&&replyMode(msg,env)){
        await handleDurableCommand(env,chatId,replyMode(msg,env)+" "+text,msg.message_id);
        return new Response("OK");
      }
      if(!isImageMsg&&!isFileMsg&&!isVoiceMsg){
        const bg=text.match(/^(?:وظیفه بلندمدت|وظیفه طولانی|کار پس‌زمینه|کار پس زمینه|long task)\s*[:：]\s*([\s\S]+)$/iu);
        if(bg){await handleDurableCommand(env,chatId,"new "+bg[1],msg.message_id);return new Response("OK");}
      }

      // Explicit relative reminder requests have a deterministic path; an LLM must
      // not be able to silently skip registration or hallucinate a tool outage.
      if (!isImageMsg && !isFileMsg && route!=="plan"&&!readOnly) {
        const reminder = parseRelativeReminderRequest(text);
        if (reminder) {
          const key = Number.isInteger(msg.message_id) ? "message:"+msg.message_id :
            claimedUpdateId !== null ? "update:"+claimedUpdateId : null;
          let reply = await createPlannerReminder(env,reminder,chatId,Date.now(),undefined,key);
          if(/(?:گاز|اجاق|شعله|فر|اتو)\s*(?:را|رو|و)?\s*(?:خاموش|ببند)/u.test(reminder.title)){
            reply += "\nاگر وسیله روشن و بدون مراقبت است، همین حالا خاموشش کن و به اعلان متکی نباش.";
          }
          await send(env,chatId,reply);
          await saveMessage(env,chatId,"user",text).catch(()=>{});
          await saveMessage(env,chatId,"assistant",reply).catch(()=>{});
          if(voiceCfg)ctx.waitUntil(respondWithVoice(env,chatId,reply,voiceCfg));
          return new Response("OK");
        }
      }

      if(!isImageMsg&&!isFileMsg&&route!=="plan"&&!readOnly){
        const report=agendaIntent(text);
        if(report){await send(env,chatId,await agendaReport(env,report,text));return new Response("OK");}
        if(examScheduleIntent(text)||examQuestion(text)){const reply=await handlePlannerRequest(env,chatId,text);if(reply){await send(env,chatId,reply);return new Response("OK")}}
        const plannerKind=plannerRequestType(text);
        if(plannerKind&&plannerAnalysisNeeded(text,plannerKind)&&text.length<=6000){
          const jobId="planner-tg-"+(Number.isInteger(msg.message_id)?String(msg.message_id):crypto.randomUUID());
          try{
            const job=await createDurableJob(env,chatId,text,{id:jobId,kind:"chat",notify:true});
            await send(env,chatId,job.status==="done"?"این درخواست قبلاً پردازش شده است.":"🧠 درخواست تحلیلی را دریافت کردم؛ پس از بررسی تقویم نتیجه را می‌فرستم. شناسه: "+jobId);
            ctx.waitUntil((async()=>{await runDurableJob(env,chatId,jobId);await deliverJobResult(env,chatId)})().catch(()=>{}));
            return new Response("OK");
          }catch{ /* If the durable queue is unavailable, the bounded inline planner still works. */ }
        }
        const plannerReply=await handlePlannerRequest(env,chatId,text,{requestKey:Number.isInteger(msg.message_id)?"message:"+msg.message_id:null});
        if(plannerReply!==null){
          await send(env,chatId,plannerReply);await saveMessage(env,chatId,"user",text).catch(()=>{});await saveMessage(env,chatId,"assistant",plannerReply).catch(()=>{});
          if(voiceCfg)ctx.waitUntil(respondWithVoice(env,chatId,plannerReply,voiceCfg));return new Response("OK");
        }
      }

      if(!isImageMsg&&!isFileMsg&&!isVoiceMsg&&claimedUpdateId!==null&&env.VAULT_KEY){
        await enqueueTurn(env,chatId,claimedUpdateId,text);
        await drainInbox(env,chatId).catch(()=>console.error("inbox deferred"));
        return new Response("OK");
      }
      let image = null;
      if (isImageMsg) {
        if (!visionEnabled(env)) {
          await send(env, chatId, "تصویر را دریافت کردم ولی مدل فعلی تصویر نمی‌فهمد. با یک مدل بینا (مثل Qwen 3.8 27B via Groq) متغیر AI_VISION=1 را بگذار.");
          return new Response("OK");
        }
        image = await fetchTelegramImage(env, msg);
        if (image.error) {
          await send(env, chatId, image.error);
          return new Response("OK");
        }
      }

      let file = null;
      if (isFileMsg) {
        file = await fetchTelegramFile(env, msg);
        if (file.error) {
          await send(env, chatId, file.error);
          return new Response("OK");
        }
      }

      const out = await agentTurn(
        env, chatId,
        text || (file ? "این فایل را بررسی کن و خلاصه‌ی مفیدی از آن بده." : "این تصویر را بررسی کن و بگو چه می‌بینی."),
        { image, file, voice:isVoiceMsg }
      );
      await send(env, chatId, out.text, out.markup);
      if(voiceCfg&&out.voiceText)ctx.waitUntil(respondWithVoice(env,chatId,out.voiceText,voiceCfg));
    } catch (err) {
      handlerFailed = true;
      console.error("webhook processing failed");
      // Allow Telegram to retry after a failed handler; successful updates remain claimed.
      if (claimedUpdateId !== null) {
        await env.DB.prepare("DELETE FROM processed_updates WHERE update_id = ?")
          .bind(claimedUpdateId).run().catch(() => {});
      }
      if (notifyChat) {
        await send(env, notifyChat, "⚠️ پردازش پیام کامل نشد. پیش از تکرار درخواست، وضعیت آن را بررسی کن.").catch(() => {});
      }
    }
    return new Response(handlerFailed ? "Retry" : "OK", { status: handlerFailed ? 500 : 200 });
  },

  async scheduled(event, env, ctx) {
    env=usageScope(env);
    ctx.waitUntil(
      (async () => {
        if (event.cron === "* * * * *" || event.cron === "*/1 * * * *" || event.cron === "*/5 * * * *") {
          await (async()=>{await ensureReminderSchema(env);await runDuePlannerReminders(env,event.scheduledTime)})().catch(()=>console.error("planner reminder tick failed"));
          // Each cron tick can advance one fenced, checkpointed stage. Independent of reminder delivery.
          if(env.OWNER_ID){
            await ensureSchema(env);
            const background=await Promise.allSettled([runFlowWindow(usageScope(env),String(env.OWNER_ID)),drainInbox(usageScope(env),String(env.OWNER_ID)),runDurableJob(usageScope(env),String(env.OWNER_ID)),deliverJobResult(env,String(env.OWNER_ID)),deliverProactive(env)]);
            for(const job of background)if(job.status==="rejected")console.error("durable background job failed");
          }
          // Keep heavier jobs on their previous five-minute cadence, independently of delivery.
          const tick = Number(event.scheduledTime) || Date.now();
          if (event.cron === "*/5 * * * *" || Math.floor(tick / 60000) % 5 === 0) {
            await ensureSchema(env);
            const jobs=await Promise.allSettled([runDueAutomations(usageScope(env),tick),materializePlannerRoutines(env,tick),refreshRecallIndex(usageScope(env),String(env.OWNER_ID||"")),runProactive(usageScope(env),tick)]);
            for(const job of jobs)if(job.status==="rejected")console.error("scheduled background job failed");
          }
        }
        if (!event.cron || event.cron === "0 2 * * *") {
          await ensureSchema(env);
          await env.DB.prepare("DELETE FROM source_cache WHERE expires<=?").bind(Date.now()).run();
          await env.DB.prepare("DELETE FROM budget_daily WHERE day<date('now','-90 days')").run();
          await nightlyMaintenance(env, event.scheduledTime);
          await env.DB.prepare("DELETE FROM processed_updates WHERE created_at < ?")
            .bind(Date.now() - 7 * 86400000).run();
        }
      })().catch(() => console.error("scheduled handler failed"))
    );
  }
};
