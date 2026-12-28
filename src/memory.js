// ==================== حافظه هوشمند ====================
const RECALL_MODEL="@cf/baai/bge-m3";
const RECALL_DIM=1024;
const RECALL_ARCHIVE_LIMIT=1200;
const RECALL_INDEX_BATCH=8;
const RECALL_HISTORY_BUDGET=3200;
const RECALL_STOP=new Set("و یا را رو به از در با برای که این آن اون من تو شما او ما آن‌ها هست است بود باشد می شود می‌شود شد کن کنم کنی بده بگو چه چی چیه چرا چطور چجوری درباره مورد داشته دارم داری لطفا لطفاً یک یه هم میخوام می‌خوام چگونه the a an to of in on is are it i you me my for and what how please tell show".split(/\s+/));
function normalizeRecall(value){
  return String(value||"").normalize("NFKC").toLowerCase()
    .replace(/[يى]/gu,"ی").replace(/ك/gu,"ک").replace(/[ۀة]/gu,"ه")
    .replace(/[\u064B-\u065F\u0670\u0640]/gu,"")
    .replace(/[\u200c\u200d]/gu," ").replace(/[۰-۹]/gu,c=>String("۰۱۲۳۴۵۶۷۸۹".indexOf(c))).replace(/[٠-٩]/gu,c=>String("٠١٢٣٤٥٦٧٨٩".indexOf(c)))
    .replace(/[^\p{L}\p{N}]+/gu," ").trim();
}
function recallTokens(value){return [...new Set(normalizeRecall(value).split(/\s+/).filter(w=>w.length>=2&&!RECALL_STOP.has(w)))].slice(0,64);}
function redactRecall(value){
  return String(value||"").replace(/-----BEGIN [^-]+-----[\s\S]*?-----END [^-]+-----/g,"[کلید حذف شد]")
    .replace(/\b(?:sk-[\w-]{12,}|sk_[\w-]{12,}|gh[pousr]_[A-Za-z0-9]{15,}|github_pat_[A-Za-z0-9_]{15,}|gsk_[A-Za-z0-9]{12,}|[0-9]{6,12}:[A-Za-z0-9_-]{25,})\b/gi,"[کلید حذف شد]")
    .replace(/\b(?:bearer\s+)[A-Za-z0-9._~+/-]{12,}/gi,"Bearer [حذف شد]")
    .replace(/(?:api[_ -]?key|token|password|secret|رمز عبور|توکن|کلید API)\s*[:=]\s*["']?[^\s"']{8,}/gi,"[اطلاعات محرمانه حذف شد]");
}
function cleanRecallText(content,role="",max=720){
  if(role&&!["user","assistant"].includes(role))return "";
  let raw=String(content||"");
  if(role==="assistant"&&raw.startsWith("(گزارش داخلی)"))return "";
  if(raw.startsWith("[سیستم]")||raw.startsWith(TOOL_MARK))return "";
  raw=raw.split(LEARN_MARK)[0].replace(/<think>[\s\S]*?<\/think>/gi,"").replace(/\s+/g," ").trim();
  raw=redactRecall(raw);
  if(raw.length<=max)return raw;
  // Extractive digest: preserve beginning and conclusion, not invented facts.
  const head=Math.floor((max-4)*.65),tail=max-4-head;
  return raw.slice(0,head)+" … "+raw.slice(-tail);
}
function recallFingerprint(value){
  // Non-security cache revision; both hash and source length guard against stale vectors.
  let a=2166136261,b=5381;
  for(let i=0;i<value.length;i++){const n=value.charCodeAt(i);a=Math.imul(a^n,16777619);b=Math.imul(b,33)^n}
  return value.length+":"+(a>>>0).toString(16)+":"+(b>>>0).toString(16);
}
function recallCategory(value,requested=""){
  const valid=["profile","preference","project","goal","experience","general"];
  if(valid.includes(requested)&&requested!=="general")return requested;
  const t=normalizeRecall(value);
  if(/ترجیح|علاقه|دوست دار|از این به بعد|زبان پاسخ|preference|prefer/.test(t))return "preference";
  if(/پروژه|گیتهاب|گیت هاب|کلودفلر|trendify|github|cloudflare|repository|project/.test(t))return "project";
  if(/هدف|برنامه ریزی|قصد دار|موعد|deadline|goal/.test(t))return "goal";
  if(/یاد گرفت|تجربه|قبلا|اشتباه|موفق شد|experience/.test(t))return "experience";
  if(/نام من|ساکن|شغل|متولد|من اهل|منطقه زمانی|my name|i live/.test(t))return "profile";
  return "general";
}
function packRecallVector(vector){
  if(!Array.isArray(vector)||vector.length!==RECALL_DIM||!vector.every(Number.isFinite))return "";
  let max=0;for(const n of vector)max=Math.max(max,Math.abs(n));
  if(!max)return "";
  const bytes=new Uint8Array(RECALL_DIM);
  for(let i=0;i<RECALL_DIM;i++)bytes[i]=128+Math.max(-127,Math.min(127,Math.round(127*vector[i]/max)));
  return toB64(bytes);
}
function recallCosine(a,b){
  try{
    const v=atob(a),w=atob(b);if(v.length!==RECALL_DIM||w.length!==RECALL_DIM)return 0;
    let dot=0,x2=0,y2=0;for(let i=0;i<RECALL_DIM;i++){const x=v.charCodeAt(i)-128,y=w.charCodeAt(i)-128;dot+=x*y;x2+=x*x;y2+=y*y}
    return x2&&y2?dot/Math.sqrt(x2*y2):0;
  }catch{return 0}
}
async function withDeadline(promise,ms){
  let timer;
  try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error("deadline")),ms)})])}
  finally{if(timer)clearTimeout(timer)}
}
async function recallSemanticAllowed(env){
  return (await getSetting(env,"semantic_memory_consent").catch(()=>null))==="1";
}
async function recallEmbeddings(env,texts,ms=2300){
  if(!env.AI||typeof env.AI.run!=="function"||!texts.length||!await recallSemanticAllowed(env))return [];
  try{
    await reserveCost(env,'embeddings');
    const result=await withDeadline(env.AI.run(RECALL_MODEL,{text:texts}),ms);
    const vectors=result?.data??result?.result?.data;
    if(!Array.isArray(vectors)||vectors.length!==texts.length||!await recallSemanticAllowed(env))return [];
    return vectors.map(packRecallVector);
  }catch{return []}
}
function lexicalRecall(query,record,terms=recallTokens(query)){
  if(!terms.length)return 0;
  const body=normalizeRecall(record.content+" "+(record.category||"")),words=new Set(recallTokens(body));
  let score=0;for(const term of terms){
    if(words.has(term))score+=1;
    else if(term.length>=4&&body.includes(term))score+=.6;
    else if(term.length>=5&&[...words].some(w=>w.length>=4&&(w.startsWith(term.slice(0,-1))||term.startsWith(w))))score+=.35;
  }
  const q=normalizeRecall(query);
  return Math.min(1,score/Math.max(1,Math.min(terms.length,4))+(q.length>=5&&body.includes(q)?.25:0));
}
async function recallCandidates(env,chatId,{saved=true,history=true,includeRecent=false}={}){
  const groups=await Promise.all([
    saved?env.DB.prepare("SELECT m.id,m.content,m.category,m.created_at,v.fingerprint,v.vector FROM memories m LEFT JOIN memory_vectors v ON v.kind='memory' AND v.ref_id=m.id AND v.model=? WHERE NOT EXISTS(SELECT 1 FROM fact_meta p WHERE p.id=m.id AND p.expires<=?) ORDER BY m.id DESC LIMIT ?").bind(RECALL_MODEL,Date.now(),MAX_MEMORIES).all():{results:[]},
    history?env.DB.prepare("SELECT m.id,m.role,m.content,m.created_at,v.fingerprint,v.vector FROM messages m LEFT JOIN memory_vectors v ON v.kind='message' AND v.ref_id=m.id AND v.model=? WHERE m.chat_id=? AND m.id NOT IN (SELECT id FROM messages WHERE chat_id=? ORDER BY id DESC LIMIT ?) ORDER BY m.id DESC LIMIT ?").bind(RECALL_MODEL,chatId,chatId,includeRecent?0:HISTORY_LIMIT,KEEP_MESSAGES).all():{results:[]},
    history?env.DB.prepare("SELECT a.source_id AS id,a.role,a.excerpt AS content,a.created_at,v.fingerprint,v.vector FROM memory_archive a LEFT JOIN memory_vectors v ON v.kind='archive' AND v.ref_id=a.source_id AND v.model=? WHERE a.chat_id=? ORDER BY a.source_id DESC LIMIT ?").bind(RECALL_MODEL,chatId,RECALL_ARCHIVE_LIMIT).all():{results:[]}
  ]);
  const kinds=["memory","message","archive"],items=[];
  for(let g=0;g<groups.length;g++)for(const row of groups[g].results||[]){
    const content=cleanRecallText(row.content,row.role,kinds[g]==="memory"?300:720);
    if(!content)continue;
    const fingerprint=recallFingerprint(content);
    items.push({...row,content,kind:kinds[g],fingerprint,vector:row.fingerprint===fingerprint?row.vector||"":""});
  }
  return items;
}
async function cacheRecallVectors(env,items,vectors){
  const writes=[];
  for(let i=0;i<items.length;i++){
    const x=items[i],vector=vectors[i];if(!vector)continue;
    // Do not cache an entry after its source was deleted by /reset, restore or /forget.
    const table=x.kind==="memory"?"memories":x.kind==="message"?"messages":"memory_archive";
    const id=x.kind==="archive"?"source_id":"id";
    writes.push(env.DB.prepare("INSERT INTO memory_vectors(kind,ref_id,model,fingerprint,vector,created_at) SELECT ?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM "+table+" WHERE "+id+"=?) AND EXISTS(SELECT 1 FROM settings WHERE key='semantic_memory_consent' AND value='1') ON CONFLICT(kind,ref_id) DO UPDATE SET model=excluded.model,fingerprint=excluded.fingerprint,vector=excluded.vector,created_at=excluded.created_at").bind(x.kind,x.id,RECALL_MODEL,x.fingerprint,vector,Date.now(),x.id));
    x.vector=vector;
  }
  if(writes.length)await env.DB.batch(writes).catch(()=>{});
}
async function refreshRecallIndex(env,chatId){
  if(!env.AI||typeof env.AI.run!=="function"||!chatId||!await recallSemanticAllowed(env))return 0;
  const groups=await Promise.all([
    env.DB.prepare("SELECT m.id,m.content,m.category,m.created_at FROM memories m LEFT JOIN memory_vectors v ON v.kind='memory' AND v.ref_id=m.id AND v.model=? WHERE v.ref_id IS NULL ORDER BY m.id DESC LIMIT ?").bind(RECALL_MODEL,RECALL_INDEX_BATCH).all(),
    env.DB.prepare("SELECT m.id,m.role,m.content,m.created_at FROM messages m LEFT JOIN memory_vectors v ON v.kind='message' AND v.ref_id=m.id AND v.model=? WHERE m.chat_id=? AND v.ref_id IS NULL AND m.content NOT LIKE '(گزارش داخلی)%' AND m.content NOT LIKE '[سیستم]%' AND m.id NOT IN (SELECT id FROM messages WHERE chat_id=? ORDER BY id DESC LIMIT ?) ORDER BY m.id DESC LIMIT ?").bind(RECALL_MODEL,chatId,chatId,HISTORY_LIMIT,RECALL_INDEX_BATCH*3).all(),
    env.DB.prepare("SELECT a.source_id AS id,a.role,a.excerpt AS content,a.created_at FROM memory_archive a LEFT JOIN memory_vectors v ON v.kind='archive' AND v.ref_id=a.source_id AND v.model=? WHERE a.chat_id=? AND v.ref_id IS NULL ORDER BY a.source_id DESC LIMIT ?").bind(RECALL_MODEL,chatId,RECALL_INDEX_BATCH).all()
  ]);
  const items=[],kinds=["memory","message","archive"];
  for(let g=0;g<groups.length;g++)for(const row of groups[g].results||[]){
    const content=cleanRecallText(row.content,row.role,g===0?300:720);
    if(content)items.push({...row,kind:kinds[g],content,fingerprint:recallFingerprint(content)});
  }
  const batch=items.slice(0,RECALL_INDEX_BATCH);
  if(!batch.length)return 0;
  const vectors=await recallEmbeddings(env,batch.map(x=>x.content),8000);
  await cacheRecallVectors(env,batch,vectors);return vectors.filter(Boolean).length;
}
async function retrieveRecall(env,chatId,query,opts={}){
  const items=await recallCandidates(env,chatId,opts);
  const terms=recallTokens(query);
  for(const x of items)x.lex=lexicalRecall(query,x,terms);
  // Priority is relevance, not merely recency; new facts enter the index lazily.
  const missing=items.filter(x=>!x.vector).sort((a,b)=>b.lex-a.lex||Number(b.kind==="memory")-Number(a.kind==="memory")||b.created_at-a.created_at).slice(0,RECALL_INDEX_BATCH);
  let qv="";
  if(terms.length&&items.length&&String(query).trim()){
    const vectors=await recallEmbeddings(env,[redactRecall(String(query).slice(0,700)),...missing.map(x=>x.content)],opts.timeout_ms||2300);
    if(vectors.length){qv=vectors[0];await cacheRecallVectors(env,missing,vectors.slice(1))}
  }
  const ranked=items.map(x=>{
    const semantic=qv&&x.vector?Math.max(0,recallCosine(qv,x.vector)):0;
    const recency=Math.max(0,1-(Date.now()-x.created_at)/(90*86400000));
    const relevant=x.lex>0||semantic>=.55;
    return {...x,semantic,relevant,score:x.lex*.57+semantic*.40+recency*.03};
  }).sort((a,b)=>b.score-a.score||b.created_at-a.created_at||b.id-a.id);
  const memories=ranked.filter(x=>x.kind==="memory"&&x.relevant).slice(0,10);
  // A small profile/preferences baseline maintains personal continuity for short queries.
  const saved=ranked.filter(x=>x.kind==="memory");
  for(const x of saved.filter(x=>["profile","preference"].includes(x.category&&x.category!=="general"?x.category:recallCategory(x.content))).slice(0,3)){
    if(!memories.some(m=>m.id===x.id)&&memories.length<12)memories.push(x);
  }
  if(saved.length<=5)for(const x of saved)if(!memories.some(m=>m.id===x.id)&&memories.length<12)memories.push(x);
  const excerpts=[];let used=0;
  for(const x of ranked.filter(x=>x.kind!=="memory"&&x.relevant)){
    if(excerpts.length>=6||used+x.content.length>RECALL_HISTORY_BUDGET)continue;
    if(excerpts.some(y=>normalizeRecall(y.content)===normalizeRecall(x.content)))continue;
    excerpts.push(x);used+=x.content.length;
  }
  return {memories,excerpts,ranked:ranked.filter(x=>x.relevant),semantic:!!qv};
}
async function archiveOldMessages(env,chatId){
  // Archive bounded extracts before pruning; the move is atomic in a D1 batch.
  const rows=(await env.DB.prepare("SELECT id,role,content,created_at FROM messages WHERE chat_id=? AND id NOT IN (SELECT id FROM messages WHERE chat_id=? ORDER BY id DESC LIMIT ?) ORDER BY id LIMIT 40").bind(chatId,chatId,KEEP_MESSAGES).all()).results||[];
  if(!rows.length)return 0;
  const writes=[];
  for(const row of rows){
    const excerpt=cleanRecallText(row.content,row.role,720);
    if(excerpt){
      writes.push(env.DB.prepare("INSERT OR IGNORE INTO memory_archive(source_id,chat_id,role,excerpt,created_at) SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM messages WHERE id=? AND chat_id=?)").bind(row.id,chatId,row.role,excerpt,row.created_at,row.id,chatId));
      writes.push(env.DB.prepare("INSERT OR IGNORE INTO memory_vectors(kind,ref_id,model,fingerprint,vector,created_at) SELECT 'archive',ref_id,model,fingerprint,vector,created_at FROM memory_vectors WHERE kind='message' AND ref_id=? AND fingerprint=? AND EXISTS(SELECT 1 FROM memory_archive WHERE source_id=?)").bind(row.id,recallFingerprint(excerpt),row.id));
    }
  }
  writes.push(env.DB.prepare("DELETE FROM messages WHERE chat_id=? AND id<=?").bind(chatId,rows[rows.length-1].id));
  writes.push(env.DB.prepare("DELETE FROM memory_archive WHERE chat_id=? AND source_id NOT IN (SELECT source_id FROM memory_archive WHERE chat_id=? ORDER BY source_id DESC LIMIT ?)").bind(chatId,chatId,RECALL_ARCHIVE_LIMIT));
  await env.DB.batch(writes);
  return rows.length;
}
function recallDisplayItem(x){return {id:x.id,kind:x.kind,role:x.role||"",category:x.category||"",content:x.content,created_at:x.created_at}}
async function recallStats(env,chatId){
  const counts=await env.DB.prepare("SELECT (SELECT COUNT(*) FROM memories) AS facts,(SELECT COUNT(*) FROM memory_archive WHERE chat_id=?) AS archives,(SELECT COUNT(*) FROM memory_vectors) AS indexed,(SELECT COUNT(*) FROM messages WHERE chat_id=?) AS messages").bind(chatId,chatId).first();
  return {...counts,semanticEnabled:await recallSemanticAllowed(env)};
}
