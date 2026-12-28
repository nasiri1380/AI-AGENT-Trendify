// Telegram navigation uses only allow-listed actions. Approval callbacks stay separate.
const APP_URL="https://ai-agent.7apdry7og7gb5wbuwav3ts.workers.dev/app";
function nav(text,key,style){
  return {text,callback_data:"ui:"+key,...(style?{style}:{})};
}
const homeRow=()=>[nav("⌂ خانه","home"),nav("‹ برگشت","tools")];
function jobKeys(j){
  if(!j||!/^[-_a-zA-Z0-9]{1,48}$/.test(j.id))return {inline_keyboard:[[nav("وضعیت کارها","jobs")]]};
  const action=(label,key,color)=>nav(label,key+":"+j.id,color);
  const rows=[];
  if(j.status==="done")rows.push([action("👍 مفید بود","up","success"),action("👎 نیاز به اصلاح","down")]);
  if(["running","queued"].includes(j.status))rows.push([action("⏸ مکث","pause"),action("↻ وضعیت","job","primary")]);
  if(["paused","failed"].includes(j.status))rows.push([action("▶ ادامه","resume","success"),action("لغو کار","stop","danger")]);
  rows.push([nav("کارهای من","jobs"),nav("⌂ خانه","home")]);
  return {inline_keyboard:rows};
}
async function panel(env,chatId,key="home",id="",mid){
  let text,rows;
  const back=[nav("⌂ خانه","home")];
  switch(key){
    case "discover":
      text="جست‌وجو و استعلام\nبرای پایش روزانه بنویس /watch موضوع عمومی\nبرای آخرین تغییرات مخزن عمومی /repo owner/name";
      rows=[[nav("جست‌وجوی وب","search","primary"),nav("خواندن صفحه","read")],[nav("مقایسه خرید","shop"),nav("دریافت PDF","pdf")],[nav("موسیقی","music"),nav("پژوهش چندمرحله‌ای","research")],back];break;
    case "shop":case "pdf":case "music":case "image":{
      const [title,tip]={
        shop:["مقایسه خرید","کالا، بازه قیمت، ارز، بازار و اولویتت را بنویس. مثال: هدفون تا ۴ میلیون تومان در ایران، اولویت کیفیت تماس و نظر خریداران"],
        pdf:["دریافت PDF","عنوان، ناشر و سال را بنویس. برای دریافت فقط پیوند، کلمه لینک را اضافه کن."],
        music:["موسیقی","نام آهنگ را بنویس. برای ذخیره فایل خودت، کپشن /saveaudio نام را روی فایل بگذار. برای جست‌وجوی وب بنویس لینک آهنگ و نام آن."],
        image:["ساخت تصویر","شرح تصویر و کادر افقی، عمودی یا مربع را بنویس. برای ویرایش یک عکس، آن را با کپشن /edit و شرح تغییر بفرست."]}[key];
      text=title+"\n"+tip+"\n\nروی این پیام ریپلای کن.";
      rows=[[nav("کارهای من","jobs"),nav("جست‌وجو","discover"),...back]];break;
    }
    case "budget":
      text=await budgetStatus(env);rows=[homeRow()];break;
    case "doctor":
      text=await repairReport(env);rows=[homeRow()];if(text.length>3900)return send(env,chatId,text,{inline_keyboard:rows});break;
    case "tools":
      text="ابزارها\nبرای شروع، یکی از گزینه‌ها رو انتخاب کن.";
      rows=[[nav("🔍 جستجوی وب","search","primary"),nav("📄 خواندن لینک","read")],[nav("🔎 تحقیق با منبع","research"),nav("🧩 تیم تخصصی","team")],
        [nav("📁 پروژه‌ها","projects"),nav("🧠 حافظه","memory")],
        [nav("🗓 برنامه‌ریزی","plan"),nav("⚙️ مدل‌ها","models")],[nav("مدیریت مصرف","budget"),nav("ترمیم و توسعه","doctor")],back];break;
    case "models":{
      const s=await modelSnapshot(env);
      text="مدل‌ها  ·  "+(s.preferred==="auto"?"انتخاب خودکار بر اساس عملکرد":"انتخاب دستی")+"\n"+s.items.map(x=>(x.ready?"🟢 ":"⚪ ")+x.name).join("\n")+"\n\nبرای انتخاب دستی از /model و برای مشاهده آمار از /experience استفاده کن.";
      rows=[homeRow()];break;
    }
    case "plan":
      text="برنامه‌ریزی  ·  ساعت تهران\n\n«فردا ساعت ۹ جلسه دارم»\n«۱۰ دقیقه دیگه یادم بنداز تماس بگیرم»\n\n/calendar امروز\n/reminders";
      rows=[[nav("🎯 مأموریت‌ها","missions","primary"),nav("⏱ عقب‌افتاده","late")],
        [nav("ثابت هفتگی","fixed"),nav("تحلیل هفته","week")],
        [nav("فرصت‌های امروز","free"),nav("فرصت‌های فردا","tomorrow")],
        [nav("برنامه امروز","today"),nav("یادآورها","reminders")],homeRow()];break;
    case "free":case "tomorrow":
      text=await agendaWindows(env,key==="free"?"امروز":"فردا");
      rows=[[nav("‹ مدیر برنامه","plan"),...back]];break;
    case "mission":{
      const row=await env.DB.prepare("SELECT id,title,start_at,end_at FROM planner_events WHERE id=? AND status='scheduled' AND "+missionWhere).bind(id).first();
      text=row?"🎯 "+agendaLine(row,await plannerTimezone(env))+"\n\nاین مأموریت رو انجام دادی؟":"این مورد مأموریت باز نیست.";
      rows=row?[[nav("✓ انجام دادم","finish:"+id,"success")],[nav("برگشت","missions"),...back]]:[[nav("مدیر برنامه","plan"),...back]];break;
    }
    case "finish":{
      text=await settleMission(env,id,"done","")?"✅ مأموریت انجام شد.":"مأموریت باز پیدا نشد. تغییری ثبت نشد.";
      rows=[[nav("مأموریت‌ها","missions"),nav("مدیر برنامه","plan")]];break;
    }
    case "missions":case "fixed":case "late":case "today":case "week":{
      const report=await agendaReport(env,key==="missions"?"tasks":key,key==="fixed"?"این هفته":"");
      rows=[[nav("‹ مدیر برنامه","plan"),nav("⌂ خانه","home")]];
      if(key==="late"||key==="missions")rows.unshift(...await agendaButtons(env,key));
      if(report.length>3900)return send(env,chatId,report,{inline_keyboard:rows});
      text=report;break;
    }
    case "memory":
      text="حافظه و مهارت‌ها\n\n/recall عبارت — جستجو\n/learn دستور — یادگیری\n/memoryreview — بازبینی\n/linkfact موضوع | رابطه | مقدار\n/facts — شبکه دانش\n/unlinkfact شماره — حذف رابطه";
      rows=[[nav("حافظه‌ها","memories"),nav("مهارت‌ها","skills")],homeRow()];break;
    case "projects":
      text=await projectSummary(env,chatId);rows=[homeRow()];break;
    case "search":case "read":
      text=(key==="search"?"جستجوی وب\nموضوع و محدودیت رو بنویس. برای یک سایت مشخص از site:example.com استفاده کن.":"خواندن لینک\nلینک عمومی و سؤالت رو بفرست. برای بررسی کل سایت بنویس «در سایت بگرد».")+"\n\nروی همین پیام ریپلای کن. فقط متن و لینک عمومی بفرست. جستجو و استخراج کمکی با Tavily انجام می‌شه.";
      rows=[[nav("کارهای من","jobs"),...back]];break;
    case "research":case "team":case "new":
      text=key==="research"?"تحقیق با منبع\nفقط موضوع عمومی بنویس. عبارت جستجو به سرویس وب ارسال می‌شود.":key==="team"?"تیم تخصصی\nپژوهشگر، توسعه‌دهنده و بازبین روی مسئله کار می‌کنند.":"کار طولانی\nمراحل کار ذخیره می‌شن و نتیجه همین‌جا میاد.";
      text+="\n\nروی همین پیام ریپلای کن و درخواستت رو بنویس.";
      rows=[[nav("کارهای من","jobs"),...back]];break;
    case "goalview":
      if(!ownsJob(env,chatId)||await activeProject(env,chatId))return;
      text=goalLines(await goalProgress(env),await plannerTimezone(env))||"هدف فعالی نداری. عنوان، مهلت و دقیقه هفتگی را بنویس.";
      rows=[[nav("بازگشت","brain")]];break;
    case "brainstats":return brainStats(env,chatId);
    case "braintools":return send(env,chatId,capabilitySummary(env,await activeProject(env,chatId)));
    case "brain":return brainPanel(env,chatId);
    case "flows":return flowCommand(env,chatId,id);
    case "jobs":{
      const list=(await listDurableJobs(env,chatId)).slice(0,6);
      text=list.length?"کارهای اخیر\nبرای جزئیات و کنترل، یک کار رو انتخاب کن.":"هنوز کاری ثبت نکردی.";
      rows=list.filter(j=>j.id.length<=48).map(j=>[nav((JOB_LABELS[j.status]||"")+" · "+j.prompt.slice(0,28),"job:"+j.id)]);
      rows.push([nav("نمای شخصی","brain"),nav("کارهای چندمرحله‌ای","flows")],[nav("＋ کار جدید","new","primary"),nav("↻ تازه‌سازی","jobs")],back);break;
    }
    case "job":case "pause":case "resume":case "stop":case "up":case "down":{
      const action={pause:"pause",resume:"resume",stop:"cancel",up:"rate",down:"rate"}[key];
      const j=action?await manageDurableJob(env,chatId,id,action,key==="up"?1:-1):await getDurableJob(env,chatId,id);
      if(j&&jobStatusText(j).length>3600)return send(env,chatId,jobStatusText(j),jobKeys(j));
      text=j?jobStatusText(j):"کار پیدا نشد.";
      if(j?.rating)text+="\n\nبازخورد ثبت شد "+(j.rating===1?"👍":"👎");
      rows=jobKeys(j).inline_keyboard;break;
    }
    case "memories":case "skills":case "reminders":
      return handleCommand(env,chatId,"/"+key);
    default:{
      const current=await activeProject(env,chatId);
      text="ترندیفای  ✦  دستیار شخصی\n"+(current?"📁 "+current+"\n":"")+"\nپیام، صدا، عکس یا فایل بفرست.\nبرای کارهای چندمرحله‌ای به «کارهای من» برو.";
      rows=[[nav("جست‌وجو و استعلام","discover","primary"),nav("استودیو تصویر","image")],
        [nav("برنامه من","plan"),nav("کارهای من","jobs")],
        [nav("پروژه‌ها","projects"),nav("ابزارها","tools")],
        [{text:"باز کردن داشبورد ↗",web_app:{url:APP_URL},style:"primary"}]];
    }
  }
  const reply_markup={inline_keyboard:rows};
  const parts=phoneChunks(phoneLayout(text));
  if(mid&&parts.length===1){
    const res=await tg(env,"editMessageText",{chat_id:chatId,message_id:mid,...parts[0],reply_markup});
    if(res.ok)return;
    const err=await res.json().catch(()=>({}));
    if(/not modified/i.test(err.description||""))return;
  }
  return send(env,chatId,text,reply_markup);
}
async function startPanel(env,chatId){
  const commands=[["start","خانه"],["brain","نمای شخصی و پیشرفت اهداف"],["flow","پیگیری کارهای چندمرحله‌ای"],["budget","مصرف و سقف روزانه"],["doctor","سلامت و ترمیم"],["develop","ساخت فرایند متنی"],["fix","پیشنهاد اصلاح کد"],["shop","مقایسه خرید"],["pdf","جستجوی سند"],["music","کتابخانه موسیقی"],["image","ساخت تصویر"],["edit","ویرایش عکس"],["facts","روابط حافظه"],["watch","پایش روزانه"],["repo","تغییرات گیت‌هاب"],["free","زمان‌های آزاد"],["agenda","برنامه و تحلیل زمان"],["missions","مأموریت‌ها"],["fixed","برنامه ثابت"],["overdue","عقب‌افتاده‌ها"],["search","جستجوی وب"],["read","خواندن صفحه"],["tasks","کارهای من"],["project","پروژه‌ها"],["calendar","تقویم"],["model","مدل‌ها"],["dashboard","داشبورد"],["help","راهنمای کامل"]].map(([command,description])=>({command,description}));
  await Promise.allSettled([tg(env,"setMyCommands",{scope:{type:"chat",chat_id:chatId},commands}),tg(env,"setChatMenuButton",{chat_id:chatId,menu_button:{type:"web_app",text:"داشبورد",web_app:{url:APP_URL}}})]);
  return panel(env,chatId);
}
function replyMode(msg,env){
  const parent=msg.reply_to_message;
  if(!parent?.from?.is_bot||String(parent.from.id)!==String(env.TELEGRAM_TOKEN).split(":")[0])return null;
  const keyboard=parent.reply_markup?.inline_keyboard;
  if(!Array.isArray(keyboard))return null;
  const m=keyboard.flat().map(x=>x?.callback_data);
  if(!m?.includes("ui:jobs")||!m.includes("ui:home"))return null;
  return new Map([["مقایسه خرید","shop"],["موسیقی","music"],["دریافت PDF","pdf"],["ساخت تصویر","image"],["جستجوی وب","search"],["خواندن لینک","read"],["تحقیق با منبع","web"],["کار طولانی","new"],["تیم تخصصی","team"]]).get(parent.text?.split("\n")[0]);
}
