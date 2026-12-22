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
