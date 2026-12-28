// Owner's term schedule is separate from calendar events and recurring activities.
function examScheduleIntent(text){
  const q=normalizeReminderText(text).replace(/[؟?!.]+$/u,"").trim();
  if(!/(?:امتحان|آزمون)/u.test(q)||q.length>6000)return "";
  if(/^(?:لطفا )?(?:(?:برنامه|لیست|فهرست|جدول|زمان بندی|زمانبندی) )?(?:امتحان(?:ات|ی)?|آزمون)(?:م|ام|مو|امو|ها|هام|هامو| های من| ها| هام| هامو)?(?: (?:این ترم|ترم جاری|پایان ترم|ترم|منو|من|ام|م|رو|را|برام|برای من|لطفا|دانشگاه|کامل|همه))*(?: (?:بفرست|ارسال کن|بده|بگو|نشان بده|نشون بده|نمایش بده|بیار|چی بود|چیه|کیه))?$/u.test(q)&&/برنامه|لیست|فهرست|جدول|زمان ?بندی|امتحانات|هام|آزمون ها/u.test(q))return "list";
  if(/(?:یادت باشه|یادت بمونه|به خاطر بسپار|به حافظه بسپار|ذخیره کن|در حافظه ثبت کن)/u.test(q)&&
     !/نکن|نمی خوام|نمیخوام|نمی خواهم|فرضی|مثال|تقویم|یادآور|یاد آور|فراموش|نگه ندار|نسپار/u.test(q)&&
     /(?:برنامه|فهرست|لیست|جدول) (?:امتحان|آزمون)|امتحان(?:ات|م|ی)|آزمون های من/u.test(q))return "save";
  return "";
}
function parseExamSchedule(text){
  const q=normalizeReminderText(text).replace(/：/gu,":");
  const pattern=/(\d{4}[-/]\d{1,2}[-/]\d{1,2})[ ،,]*(?:ساعت *)?(\d{1,2}):(\d\d) *(?:تا|الی|[-–—]) *(\d{1,2}):(\d\d)(?!\d)/gu;
  const result=[],titles=new Map();
  let cursor=0;
  for(const m of q.matchAll(pattern)){
    if(result.length>=40)return [];
    const key=plannerDateLiteral(m[1]),minute=+m[2]*60+ +m[3],end=+m[4]*60+ +m[5];
    let label=q.slice(cursor,m.index).trim().replace(/[:،,؛ ]+$/u,"");
    if(!cursor)label=label.split(/[:،؛]|یادت باشه|یادت بمونه|به خاطر بسپار|ذخیره کن/u).pop();
    const title=label.replace(/^[•،,؛\s-]+|^\d+[.)-]\s*/gu,"").trim().replace(/\s*\/\s*/gu,"/");
    if(!key||+m[3]>59||+m[5]>59||minute>=end||end>1440||!title||title.length>110||/[:|]|[0-9]{4}[-/]|برنامه امتحان/u.test(title)||redactRecall(title)!==title)return [];
    const id=key+":"+minute+":"+end;
    if(titles.has(title)&&titles.get(title)!==id)return [];
    if(!titles.has(title))result.push({key,title,minute,end});
    titles.set(title,id);
    cursor=m.index+m[0].length;
  }
  if(!cursor||q.slice(cursor).replace(/یادت باشه|یادت بمونه|ذخیره کن|به خاطر بسپار|[،؛,!.؟\s]/gu,""))return [];
  return sortExamSchedule(result);
}
function sortExamSchedule(rows){return rows.sort((a,b)=>a.key.localeCompare(b.key)||a.minute-b.minute)}
function showExamSchedule(rows){
  const clock=m=>examDigits(String(Math.floor(m/60)).padStart(2,"0")+":"+String(m%60).padStart(2,"0"));
  return "📚 برنامه امتحانات این ترم · "+examDigits(rows.length)+" امتحان\n\n"+rows.map(r=>{
    const day=plannerCalendarDay(r.key);
    return "• "+r.title+"\n"+day.weekday_fa+"، "+examDigits(day.jalali)+"\nساعت "+clock(r.minute)+" تا "+clock(r.end);
  }).join("\n\n");
}
async function examStorageKey(env,chat){
  return "exam_schedule:"+JSON.stringify([String(chat),await activeProject(env,chat)]);
}
async function storedExams(env,chat,pinned){
  const project=pinned??await activeProject(env,chat);
  const k="exam_schedule:"+JSON.stringify([String(chat),project]);
  const data=jobJSON(await getSetting(env,k),null);
  if(Array.isArray(data?.rows))return data.rows;
  if(project)return [];
  // Only recover explicit owner instructions, never an assistant's guessed dates.
  const prior=await env.DB.prepare("SELECT prompt AS body,created_at FROM durable_jobs WHERE chat_id=? AND id LIKE 'planner-tg-%' AND (prompt LIKE '%امتحان%' OR prompt LIKE '%آزمون%') UNION ALL SELECT content,created_at FROM messages WHERE chat_id=? AND role='user' AND (content LIKE '%امتحان%' OR content LIKE '%آزمون%') ORDER BY created_at DESC LIMIT 20").bind(String(chat),String(chat)).all();
  for(const r of prior.results){
    if(examScheduleIntent(r.body)!=="save")continue;
    return parseExamSchedule(r.body);
  }
  return [];
}
async function handleExamSchedule(env,chat,text,intent,active){
  const rows=await storedExams(env,chat);
  if(intent==="list")return rows.length?showExamSchedule(rows):"برنامه امتحان‌ها را در حافظه پیدا نکردم. نام درس، تاریخ و ساعت هر امتحان را با عبارت «یادت باشه» بفرست.";
  const incoming=parseExamSchedule(text);
  if(!incoming.length)return "برنامه ذخیره نشد. هر درس را مثل «ریاضی: ۱۴۰۵/۱۱/۰۶ ۰۸:۰۰-۱۰:۰۰» بنویس. تاریخ و ساعت پایان را هم بررسی کن.";
  const merged=new Map(rows.map(r=>[r.title,r]));
  for(const r of incoming)merged.set(r.title,r);
  const next=sortExamSchedule([...merged.values()]);
  if(next.length>40)return "برنامه ذخیره نشد. حداکثر ۴۰ امتحان در یک برنامه جا می‌گیرد.";
  if(!await active())return "درخواست دیگر فعال نیست.";
  await setSetting(env,await examStorageKey(env,chat),JSON.stringify({rows:next}));
  return "✅ برنامه امتحان‌ها در حافظه ذخیره شد. تقویم تغییر نکرد.\n\n"+showExamSchedule(next);
}
