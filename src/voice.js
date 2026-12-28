// ==================== پیام صوتی فارسی ====================
const VOICE_STT_MODEL="@cf/openai/whisper-large-v3-turbo";
const VOICE_MAX_BYTES=5000000, VOICE_MAX_SECONDS=180, VOICE_REPLY_LIMIT=1800;
const VOICE_DEFAULT_ID="JBFqnCBsd6RMkjVDRZzb";
const VOICE_AZURE_NAMES=["fa-IR-FaridNeural","fa-IR-DilaraNeural"];
function voiceProvider(value){return ["none","azure","elevenlabs"].includes(value)?value:"none"}
function normalizeVoiceConfig(raw={}){
  return {
    provider:voiceProvider(raw.provider),enabled:raw.enabled!==false,language:raw.language==="auto"?"auto":"fa",
    azureRegion:/^[a-z0-9]{2,30}$/.test(String(raw.azureRegion||""))?String(raw.azureRegion):"",
    azureVoice:VOICE_AZURE_NAMES.includes(raw.azureVoice)?raw.azureVoice:VOICE_AZURE_NAMES[0],
    elevenVoice:/^[A-Za-z0-9_-]{8,80}$/.test(String(raw.elevenVoice||""))?String(raw.elevenVoice):VOICE_DEFAULT_ID
  };
}
async function getVoiceConfig(env){
  let stored={};try{stored=JSON.parse(await getSetting(env,"voice_config")||"{}")||{}}catch{}
  const cfg=normalizeVoiceConfig({...stored,azureRegion:stored.azureRegion||env.AZURE_SPEECH_REGION||"",provider:stored.provider??(env.AZURE_SPEECH_KEY?"azure":env.ELEVENLABS_API_KEY?"elevenlabs":"none")});
  const [azure,eleven]=await Promise.all(["voice_azure_key","voice_eleven_key"].map(id=>getSetting(env,id).catch(()=>null)));
  const azureKey=azure?await decryptSecret(env,azure).catch(()=>env.AZURE_SPEECH_KEY||""):env.AZURE_SPEECH_KEY||"";
  const elevenKey=eleven?await decryptSecret(env,eleven).catch(()=>env.ELEVENLABS_API_KEY||""):env.ELEVENLABS_API_KEY||"";
  return {...cfg,azureKey,elevenKey,azureVault:!!azure,elevenVault:!!eleven,
    ready:cfg.provider==="azure"?!!(azureKey&&cfg.azureRegion):cfg.provider==="elevenlabs"?!!elevenKey:false,
    sttReady:!!(env.AI&&typeof env.AI.run==="function")};
}
function publicVoice(cfg){const {azureKey,elevenKey,...info}=cfg;return {...info,azureConfigured:!!azureKey,elevenConfigured:!!elevenKey,maxSeconds:VOICE_MAX_SECONDS,maxBytes:VOICE_MAX_BYTES,maxReplyChars:VOICE_REPLY_LIMIT}}
async function updateVoiceConfig(env,b){
  if(!b||typeof b!=="object"||Array.isArray(b))throw Error("تنظیمات نامعتبر");
  const current=await getVoiceConfig(env);
  if(b.provider!==undefined&&!["none","azure","elevenlabs"].includes(b.provider))throw Error("ارائه‌دهنده صوتی نامعتبر است");
  if(b.azureRegion!==undefined&&b.azureRegion!==""&&!/^[a-z0-9]{2,30}$/.test(String(b.azureRegion)))throw Error("Region نامعتبر است");
  if(b.azureVoice!==undefined&&!VOICE_AZURE_NAMES.includes(b.azureVoice))throw Error("صدای Azure نامعتبر است");
  if(b.elevenVoice!==undefined&&!/^[A-Za-z0-9_-]{8,80}$/.test(String(b.elevenVoice)))throw Error("شناسه صدا نامعتبر است");
  if(b.language!==undefined&&!["fa","auto"].includes(b.language))throw Error("زبان نامعتبر است");
  if(b.enabled!==undefined&&typeof b.enabled!=="boolean")throw Error("وضعیت نامعتبر است");
  const cfg=normalizeVoiceConfig({...current,...Object.fromEntries(["provider","enabled","language","azureRegion","azureVoice","elevenVoice"].filter(k=>b[k]!==undefined).map(k=>[k,b[k]]))});
  const statements=[];
  for(const [name,setting,clear] of [["azureKey","voice_azure_key","clearAzureKey"],["elevenKey","voice_eleven_key","clearElevenKey"]]){
    if(b[clear]===true)statements.push(env.DB.prepare("DELETE FROM settings WHERE key=?").bind(setting));
    else if(b[name]!==undefined){
      const key=typeof b[name]==="string"?b[name].trim():"";
      if(key.length>4096)throw Error("کلید بیش از حد طولانی است");
      if(key){
        if(!env.VAULT_KEY)throw Error("VAULT_KEY برای رمزنگاری لازم است");
        statements.push(env.DB.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(setting,await encryptSecret(env,key)));
      }
    }
  }
  statements.push(env.DB.prepare("INSERT INTO settings(key,value) VALUES('voice_config',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(JSON.stringify(cfg)));
  await env.DB.batch(statements);
  return publicVoice(await getVoiceConfig(env));
}
async function readBoundedBytes(res,limit=VOICE_MAX_BYTES){
  const declared=Number(res.headers.get("content-length")||0);
  if(declared>limit)throw Error("body too large");
  if(!res.body)throw Error("body missing");
  const reader=res.body.getReader(),chunks=[];let length=0;
  try{for(;;){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>limit)throw Error("body too large");chunks.push(value)}}
  finally{await reader.cancel().catch(()=>{});reader.releaseLock()}
  if(!length)throw Error("body missing");
  const bytes=new Uint8Array(length);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length}
  return bytes;
}
function audioSignature(bytes){
  // Recognize common Telegram audio containers rather than passing arbitrary files.
  const a=bytes;
  if(a.length<4)return "";
  if(a[0]===79&&a[1]===103&&a[2]===103&&a[3]===83)return "ogg";
  if((a[0]===73&&a[1]===68&&a[2]===51)||(a[0]===255&&(a[1]&224)===224))return "mp3";
  if(a.length>=12&&a[0]===82&&a[1]===73&&a[2]===70&&a[3]===70&&a[8]===87&&a[9]===65&&a[10]===86&&a[11]===69)return "wav";
  if(a.length>=12&&a[4]===102&&a[5]===116&&a[6]===121&&a[7]===112)return "mp4";
  if(a[0]===0x1a&&a[1]===0x45&&a[2]===0xdf&&a[3]===0xa3)return "webm";
  return "";
}
function encodeAudio(bytes){
  let binary="";
  for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(binary);
}
async function transcribeTelegramVoice(env,msg,cfg){
  const media=msg.voice||msg.audio;
  const duration=Number(media?.duration||0),size=Number(media?.file_size||0);
  if(!cfg.sttReady)return {error:"تبدیل صوت به متن به اتصال Workers AI نیاز دارد."};
  if(!media||typeof media.file_id!=="string"||!media.file_id||media.file_id.length>512)return {error:"پیام صوتی معتبر نیست."};
  if(!Number.isFinite(duration)||duration<=0||duration>VOICE_MAX_SECONDS||!Number.isFinite(size)||size>VOICE_MAX_BYTES)return {error:"حداکثر مدت صوت ۳ دقیقه و حجم آن ۵ مگابایت است. لطفاً صوت را کوتاه‌تر کن."};
  let bytes;
  try{
    const info=await (await tg(env,"getFile",{file_id:media.file_id})).json();
    const path=info?.result?.file_path;
    if(!info?.ok||typeof path!=="string"||!/^([A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+$/.test(path)||path.split("/").some(x=>x==="."||x==="..")||Number(info.result.file_size||0)>VOICE_MAX_BYTES)throw Error("invalid file");
    const ctl=new AbortController(),timer=setTimeout(()=>ctl.abort("file timeout"),10000);
    try{
      const res=await fetch("https://api.telegram.org/file/bot"+env.TELEGRAM_TOKEN+"/"+path,{signal:ctl.signal,redirect:"manual"});
      if(!res.ok)throw Error("download failed");
      bytes=await readBoundedBytes(res);
    }finally{clearTimeout(timer)}
    if(!audioSignature(bytes))return {error:"قالب صوت پشتیبانی نمی‌شود. پیام صوتی تلگرام یا MP3/M4A/WAV ارسال کن."};
  }catch{return {error:"دریافت پیام صوتی ناموفق بود. دوباره ارسال کن."}}
  try{
    try{await reserveCost(env,"speech")}catch(e){return {error:e.message}}
    const result=await withDeadline(env.AI.run(VOICE_STT_MODEL,{audio:encodeAudio(bytes),task:"transcribe",...(cfg.language==="fa"?{language:"fa"}:{}),vad_filter:true}),25000);
    const text=String(result?.text??result?.result?.text??"").trim().slice(0,6000);
    if(!text)return {error:"گفتاری در فایل تشخیص داده نشد. لطفاً واضح‌تر دوباره ضبط کن."};
    return {text};
  }catch{return {error:"پردازش صوت در Workers AI ناموفق بود. پیام را کوتاه‌تر کن یا متن بفرست."}}
}
function voicePlainText(text){
  // Speak only the final response; omit code blocks, model metadata, URLs and secrets.
  return redactRecall(String(text||"").split(LEARN_MARK)[0].replace(/```[\s\S]*?(?:```|$)/g," [کد در پاسخ متنی آمده است] ")
    .replace(/https?:\/\/[^\s)>]+/gi,"[پیوند]").replace(/\[([^\]]+)\]\([^)]*\)/g,"$1")
    .replace(/[*_#`~]+/g,"").replace(/[^\p{L}\p{N}\p{P}\p{Z}\n]/gu," ").replace(/\s+/g," ").trim()).slice(0,VOICE_REPLY_LIMIT);
}
function xmlSpeech(s){return s.replace(/[<>&'"]/g,ch=>({"<":"&lt;",">":"&gt;","&":"&amp;","'":"&apos;",'"':"&quot;"}[ch]))}
async function synthesizeVoice(cfg,text,env={}){
  const spoken=voicePlainText(text);
  if(!cfg.ready||!spoken)return {ok:false,error:"سرویس صدای فارسی تنظیم نشده یا پاسخ متنی خالی است."};
  let url,headers,body;
  if(cfg.provider==="azure"){
    if(!/^[a-z0-9]{2,30}$/.test(cfg.azureRegion)||!VOICE_AZURE_NAMES.includes(cfg.azureVoice))return {ok:false,error:"تنظیمات Azure نامعتبر است."};
    url="https://"+cfg.azureRegion+".tts.speech.microsoft.com/cognitiveservices/v1";
    headers={"Ocp-Apim-Subscription-Key":cfg.azureKey,"Content-Type":"application/ssml+xml","X-Microsoft-OutputFormat":"audio-24khz-48kbitrate-mono-mp3","User-Agent":"Trendify"};
    body='<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="fa-IR"><voice name="'+cfg.azureVoice+'">'+xmlSpeech(spoken)+'</voice></speak>';
  }else if(cfg.provider==="elevenlabs"){
    if(!/^[A-Za-z0-9_-]{8,80}$/.test(cfg.elevenVoice))return {ok:false,error:"شناسه صدای ElevenLabs نامعتبر است."};
    url="https://api.elevenlabs.io/v1/text-to-speech/"+cfg.elevenVoice+"?output_format=mp3_44100_128";
    headers={"xi-api-key":cfg.elevenKey,"Content-Type":"application/json","Accept":"audio/mpeg"};
    body=JSON.stringify({text:spoken,model_id:"eleven_v3"});
  }else return {ok:false,error:"سرویس صدای فارسی انتخاب نشده است."};
  try{await reserveCost(env,'speech')}catch(e){return {ok:false,error:e.message}}
  const ctl=new AbortController(),timer=setTimeout(()=>ctl.abort("tts timeout"),14000);
  try{
    const res=await fetch(url,{method:"POST",headers,body,signal:ctl.signal,redirect:"manual"});
    if(!res.ok)return {ok:false,error:"HTTP "+res.status+": "+(res.status===401||res.status===403?"کلید یا دسترسی نامعتبر":res.status===429?"محدودیت سهمیه":"ساخت صدا ناموفق")};
    const bytes=await readBoundedBytes(res,VOICE_MAX_BYTES);
    if(audioSignature(bytes)!=="mp3")return {ok:false,error:"پاسخ صوتی معتبر دریافت نشد."};
    return {ok:true,bytes,truncated:String(text||"").length>VOICE_REPLY_LIMIT};
  }catch{return {ok:false,error:"اتصال سرویس صوتی ناموفق یا زمان درخواست تمام شد."}}
  finally{clearTimeout(timer)}
}
async function sendVoiceBytes(env,chatId,bytes){
  const form=new FormData();form.append("chat_id",String(chatId));form.append("voice",new Blob([bytes],{type:"audio/mpeg"}),"trendify.mp3");
  const ctl=new AbortController(),timer=setTimeout(()=>ctl.abort("sendVoice timeout"),8000);
  try{
    const res=await fetch("https://api.telegram.org/bot"+env.TELEGRAM_TOKEN+"/sendVoice",{method:"POST",body:form,signal:ctl.signal,redirect:"manual"});
    const data=await res.json().catch(()=>null);return res.ok&&data?.ok===true;
  }catch{return false}
  finally{clearTimeout(timer)}
}
async function respondWithVoice(env,chatId,plain,cfg){
  if(!cfg.enabled)return;
  if(!cfg.ready){
    const hintKey="voice_setup_hint:"+chatId;
    const last=Number(await getSetting(env,hintKey).catch(()=>null))||0;
    if(!last||Date.now()-last>86400000){
      await send(env,chatId,"🔊 دریافت صوت فعال است؛ برای پاسخ صوتی فارسی، سرویس صدا را در مینی‌اپ ← تنظیمات فعال کن.").catch(()=>{});
      await setSetting(env,hintKey,String(Date.now())).catch(()=>{});
    }
    return;
  }
  const result=await synthesizeVoice(cfg,plain,env);
  if(!result.ok||!await sendVoiceBytes(env,chatId,result.bytes)){
    await send(env,chatId,"🔊 پاسخ متنی ارسال شد، اما صدای فارسی آماده نشد: "+(result.error||"ارسال صوت به تلگرام ناموفق بود.")).catch(()=>{});
  }else if(result.truncated)await send(env,chatId,"نسخه صوتی کوتاه شده است؛ متن کامل در پیام قبلی است.").catch(()=>{});
}
async function handleVoiceCommand(env,chatId,arg){
  const cfg=await getVoiceConfig(env);
  if(arg==="on"||arg==="off"){
    await updateVoiceConfig(env,{enabled:arg==="on"});
    return send(env,chatId,arg==="on"?"پاسخ صوتی در پیام‌های صوتی فعال شد. اگر کلید تنظیم نشده، ابتدا از پنل سرویس صدا را وصل کن.":"پاسخ صوتی غیرفعال شد؛ پیام صوتی همچنان به متن تبدیل می‌شود.");
  }
  if(arg==="test"){
    if(!cfg.ready)return send(env,chatId,"ابتدا سرویس صدای فارسی را در تنظیمات مینی‌اپ متصل کن.");
    const result=await synthesizeVoice(cfg,"سلام! من ترندیفای هستم. بخش گفتگوی صوتی فارسی آماده است.",env);
    const sent=result.ok?await sendVoiceBytes(env,chatId,result.bytes):false;
    return send(env,chatId,sent?"✅ تست ارسال صوت موفق بود.":"❌ تست صوت ناموفق: "+(result.error||"ارسال به تلگرام ناموفق بود."));
  }
  return send(env,chatId,"🎙 وضعیت صوت فارسی\nتبدیل صوت به متن: "+(cfg.sttReady?"آماده":"تنظیم نشده")+"\nپاسخ صوتی: "+(cfg.ready&&cfg.enabled?"آماده":cfg.enabled?"نیازمند تنظیم سرویس":"غیرفعال")+"\nسرویس: "+cfg.provider+"\n/voice test · /voice on · /voice off");
}
