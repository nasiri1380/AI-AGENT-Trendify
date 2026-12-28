async function musicFromLibrary(env,q){
  const words=webTerms(q.replace(/آهنگ|موزیک|بفرست|ترانه|music|song|خودشو|دانلود|فایل/gi," "));
  const items=jobJSON(await getSetting(env,"audio_library"),[])||[];
  const matches=items.filter(x=>words.length&&words.every(w=>webNorm(x.name).includes(w)));
  if(matches.length===1){
    const r=await tg(env,"sendAudio",{chat_id:env.OWNER_ID,audio:matches[0].id});
    if(r.ok&&(await r.json()).ok)return {text:"♫ "+matches[0].name};
  }
  return {text:matches.length>1?"نام دقیق‌تر را بفرست\n"+matches.slice(0,8).map(x=>x.name).join("\n"):"در کتابخانه پیدا نشد. فایل صوتی خودت را با کپشن /saveaudio و نام بفرست. برای یافتن صفحه رسمی، «لینک آهنگ» و نامش را بنویس."};
}
async function imageStudio(env,chat,msg,prompt,edit){
  const source=[msg,msg.reply_to_message].find(x=>x?.photo||/^image\//.test(x?.document?.mime_type));
  if(!prompt||edit&&!source)return send(env,chat,edit?"عکس را با کپشن /edit و شرح تغییر بفرست یا روی عکس ریپلای کن.":"بعد از /image تصویر دلخواهت را توصیف کن.");
  try{
    const form=new FormData();
    if(edit){
      const img=await fetchTelegramImage(env,source);
      if(img.error)return send(env,chat,img.error);
      form.append("input_image_0",new Blob([fromB64(img.b64)],{type:img.mime}),"reference."+img.mime.split("/")[1]);
    }
    const [width,height]=/افقی|16:9/.test(prompt)?[1536,864]:/عمودی|9:16/.test(prompt)?[864,1536]:[1024,1024];
    form.append("prompt",(edit?"Edit image 0. Preserve all details outside requested changes. ":"")+prompt.slice(0,1800));
    form.append("width",String(width));form.append("height",String(height));
    const body=new Response(form);
    try{await reserveCost(env,"images")}catch(e){return send(env,chat,e.message)}
    const out=await env.AI.run("@cf/black-forest-labs/flux-2-klein-9b",{multipart:{body:body.body,contentType:body.headers.get("content-type")}});
    const bytes=fromB64(out.image),png=[137,80,78,71,13,10,26,10].every((v,i)=>bytes[i]===v);
    const jpeg=bytes[0]===255&&bytes[1]===216&&bytes[2]===255,webp=String.fromCharCode(...bytes.slice(0,4),...bytes.slice(8,12))==="RIFFWEBP";
    if(bytes.length>12000000||!png&&!jpeg&&!webp)throw Error();
    const ext=png?"png":bytes[0]===82?"webp":"jpeg";
    if(!await sendBinaryDocument(env,chat,"Trendify."+ext,bytes,"image/"+ext,"برای تغییر بیشتر روی فایل ریپلای کن و /edit بنویس."))throw Error();
  }catch{await send(env,chat,"ساخت یا ارسال تصویر کامل نشد. دسترسی مدل، سهمیه Workers AI و اندازه عکس را بررسی کن.")}
}
async function graphContext(env,scope,q){
  const raw=jobJSON(await getSetting(env,"graph:"+scope),[]);
  const terms=new Set(webTerms(q)),seen=new Set(),nodes=new Set(),direct=[],rest=[];
  for(const edge of Array.isArray(raw)?raw.slice(0,100):[]){
    if(!Array.isArray(edge)||edge.length!==3||edge.some(x=>typeof x!=="string"||!x.trim()||x.length>90||redactRecall(x)!==x))continue;
    const k=edge.map(webNorm),id=JSON.stringify(k);
    if(seen.has(id))continue;
    seen.add(id);
    const score=webTerms(edge.join(" ")).filter(t=>terms.has(t)).length;
    if(score){direct.push({edge,score});nodes.add(k[0]);nodes.add(k[2])}
    else rest.push({edge,k});
  }
  return direct.sort((a,b)=>b.score-a.score).map(x=>x.edge)
    .concat(rest.filter(x=>nodes.has(x.k[0])||nodes.has(x.k[2])).map(x=>x.edge)).slice(0,10);
}
async function followUpTick(env,day,now){
  const jobs=(await env.DB.prepare("SELECT status,count(*) n FROM durable_jobs WHERE status IN ('failed','paused') AND updated_at<? GROUP BY status").bind(now-86400000).all()).results;
  if(jobs.length&&(await proactiveConfig(env)).overdue)await enqueueProactive(env,"stalled:"+day,"tasks","کارهای متوقف بیش از یک روز · "+jobs.map(j=>JOB_LABELS[j.status]+" "+j.n).join("، ")+"\n/tasks",now);
  const q=await getSetting(env,"watch_query");
  if(!q||!await proactiveSlot(env,"watch:"+day,now))return;
  const hits=(await webSearchRows(env,{query:q,fresh:true})).slice(0,3);
  if(!hits.length)return;
  const sig=await plannerHash(hits.map(x=>x.url+x.text.slice(0,300)).sort().join("\n"));
  if(await getSetting(env,"watch_sig")===sig||await getSetting(env,"watch_query")!==q)return;
  await enqueueProactive(env,"watch:"+day,"watch","نتایج تازه برای "+q+"\n"+hits.map(x=>x.title+"\n"+x.url).join("\n\n"),now);
  await setSetting(env,"watch_sig",sig);
}
async function assistantRoute(env,chat,msg,text,reference=null){
  const mode=replyMode(msg,env);
  if(!text.startsWith("/")&&["shop","pdf","image","music"].includes(mode))text="/"+mode+" "+text;
  const m=text.match(/^\/(image|edit|saveaudio|music|shop|pdf|watch|linkfact|facts|unlinkfact|repo)(?:@\w+)?(?:\s+|$)/i);
  let cmd=m?.[1].toLowerCase(),q=text.slice(m?.[0].length||0).trim();
  if(!cmd&&!reference&&/^(?:یک |یه )?(عکس|تصویر|پوستر|لوگو).*?(بساز|طراحی کن|تولید کن)/.test(text))cmd="image";
  if(!cmd&&(msg.photo||msg.reply_to_message?.photo||msg.reply_to_message?.document?.mime_type?.startsWith("image/")||msg.document?.mime_type?.startsWith("image/"))&&/ویرایش کن|ادیت کن|پس.?زمینه.*(?:عوض|حذف) کن/.test(text))cmd="edit";
  if(!cmd&&!reference&&/^(?:لطفا |لطفاً )?(?:لینک )?(?:موزیک|آهنگ)\s+/.test(text)&&!/نفرست|بدون سرچ|جستجو نکن|سرچ نکن/.test(text)&&/بفرست|لینک|پیدا کن/.test(text))cmd="music";
  if(!cmd)return false;
  const reply=t=>send(env,chat,t);
  if(["image","edit"].includes(cmd))await imageStudio(env,chat,msg,q,cmd==="edit");
  else if(cmd==="saveaudio"){
    const f=msg.audio||msg.reply_to_message?.audio;
    if(!f||!q)await reply("فایل موسیقی خودت را با کپشن /saveaudio نام بفرست.");
    else{
      const items=jobJSON(await getSetting(env,"audio_library"),[])||[];
      await setSetting(env,"audio_library",JSON.stringify([{name:q.slice(0,120),id:f.file_id},...items.filter(x=>x.id!==f.file_id)].slice(0,100)));
      await reply("در کتابخانه ذخیره شد. /music "+q.slice(0,120));
    }
  }else if(["shop","music","pdf"].includes(cmd)){
    if(!q)await reply("بعد از دستور، موضوع و جزئیات را بنویس.");
    else{
      const req=webRequest("/search "+({shop:"مقایسه قیمت و مشخصات ",pdf:"PDF پیدا کن ",music:"آهنگ "})[cmd]+q);
      const out=await researchReply(env,req);await send(env,chat,out.text,out.markup);
    }
  }else if(cmd==="repo"){
    if(!/^[\w.-]+\/[\w.-]+$/.test(q))await reply("نام مخزن عمومی را مثل /repo nasiri1380/AI-AGENT-Trendify بنویس.");
    else try{
      const u="https://api.github.com/repos/"+q;
      const [repo,commits]=await Promise.all([u,u+"/commits?per_page=3"].map(async url=>{
        const r=await fetch(url,{headers:{"User-Agent":"Trendify"},redirect:"manual",signal:AbortSignal.timeout(6000)});
        if(!r.ok)throw Error();return r.json();
      }));
      await reply(repo.full_name+" · "+repo.default_branch+"\nآخرین تغییرات\n"+commits.map(x=>x.sha.slice(0,7)+" "+x.commit.message.split("\n")[0].slice(0,140)).join("\n")+ "\n"+repo.html_url);
    }catch{await reply("دریافت اطلاعات عمومی GitHub ممکن نشد.")}
  }else if(cmd==="watch"){
    if(!q||q.length>240||redactRecall(q)!==q||/https?:|رمز|توکن/.test(q))await reply("یک موضوع عمومی برای پایش روزانه بنویس. لغو با /watch off");
    else{
      await env.DB.prepare("DELETE FROM proactive_outbox WHERE kind='watch' AND sent_at IS NULL").run();
      await setSetting(env,"watch_query",q==="off"?"":q);await setSetting(env,"watch_sig","");
      await reply(q==="off"?"پایش متوقف شد.":"موضوع پایش روزانه جایگزین شد. برای دریافت تغییرات، دستیار پیش‌دستانه را در داشبورد روشن کن.");
    }
  }else{
    const key="graph:"+JSON.stringify([chat,await activeProject(env,chat)]);
    const edges=jobJSON(await getSetting(env,key),[])||[];
    if(cmd==="facts")await reply(edges.map((e,i)=>(i+1)+" · "+e.join(" ← ")).join("\n")||"برای ثبت بنویس /linkfact پروژه | مسئول | نام");
    else if(cmd==="unlinkfact"&&edges[Number(q)-1]){
      edges.splice(Number(q)-1,1);await setSetting(env,key,JSON.stringify(edges));await reply("رابطه حذف شد.");
    }else{
      const parts=q.split("|").map(x=>x.trim());
      if(cmd!=="linkfact"||parts.length!==3||parts.some(x=>!x||x.length>90)||redactRecall(q)!==q)await reply("/linkfact موضوع | رابطه | مقدار\n/facts\n/unlinkfact شماره");
      else{await setSetting(env,key,JSON.stringify([parts,...edges.filter(x=>x.join("|")!==parts.join("|"))].slice(0,100)));await reply("رابطه ذخیره شد. /facts")}
    }
  }
  return true;
}
