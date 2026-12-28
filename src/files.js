// ==================== دریافت تصویر از تلگرام ====================

const bytesToB64 = (bytes) => {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};

async function fetchTelegramImage(env, msg) {
  let fileId, size = 0;
  if (msg.photo?.length) {
    // بزرگ‌ترین اندازه‌ای که زیر حدود ۱ مگابایت باشد (صرفه‌جویی در CPU و توکن)
    const sorted = [...msg.photo].sort((a, b) => (a.file_size || 0) - (b.file_size || 0));
    const pick = [...sorted].reverse().find((p) => (p.file_size || 0) <= 1000000) || sorted[0];
    fileId = pick.file_id; size = pick.file_size || 0;
  } else {
    if(!msg.document?.file_id)return {error:"تصویر قابل دریافت نیست."};
    fileId = msg.document.file_id; size = msg.document.file_size || 0;
  }
  if (size > 4000000) return { error: "تصویر خیلی بزرگ است (بیشتر از ۴ مگابایت)." };

  const download=await telegramBytes(env,fileId,4000000,"تصویر خیلی بزرگ است (بیشتر از ۴ مگابایت).");
  if(download.error)return download;
  const {buf,path}=download;
  if (buf.length > 4000000) return { error: "تصویر خیلی بزرگ است (بیشتر از ۴ مگابایت)." };

  const ext = (path.split(".").pop() || "jpg").toLowerCase();
  const mime = ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : ext === "gif" ? "image/gif" : "image/jpeg";
  return { mime, b64: bytesToB64(buf) };
}


// ==================== خواندن فایل‌های ارسالی ====================

const TEXT_EXT = new Set(["txt","md","markdown","csv","tsv","json","jsonl","log","js","mjs","cjs","ts","tsx","jsx","py","html","htm","css","scss","xml","yaml","yml","toml","ini","cfg","conf","env","sh","bash","sql","java","c","cpp","h","hpp","cs","go","rs","rb","php","swift","kt","lua","r","srt","vtt","tex","svg"]);
const MAX_FILE_BYTES = 8000000;
const MAX_FILE_CHARS = 20000;
const BIG_MSG = "حجم فایل زیاد است (حداکثر ۸ مگابایت).";

async function fetchTelegramFile(env, msg) {
  const d = msg.document;
  const name = String(d.file_name || "file").slice(0, 100);
  if ((d.file_size || 0) > MAX_FILE_BYTES) return { error: BIG_MSG };

  const download=await telegramBytes(env,d.file_id,MAX_FILE_BYTES,BIG_MSG);
  if(download.error)return download;
  const {buf}=download;

  const r = await extractText(name, d.mime_type || "", buf,env);
  if (r.error) return r;
  let text = String(r.text).trim();
  if (!text) return { error: `فایل «${name}» متنی برای خواندن نداشت.` };
  const total = text.length;
  if (total > MAX_FILE_CHARS) {
    text = text.slice(0, MAX_FILE_CHARS) +
      `\n…[فقط ${MAX_FILE_CHARS} کاراکتر اول از ${total} کاراکتر نشان داده شد. بقیه را با ابزار read_file بخوان (offset=${MAX_FILE_CHARS} یا find برای پیدا کردن یک بخش). نگو «نتوانستم بقیه را بخوانم».]`;
  }
  return { name, text, total, file_id: d.file_id, mime: d.mime_type || "" };
}

async function extractText(name, mime, buf, env) {
  const ext = (name.includes(".") ? name.split(".").pop() : "").toLowerCase();
  if (ext === "pdf" || mime === "application/pdf") {
    if(buf.length>MAX_FILE_BYTES||new TextDecoder().decode(buf.slice(0,5))!=="%PDF-")return {error:"فایل PDF معتبر نیست."};
    if(!env?.AI?.toMarkdown)return {error:"تبدیل PDF فعال نیست. متن یا تصویر صفحه را بفرست."};
    let timer;
    try{
      const data=await Promise.race([
        env.AI.toMarkdown({name:"document.pdf",blob:new Blob([buf],{type:"application/pdf"})}),
        new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error("timeout")),15000)})
      ]);
      const item=Array.isArray(data)?data[0]:data;
      if(item?.format!=="error"&&typeof item?.data==="string"&&item.data.trim())return {text:item.data};
    }catch{}finally{clearTimeout(timer)}
    return {error:"متن PDF استخراج نشد. اگر اسکن است، تصویر صفحه را بفرست."};
  }
  if (["docx", "pptx", "xlsx"].includes(ext)) {
    try { return { text: await extractOffice(ext, buf) }; }
    catch (e) { return { error: `خواندن فایل ${ext} ناموفق بود: ${e.message}` }; }
  }
  const isText = TEXT_EXT.has(ext) || /^text\//.test(mime) || /json|xml|javascript|yaml/.test(mime);
  if (!isText) {
    return { error: `نوع فایل «${ext || mime || "نامشخص"}» پشتیبانی نمی‌شود. پشتیبانی: متن/کد/CSV/JSON، docx، pptx، xlsx.` };
  }
  const text = new TextDecoder("utf-8").decode(buf);
  const sample = text.slice(0, 20000);
  const bad = (sample.match(/[\uFFFD\u0000]/g) || []).length;
  if (bad > sample.length * 0.05) return { error: "این فایل متنی به نظر نمی‌رسد (باینری است)." };
  return { text };
}

// خواندن zip (برای docx/pptx/xlsx) بدون کتابخانه؛ با DecompressionStream خود Workers
async function unzipEntries(buf,want){
  const dv=new DataView(buf.buffer,buf.byteOffset,buf.byteLength),MAX_ENTRIES=10000,MAX_ENTRY=8000000,MAX_TOTAL=24000000;
  let eocd=-1;
  for(let i=buf.length-22;i>=Math.max(0,buf.length-65557);i--){if(dv.getUint32(i,true)===0x06054b50){eocd=i;break}}
  if(eocd<0)throw new Error("فایل zip معتبر نیست");
  const count=dv.getUint16(eocd+10,true);let p=dv.getUint32(eocd+16,true),total=0;
  if(count>MAX_ENTRIES)throw new Error("تعداد فایل‌های فشرده بیش از حد مجاز است");
  const out=Object.create(null);
  for(let n=0;n<count;n++){
    if(p+46>eocd||dv.getUint32(p,true)!==0x02014b50)throw new Error("ساختار zip نامعتبر است");
    const method=dv.getUint16(p+10,true),csize=dv.getUint32(p+20,true),usize=dv.getUint32(p+24,true),
      nl=dv.getUint16(p+28,true),el=dv.getUint16(p+30,true),cl=dv.getUint16(p+32,true),lo=dv.getUint32(p+42,true);
    if(p+46+nl+el+cl>eocd)throw new Error("ساختار zip نامعتبر است");
    const name=new TextDecoder().decode(buf.subarray(p+46,p+46+nl));p+=46+nl+el+cl;
    if(!want(name))continue;
    if(usize>MAX_ENTRY||total+usize>MAX_TOTAL||(usize>1048576&&usize>Math.max(1,csize)*200))throw new Error("اندازه استخراج‌شده فایل بیش از حد مجاز است");
    if(lo+30>buf.length||dv.getUint32(lo,true)!==0x04034b50)throw new Error("ساختار zip نامعتبر است");
    const start=lo+30+dv.getUint16(lo+26,true)+dv.getUint16(lo+28,true);
    if(start+csize>buf.length)throw new Error("فایل zip ناقص است");
    const data=buf.subarray(start,start+csize);
    if(method===0){if(data.length!==usize)throw new Error("اندازه zip معتبر نیست");out[name]=data}
    else if(method===8){
      const reader=new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader(),parts=[];let size=0;
      try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>MAX_ENTRY||total+size>MAX_TOTAL||size>usize)throw new Error("اندازه واقعی استخراج‌شده بیش از حد مجاز است");parts.push(value)}}
      finally{await reader.cancel().catch(()=>{})}
      if(size!==usize)throw new Error("اندازه zip معتبر نیست");
      const bytes=new Uint8Array(size);let offset=0;for(const part of parts){bytes.set(part,offset);offset+=part.length}out[name]=bytes;
    }else continue;
    total+=out[name].length;
  }
  return out;
}

const xmlDec = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&amp;/g, "&");

async function extractOffice(ext, buf) {
  const td = new TextDecoder();
  const num = (n) => parseInt((n.match(/(\d+)\.xml$/) || [0, 0])[1], 10);

  if (ext === "docx") {
    const e = await unzipEntries(buf, (n) => n === "word/document.xml");
    const x = e["word/document.xml"];
    if (!x) throw new Error("document.xml پیدا نشد");
    return xmlDec(td.decode(x).replace(/<w:tab\/>/g, "\t").replace(/<w:br\/>/g, "\n").replace(/<\/w:p>/g, "\n").replace(/<[^>]+>/g, ""));
  }

  if (ext === "pptx") {
    const e = await unzipEntries(buf, (n) => /^ppt\/slides\/slide\d+\.xml$/.test(n));
    return Object.keys(e).sort((a, b) => num(a) - num(b)).map((n) => {
      const t = [...td.decode(e[n]).matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map((m) => xmlDec(m[1])).join("\n");
      return `--- اسلاید ${num(n)} ---\n${t}`;
    }).join("\n\n");
  }

  // xlsx
  const e = await unzipEntries(buf, (n) => n === "xl/sharedStrings.xml" || /^xl\/worksheets\/sheet\d+\.xml$/.test(n));
  const shared = e["xl/sharedStrings.xml"]
    ? [...td.decode(e["xl/sharedStrings.xml"]).matchAll(/<si>([\s\S]*?)<\/si>/g)]
        .map((m) => xmlDec([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((x) => x[1]).join("")))
    : [];
  const sheets = Object.keys(e).filter((n) => n.startsWith("xl/worksheets/")).sort((a, b) => num(a) - num(b)).slice(0, 3);
  return sheets.map((n) => {
    const rows = [...td.decode(e[n]).matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)].slice(0, 300).map((r) =>
      [...r[1].matchAll(/<c\s([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)].map((c) => {
        const t = (c[1].match(/\bt="(\w+)"/) || [])[1];
        const inner = c[2] || "";
        if (t === "s") return shared[parseInt((inner.match(/<v>(\d+)<\/v>/) || [])[1], 10)] ?? "";
        if (t === "inlineStr") return xmlDec([...inner.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((x) => x[1]).join(""));
        return xmlDec((inner.match(/<v>([\s\S]*?)<\/v>/) || [, ""])[1]);
      }).join("\t")
    );
    return `--- شیت ${num(n)} ---\n${rows.join("\n")}`;
  }).join("\n\n");
}


// ==================== تحویل فایل در تلگرام ====================

const MAX_SEND_BYTES = 200000;

function extractFence(seg) {
  const closed = seg.match(/```[\w+#.-]*[ \t]*\r?\n([\s\S]*)```/);   // تا آخرین ```
  if (closed) return closed[1];
  const open = seg.match(/```[\w+#.-]*[ \t]*\r?\n([\s\S]*)$/);       // بلوک ناتمام (خروجی بریده‌شده)
  return open ? open[1] : null;
}

async function sendBinaryDocument(env,chatId,name,bytes,mimeType="application/pdf",caption=""){
  const form=new FormData();form.append("chat_id",String(chatId));if(caption)form.append("caption",String(caption).slice(0,1000));
  form.append("document",new Blob([bytes],{type:mimeType}),name);
  const res=await fetch("https://api.telegram.org/bot"+env.TELEGRAM_TOKEN+"/sendDocument",{method:"POST",body:form,redirect:"error",signal:AbortSignal.timeout(18000)});
  const j=await res.json().catch(()=>null);return !!(res.ok&&j&&j.ok);
}

async function sendDocument(env, chatId, name, content, caption) {
  const form = new FormData();
  form.append("chat_id", String(chatId));
  if (caption) form.append("caption", String(caption).slice(0, 1000));
  form.append("document", new Blob([content], { type: "text/plain; charset=utf-8" }), name);
  const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_TOKEN}/sendDocument`, { method: "POST", body: form });
  const j = await res.json().catch(() => null);
  return !!(j && j.ok);
}

async function toolSendFile(env, chatId, t, sentFiles) {
  const name = String(t.name || "file.txt").trim().replace(/[\/:*?"<>|\r\n]+/g, "_").slice(0, 80) || "file.txt";
  const code = typeof t.code === "string" ? t.code.replace(/^\r?\n/, "").replace(/\s+$/, "") + "\n" : "";
  if (!code.trim()) return "محتوای فایل پیدا نشد؛ کد کامل باید داخل بلوک ``` بعد از خط ابزار باشد. دوباره بفرست.";
  if (code.length > MAX_SEND_BYTES) return "فایل خیلی بزرگ است.";
  let body = code;
  if (t.part) {
    // فایل بزرگ در چند بخش: تا آخرین بخش (final) در دیتابیس جمع می‌شود
    const key = "draft:" + name;
    const part = parseInt(t.part, 10) || 1;
    const prev = part === 1 ? "" : ((await getSetting(env, key)) || "");
    body = prev + code;
    if (body.length > 100000) return "فایل بیش از حد بزرگ است (حداکثر ۱۰۰ هزار کاراکتر در حالت چندبخشی).";
    const isFinal = t.final === true || t.final === "true";
    if (!isFinal) {
      await setSetting(env, key, body);
      return `بخش ${part} ذخیره شد (تا اینجا ${body.length} کاراکتر). بخش بعدی را با "part":${part + 1} بفرست و در آخرین بخش "final":true بگذار.`;
    }
    await env.DB.prepare("DELETE FROM settings WHERE key = ?").bind(key).run();
  }
  const ok = await sendDocument(env, chatId, name, body, t.caption).catch(() => false);
  if (!ok) return "ارسال فایل در تلگرام ناموفق بود.";
  sentFiles.push(body.trim());
  return `فایل «${name}» (${body.length} کاراکتر) برای کاربر ارسال شد. حالا فقط یک توضیح کوتاه بده و کد را در چت تکرار نکن.`;
}

const LANG_EXT = {
  js: "js", javascript: "js", mjs: "js", ts: "ts", typescript: "ts", jsx: "jsx", tsx: "tsx",
  py: "py", python: "py", html: "html", css: "css", json: "json", yaml: "yml", yml: "yml",
  bash: "sh", sh: "sh", shell: "sh", sql: "sql", md: "md", markdown: "md", xml: "xml", csv: "csv",
  toml: "toml", java: "java", c: "c", cpp: "cpp", go: "go", rust: "rs", rs: "rs", php: "php", ruby: "rb", rb: "rb"
};

// شبکه‌ی اطمینان: اگر مدل با وجود قانون، کد بلند را توی متن چت گذاشت، آن را به فایل تبدیل می‌کنیم
async function autoFileize(env, chatId, reply, sentFiles) {
  if (!reply.includes("```")) return reply;
  const blocks = [...reply.matchAll(/```([\w+#.-]*)[ \t]*\r?\n([\s\S]*?)```/g)];
  let out = reply, n = 0;
  for (const m of blocks) {
    const body = m[2].replace(/\s+$/, "");
    const lines = body.split("\n").length;
    if (lines < 25 && body.length < 1500) continue;      // قطعه‌ی کوتاه می‌ماند
    if (n >= 3) break;
    const norm = body.trim();
    if (sentFiles.includes(norm)) {
      out = out.replace(m[0], "📎 (این کد قبلاً به‌صورت فایل فرستاده شد)");
      continue;
    }
    const ext = LANG_EXT[(m[1] || "").toLowerCase()] || "txt";
    const name = ext === "html" && n === 0 ? "index.html" : `code-${n + 1}.${ext}`;
    const ok = await sendDocument(env, chatId, name, body + "\n").catch(() => false);
    if (ok) {
      sentFiles.push(norm);
      n++;
      out = out.replace(m[0], `📎 (کد به‌صورت فایل «${name}» فرستاده شد)`);
    }
  }
  return out;
}


// ==================== خواندن تکه‌ای و ویرایش فایل‌های بزرگ ====================

function parseEditBlocks(seg) {
  const out = [];
  const re = /<<<<<<<[ \t]*FIND[ \t]*\r?\n([\s\S]*?)\r?\n=======[ \t]*\r?\n([\s\S]*?)\r?\n?>>>>>>>[ \t]*REPLACE/g;
  for (const m of seg.matchAll(re)) out.push({ find: m[1], replace: m[2] });
  return out;
}

// فایل از تلگرام دوباره دانلود می‌شود (به جای ذخیره‌ی حجیم در دیتابیس)
async function loadLastFile(env,suffix="") {
  let ref = null;
  try { ref = JSON.parse((await getSetting(env, "file_ref"+suffix)) || "null"); } catch {}
  if (!ref || Date.now() - ref.ts > 24 * 3600000) return { error: "فایلی در دسترس نیست؛ از کاربر بخواه دوباره بفرستد." };

  const download=await telegramBytes(env,ref.file_id,MAX_FILE_BYTES,BIG_MSG);
  if(download.error)return download;
  const {buf}=download;
  const r = await extractText(ref.name, ref.mime || "", buf,env);
  if (r.error) return r;
  return { name: ref.name, text: String(r.text), editable: !/\.(docx|pptx|xlsx)$/i.test(ref.name) };
}

async function toolReadFile(env, t,suffix="") {
  const f = await loadLastFile(env,suffix);
  if (f.error) return f.error;
  const text = f.text, total = text.length;

  if (typeof t.find === "string" && t.find) {
    const hits = [];
    let pos = 0;
    while (hits.length < 3) {
      const i = text.indexOf(t.find, pos);
      if (i < 0) break;
      hits.push(`[offset ${i}]\n${text.slice(Math.max(0, i - 300), i + t.find.length + 500)}`);
      pos = i + t.find.length;
    }
    return hits.length
      ? `فایل «${f.name}» (${total} کاراکتر) — ${hits.length} نتیجه برای «${t.find}»:\n\n${hits.join("\n\n---\n\n")}`
      : `«${t.find}» در فایل پیدا نشد.`;
  }

  const offset = Math.max(0, parseInt(t.offset, 10) || 0);
  const length = Math.min(15000, Math.max(1000, parseInt(t.length, 10) || 15000));
  if (offset >= total) return `فایل فقط ${total} کاراکتر دارد.`;
  const chunk = text.slice(offset, offset + length);
  const end = offset + chunk.length;
  return `[فایل «${f.name}»: کاراکتر ${offset} تا ${end} از ${total}${end < total ? ` — ادامه: read_file با offset=${end}` : " — پایان فایل"}]\n${chunk}`;
}

async function toolEditFile(env, chatId, t, sentFiles,suffix="") {
  const f = await loadLastFile(env,suffix);
  if (f.error) return f.error;
  if (!f.editable) return "ویرایش فقط برای فایل‌های متنی/کد ممکن است (نه docx/pptx/xlsx).";
  const edits = Array.isArray(t.edits) ? t.edits : [];
  if (!edits.length) return "هیچ ویرایشی پیدا نشد؛ بلوک‌های FIND/REPLACE را بعد از خط ابزار بنویس.";
  if (edits.length > 30) return "حداکثر ۳۰ ویرایش در هر بار.";

  let text = f.text;
  for (let i = 0; i < edits.length; i++) {
    const find = edits[i] && edits[i].find;
    const replace = edits[i] && typeof edits[i].replace === "string" ? edits[i].replace : "";
    if (typeof find !== "string" || !find) return `ویرایش ${i + 1}: بخش FIND خالی است. هیچ تغییری اعمال نشد.`;
    const count = text.split(find).length - 1;
    if (count === 0) return `ویرایش ${i + 1} ناموفق: متن FIND در فایل پیدا نشد (باید دقیقاً مثل فایل باشد؛ با read_file و find بررسی کن). هیچ تغییری اعمال نشد.`;
    if (count > 1) return `ویرایش ${i + 1}: متن FIND ${count} بار در فایل هست؛ خط‌های بیشتری از اطرافش بگذار تا یکتا شود. هیچ تغییری اعمال نشد.`;
    text = text.replace(find, () => replace);
  }

  const name = String(t.name || `edited-${f.name}`).trim().replace(/[\/:*?"<>|\r\n]+/g, "_").slice(0, 80) || "edited.txt";
  const ok = await sendDocument(env, chatId, name, text, t.caption).catch(() => false);
  if (!ok) return "ارسال فایل ویرایش‌شده در تلگرام ناموفق بود.";
  sentFiles.push(text.trim().slice(0, 5000));
  return `${edits.length} ویرایش اعمال شد و فایل کامل «${name}» (${text.length} کاراکتر) برای کاربر ارسال شد. حالا فقط یک توضیح کوتاه از تغییرها بده و کد را تکرار نکن.`;
}
async function telegramBytes(env,fileId,limit,oversize){
  const issue={error:"دریافت فایل از تلگرام کامل نشد. دوباره تلاش کن."};
  if(!fileId||typeof fileId!=="string")return issue;
  try{
    const info=await (await tg(env,"getFile",{file_id:fileId})).json();
    const path=info?.result?.file_path;
    if(!info?.ok||typeof path!=="string"||!/^([A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+$/.test(path)||path.split("/").some(p=>p==="."||p===".."))return issue;
    if(Number(info.result.file_size)>limit)return {error:oversize};
    const res=await fetch("https://api.telegram.org/file/bot"+env.TELEGRAM_TOKEN+"/"+path,{redirect:"manual",signal:AbortSignal.timeout(12000)});
    if(!res.ok)return issue;
    return {buf:await readBoundedBytes(res,limit),path};
  }catch(e){return e?.message==="body too large"?{error:oversize}:issue}
}
