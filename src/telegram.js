async function tg(env, method, body) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort("Telegram API timeout"), 8000);
  try {
    return await fetch(`https://api.telegram.org/bot${env.TELEGRAM_TOKEN}/${method}`, {
      method: "POST", redirect:"manual",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: ctl.signal
    });
  } finally {
    clearTimeout(timer);
  }
}

async function send(env, chatId, text, markup, progress=null) {
  const approval=markup?.inline_keyboard?.some(row=>row.some(x=>/^(ap|rj|flowok|flowstop):/.test(x.callback_data||"")));
  const parts=phoneChunks(phoneLayout(text,approval));
  for(const [i,part] of parts.entries()){
    if(i<(progress?.next||0))continue;
    const body={chat_id:chatId,...part,...(markup&&i===parts.length-1?{reply_markup:markup}:{})};
    let res=await tg(env,"sendMessage",body);
    let payload=await res.json().catch(()=>null);
    // Retry only on an explicit formatting rejection, never an ambiguous network error.
    if(res.status===400&&body.entities&&/entit|offset|formatting/i.test(payload?.description||"")){
      delete body.entities;
      res=await tg(env,"sendMessage",body);
      payload=await res.json().catch(()=>null);
    }
    if (!res.ok || !payload?.ok) {
      throw new Error(`Telegram sendMessage failed (HTTP ${res.status}): ${String(payload?.description || "invalid response").slice(0, 180)}`);
    }
    if(progress)await progress.ack(i+1);
  }
}

const buttons = (id, yes, no) => ({
  inline_keyboard: [[{ style:"success",text: yes, callback_data: `ap:${id}` }, { style:"danger",text: no, callback_data: `rj:${id}` }]]
});

// Repair only clearly marked lists in model prose. Leave code and arithmetic alone.
function readableReply(value,planner=false){
  const text=String(value).replace(/\r\n?/g,"\n");
  if(text.includes(String.fromCharCode(96)))return text;
  const lines=replyTables(text,renderReplyTable).split("\n").map(line=>{
    if(!/[\u0600-\u06ff]/u.test(line))return line;
    if(/(?:^|:)[ \t]*[-•][ \t]+(?=\p{L})/u.test(line)&&
        /[ \t][-•][ \t]+\p{L}/u.test(line)){
      line=line.replace(/:[ \t]+(?=[-•][ \t]+\p{L})/u,":\n")
        .replace(/(\S)[ \t]+[-•][ \t]+(?=\p{L})/gu,"$1\n• ")
        .replace(/^- /gm,"• ");
    }
    return line;
  }).join("\n");
  if(!planner)return lines;
  return lines.replace(/\bverified_dates\b/g,"تاریخ‌های بررسی‌شده")
    .replace(/^((?:برنامه|فهرست|زمان‌بندی)(?: [^.\n؟!]{1,65})?) (?:ثبت|ذخیره) شد(?:[.。]|$)[ \t]*/u,"$1 بررسی شد.\n")
    .replace(/([.؟!])[ \t]+(?=خلاصه:)/gu,"$1\n\n")
    .replace(/^[•-][ \t]+([^:\n]{1,140}):[ \t]*([۰-۹٠-٩0-9]{4}\/[۰-۹٠-٩0-9]{1,2}\/[۰-۹٠-٩0-9]{1,2})[ \t]+([^:\n\d۰-۹٠-٩]{2,18}?)[ \t]+([۰-۹٠-٩0-9]{1,2}:[۰-۹٠-٩0-9]{2})[ \t]*[-–—][ \t]*([۰-۹٠-٩0-9]{1,2}:[۰-۹٠-٩0-9]{2})(?=[ \t]|$)/gmu,
      "\n• $1\n$3، $2\nساعت $4 تا $5\n")
    .replace(/(ساعت [^\n]{1,18} تا [^\n]{1,5})\n[ \t]+/g,"$1\n\n").replace(/\n{3,}/g,"\n\n").trim();
}

// Accept both multi-line Markdown and rows joined by spaces after copying.
function replyTables(text,render){
  const divider=/\|[ \t]*:?-{2,}:?[ \t]*\|(?:[ \t]*:?-{2,}:?[ \t]*\|){1,11}/g;
  let output="",cursor=0;
  for(const match of text.matchAll(divider)){
    if(match.index<cursor)continue;
    const count=match[0].split("|").length-2;
    const before=text.slice(Math.max(cursor,match.index-1200),match.index);
    const header=before.match(new RegExp("\\|(?:[^|\\n]{1,90}\\|){"+count+"}\\s*$"));
    if(!header)continue;
    const cells=line=>line.trim().slice(1,-1).split("|").map(x=>x.trim().replace(/^\*\*(.+)\*\*$/,"$1"));
    const names=cells(header[0]);
    if(names.some(x=>!x))continue;
    const row=new RegExp("\\s*\\|(?:[^|\\n]{0,800}\\|){"+count+"}","y");
    const rows=[];
    let pos=match.index+match[0].length;
    while(pos<text.length){
      row.lastIndex=pos;
      const item=row.exec(text);
      if(!item)break;
      rows.push(cells(item[0]));pos=row.lastIndex;
    }
    if(!rows.length)continue;
    const start=match.index-header[0].length;
    output+=text.slice(cursor,start).trimEnd()+"\n\n"+render(names,rows)+"\n\n";
    cursor=pos;
  }
  return cursor?(output+text.slice(cursor).trimStart()).replace(/\n{3,}/g,"\n\n").trim():text;
}
function renderReplyTable(names,rows){
  const title=names.findIndex(x=>/^(?:نام درس|درس|عنوان|امتحان|نام امتحان|آزمون)$/.test(x));
  const day=names.findIndex(x=>/^روز( هفته)?$/.test(x));
  const date=names.findIndex(x=>/^تاریخ( امتحان| آزمون)?$/.test(x));
  const time=names.findIndex(x=>/^(ساعت|زمان)( امتحان| آزمون)?$/.test(x));
  return rows.map((r,i)=>{
    const fields=[],used=new Set();
    if(title>=0&&date>=0&&r[title]&&r[date]){
      fields.push("• "+r[title],[r[day],r[date]].filter(Boolean).join("، "));
      if(r[time])fields.push("ساعت "+r[time].replace(/([۰-۹٠-٩0-9]:[۰-۹٠-٩0-9]{2})\s*[-–—]\s*(?=[۰-۹٠-٩0-9])/,"$1 تا "));
      for(const j of [title,day,date,time])used.add(j);
    }
    names.forEach((name,j)=>{
      if(used.has(j)||(/^(#|ردیف)$/.test(name)&&normalizeReminderText(r[j])===String(i+1)))return;
      fields.push((fields.length?"":"• ")+name+" — "+(r[j]||"—"));
    });
    return fields.join("\n");
  }).join("\n\n");
}
