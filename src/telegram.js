async function tg(env, method, body) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort("Telegram API timeout"), 8000);
  try {
    return await fetch(`https://api.telegram.org/bot${env.TELEGRAM_TOKEN}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: ctl.signal
    });
  } finally {
    clearTimeout(timer);
  }
}

async function send(env, chatId, text, markup) {
  const t = String(text);
  for(let i=0;i<t.length;){
    let end=Math.min(t.length,i+3950);
    if(end<t.length){
      const cut=t.lastIndexOf("\n",end);
      if(cut>i+1800)end=cut+1;
      if(/[\uD800-\uDBFF]/.test(t[end-1]))end--;
    }
    const chunk=t.slice(i,end);i=end;
    const lastChunk=i>=t.length;
    const res = await tg(env, "sendMessage", {
      chat_id: chatId,
      text: chunk,
      ...(markup && lastChunk ? { reply_markup: markup } : {})
    });
    const payload = await res.json().catch(() => null);
    if (!res.ok || !payload?.ok) {
      throw new Error(`Telegram sendMessage failed (HTTP ${res.status}): ${String(payload?.description || "invalid response").slice(0, 180)}`);
    }
  }
}

const buttons = (id, yes, no) => ({
  inline_keyboard: [[{ style:"success",text: yes, callback_data: `ap:${id}` }, { style:"danger",text: no, callback_data: `rj:${id}` }]]
});

// Repair only clearly marked lists in model prose. Leave code and arithmetic alone.
function readableReply(value,planner=false){
  const text=String(value).replace(/\r\n?/g,"\n");
  if(text.includes(String.fromCharCode(96)))return text;
  const lines=text.split("\n").map(line=>{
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
