// Occupancy and accountability are independent. Never infer type from an event title.
const missionWhere="source NOT IN ('routine','routine_projection') AND NOT EXISTS (SELECT 1 FROM planner_routine_instances ri WHERE ri.event_id=planner_events.id)";
const fixedEvent=e=>!!e.projected||e.source==="routine"||e.source==="routine_projection"||!!e.linked_fixed;
const agendaStatus=e=>fixedEvent(e)&&!["cancelled","conflict"].includes(e.status)?"fixed":e.status;
function agendaItem(e){
  const fixed=fixedEvent(e);
  return {...e,kind:fixed?"fixed":"mission",actionable:!fixed&&e.status==="scheduled",status:agendaStatus(e)};
}
function agendaStats(events,b,now=Date.now()){
  const items=events.map(agendaItem).filter(e=>e.status!=="cancelled"&&e.start_at<b.end&&e.end_at>b.start);
  const fixed=items.filter(e=>e.kind==="fixed"),tasks=items.filter(e=>e.kind==="mission");
  function union(rows){
    let last=b.start,ms=0;
    for(const e of rows.slice().sort((x,y)=>x.start_at-y.start_at)){
      const end=Math.min(b.end,e.end_at);
      ms+=Math.max(0,end-Math.max(last,e.start_at));
      last=Math.max(last,end);
    }
    return Math.round(ms/60000);
  }
  const done=tasks.filter(e=>e.status==="done").length,skipped=tasks.filter(e=>e.status==="skipped").length;
  const open=tasks.filter(e=>e.actionable),overdue=open.filter(e=>e.end_at<=now).length;
  const occupied=items.filter(e=>e.status!=="skipped");
  const fixedMinutes=union(fixed),missionMinutes=union(tasks.filter(e=>e.status!=="skipped")),busy=union(occupied);
  return {fixed_count:fixed.length,fixed_minutes:fixedMinutes,mission_count:tasks.length,mission_minutes:missionMinutes,
    busy_minutes:busy,overlap_minutes:fixedMinutes+missionMinutes-busy,conflicts:fixed.filter(x=>x.status==="conflict").length,
    done,skipped,open:open.length,overdue,upcoming:open.length-overdue,
    resolved_completion_pct:done+skipped?Math.round(done*100/(done+skipped)):null};
}
async function settleMission(env,id,status,reason,now=Date.now()){
  if(!["skipped","done"].includes(status)||status==="skipped"&&!reason)return false;
  const where="id=? AND status='scheduled' AND "+missionWhere;
  const [,changed]=await env.DB.batch([
    env.DB.prepare("INSERT INTO planner_logs(event_id,outcome,reason,created_at) SELECT id,?,?,? FROM planner_events WHERE "+where).bind(status,reason,now,id),
    env.DB.prepare("UPDATE planner_events SET status=?,updated_at=? WHERE "+where).bind(status,now,id)
  ]);
  return !!changed.meta?.changes;
}
function agendaDuration(n){return Math.floor(n/60)+" ساعت و "+n%60+" دقیقه"}
function agendaLine(e,tz){
  const hh=t=>new Intl.DateTimeFormat("fa-IR",{timeZone:tz,hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).format(t);
  const day=plannerDateKey(e.start_at,tz),end=plannerDateKey(e.end_at,tz);
  return plannerPersianKey(day)+"  "+hh(e.start_at)+" تا "+(end===day?"":plannerPersianKey(end)+" ")+hh(e.end_at)+"  ·  "+e.title;
}
async function missionRows(env,now,overdue=true,limit=30){
  return (await env.DB.prepare("SELECT id,title,start_at,end_at FROM planner_events WHERE "+missionWhere+" AND status='scheduled' AND end_at"+(overdue?"<=?":">?")+" ORDER BY end_at "+(overdue?"DESC":"ASC")+" LIMIT ?").bind(now,limit).all()).results;
}
async function agendaReport(env,mode="today",range="",now=Date.now()){
  const tz=await plannerTimezone(env);
  if(mode==="late"){
    const rows=await missionRows(env,now,true,31);
    return rows.length?"📌 مأموریت‌های عقب‌افتاده"+(rows.length>30?" · ۳۰ مورد اخیر":"")+"\n"+rows.slice(0,30).map(e=>"• "+agendaLine(e,tz)+"\n"+e.id).join("\n"):"هیچ مأموریت عقب‌افتاده‌ای نداری.";
  }
  const b=plannerTextBounds(range||((mode==="week"||mode==="fixed")?"این هفته":"امروز"),tz,now);
  if(!b)return "بازه رو با تاریخ شروع و پایان مشخص کن.";
  const events=(await plannerTimeline(env,b.start,b.end,tz,now)).map(agendaItem).filter(x=>x.status!=="cancelled");
  const stats=agendaStats(events,b,now);
  const header="📆 "+plannerPersianKey(b.startKey)+(b.startKey!==b.endKey?" تا "+plannerPersianKey(b.endKey):"");
  const lines=[header];
  const append=(label,list,showId=false)=>{
    lines.push("\n"+label+" · "+list.length);
    for(const e of list.slice(0,32))lines.push("• "+agendaLine(e,tz)+(e.status==="conflict"?" ⚠️ تداخل":showId?"\n"+(e.actionable&&e.end_at<=now?"عقب‌افتاده":PLANNER_STATUS[e.status])+" · "+e.id:""));
    if(list.length>32)lines.push("۳۲ مورد اول نمایش داده شد. بازه کوتاه‌تری انتخاب کن.");
  };
  if(mode!=="fixed")append("🎯 مأموریت‌ها",events.filter(x=>x.kind==="mission"&&(mode!=="open"||x.actionable)),true);
  if(!["tasks","open"].includes(mode))append("🗓 ثابت هفتگی · فقط رزرو زمان",events.filter(fixedEvent));
  if(!["tasks","fixed","open"].includes(mode)){
    lines.push("\nزمان ثابت  "+agendaDuration(stats.fixed_minutes),
      "زمان مأموریت‌ها  "+agendaDuration(stats.mission_minutes),
      "مجموع بدون دوباره‌شماری  "+agendaDuration(stats.busy_minutes),
      "انجام شده "+stats.done+"  ·  انجام نشده "+stats.skipped+"  ·  باز "+stats.open+"  ·  از بازها، عقب‌افتاده "+stats.overdue);
    if(stats.resolved_completion_pct!==null)lines.push("نرخ انجام در میان مأموریت‌های تعیین‌تکلیف‌شده  "+stats.resolved_completion_pct+"٪");
    if(stats.overlap_minutes||stats.conflicts)lines.push("⚠️ هم‌پوشانی ثابت و مأموریت  "+stats.overlap_minutes+" دقیقه");
  }
  return lines.join("\n");
}
function agendaIntent(text){
  const t=normalizeReminderText(text).replace(/مأمور/g,"مامور").replace(/[؟?!.]/g,"").trim();
  if(t.length>105||/ثبت|حذف|جابه|جا به|تغییر|کنسل|لغو|انجام داد|انجام شد|یادم|یادآور|نکن|نمی|بدون|pdf|فایل|بجز|به جز|پیشنهاد|چرا|وقت آزاد|ساعت \d|مقایسه|تداخل|بهینه|تحلیل کن|https?:/i.test(t))return null;
  if(/^(?:لیست |گزارش |فهرست )?(?:کار|وظیفه|وظایف|ماموریت)(?: ?ها)?(?:ی|م|یم|هام)? (?:عقب ?افتاده|معوق)(?:م| دارم| رو بگو| چیه| رو نشون بده| ها)*$/.test(t))return "late";
  if(/^(?:گزارش|خلاصه|مرور) برنامه(?: ام| هام| م|م)?(?: امروز| فردا| دیروز| این هفته| هفته (?:بعد|گذشته|قبل)| این ماه)?$/.test(t))return "today";
  if(/^(?:لیست |فهرست |فقط |چه )?ماموریت(?: ?ها)?(?:ی|م|یم|هام)?(?: امروز| فردا| دیروز| این هفته| هفته (?:بعد|گذشته|قبل)| این ماه)?(?: مونده| باقی مانده| دارم| رو بگو| چیه| رو نشون بده|م)*$/.test(t))return /مونده|باقی مانده/.test(t)?"open":"tasks";
  return null;
}
async function agendaAlternative(env,start,end,tz){
  const duration=end-start;
  if(!(duration>0)||duration>86400000)return "";
  const from=Math.max(start,Date.now()),until=from+7*86400000;
  const busy=(await plannerBusyBlocks(env,from,until)).sort((a,b)=>a.start_at-b.start_at);
  let cursor=Math.ceil(from/300000)*300000;
  for(let n=0;n<7;n++){
    const day=plannerShiftDate(plannerDateKey(from,tz),n);
    const stop=plannerLocalDateTime(day,22*60,tz);
    cursor=Math.max(cursor,plannerLocalDateTime(day,8*60,tz));
    for(const block of busy){
      if(block.start_at>=cursor+duration)break;
      if(block.end_at>cursor)cursor=block.end_at;
    }
    if(cursor+duration<=stop)return "\nپیشنهاد آزاد بین ۸ تا ۲۲، بدون ثبت\n"+agendaLine({start_at:cursor,end_at:cursor+duration,title:"زمان پیشنهادی"},tz);
  }
  return "";
}
async function fixedAgainstMissions(env,add,now){
  const tz=await plannerTimezone(env);
  const rows=(await env.DB.prepare("SELECT title,start_at,end_at FROM planner_events WHERE "+missionWhere+" AND status='scheduled' AND end_at>? ORDER BY start_at LIMIT 2001").bind(now-4*3600000).all()).results;
  if(rows.length>2000)return "تعداد مأموریت‌ها برای کنترل تداخل زیاد است. چیزی ثبت نشد.";
  if(!rows.length)return "";
  const buffers=(await env.DB.prepare("SELECT key,value FROM planner_preferences WHERE key LIKE 'recovery_buffer:%'").all()).results;
  const gap=title=>Math.max(0,...buffers.filter(r=>title.toLowerCase().includes(r.key.slice(16).toLowerCase())).map(r=>Math.min(240,Number(r.value)||0)))*60000;
  for(const item of rows){
    const first=plannerDateKey(item.start_at,tz);
    for(let d=-2;d<=2;d++){
      const key=plannerShiftDate(first,d);
      const weekday=new Date(key+"T00:00:00Z").getUTCDay()||7;
      for(const rule of add){
        if(rule.weekday!==weekday||rule.start_date&&key<rule.start_date||rule.end_date&&key>rule.end_date)continue;
        const s=plannerLocalDateTime(key,rule.start_minute,tz),end=s+rule.duration_minutes*60000;
        if(s>=now&&s<item.end_at+gap(item.title)&&end+gap(rule.title)>item.start_at)
          return "تداخل برنامه ثابت «"+rule.title+"» با مأموریت "+agendaLine(item,tz)+"؛ چیزی ثبت نشد.";
      }
    }
  }
  return "";
}
async function agendaButtons(env,mode){
  const tz=await plannerTimezone(env),now=Date.now();
  const b=plannerTextBounds("امروز",tz,now);
  const rows=mode==="late"?await missionRows(env,now,true,8):(await plannerTimeline(env,b.start,b.end,tz,now)).map(agendaItem).filter(e=>e.actionable).slice(0,8);
  return rows.filter(x=>/^[a-zA-Z0-9_-]{1,42}$/.test(x.id)).map(e=>[nav("◯ "+e.title.slice(0,24)+" · "+plannerIsoWithOffset(e.start_at,tz).slice(11,16),"mission:"+e.id)]);
}
async function agendaWindows(env,range="امروز",duration=60,now=Date.now()){
  const tz=await plannerTimezone(env),b=plannerTextBounds(range||"امروز",tz,now);
  if(!b||!Number.isInteger(duration)||duration<1||duration>840)return "نمونه درخواست برای بازه ۸ تا ۲۲\n/free ۴۵ فردا";
  const start=Math.max(b.start,Math.ceil(now/60000)*60000);
  if(start>=b.end)return "این بازه گذشته است.";
  const r=await plannerReadTool(env,{action:"free_slots",from:plannerIsoWithOffset(start,tz),to:plannerIsoWithOffset(b.end,tz),duration_minutes:duration,start_time:"08:00",end_time:"22:00"},String(env.OWNER_ID),tz,now);
  if(!r.ok)return "بازه درخواستی معتبر نیست.";
  if(!r.total_slots)return "بین ساعت ۸ تا ۲۲ در این بازه، فرصت آزاد "+duration+" دقیقه‌ای پیدا نشد.";
  return "زمان آزاد از ۸ تا ۲۲ · حداقل "+duration+" دقیقه\nبا احتساب برنامه ثابت، مأموریت و استراحت\n\n"+r.slots.slice(0,15).map(s=>s.jalali+"  ·  "+s.start.slice(11,16)+" تا "+s.end.slice(11,16)+"  ·  "+s.minutes+" دقیقه").join("\n")+(r.total_slots>15?"\n۱۵ بازه اول از "+r.total_slots+" بازه":"");
}
