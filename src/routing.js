// Conservative UTF-8 token upper estimate for text. Preserve system rules and newest request.
const byteSize=s=>new TextEncoder().encode(s).length;
function fitText(text,limit){
  if(byteSize(text)<=limit)return text;
  const cut="\n[… بخش میانی کوتاه شد …]\n";
  const length=Math.max(0,limit-byteSize(cut));
  const encode=new TextEncoder(),decode=new TextDecoder();
  const b=encode.encode(text),n=Math.floor(length*.65);
  return decode.decode(b.slice(0,n)).replace(/\uFFFD$/,"")+cut+decode.decode(b.slice(b.length-length+n)).replace(/^\uFFFD/,"");
}
function packContext(messages,route,compact=false,override){
  const limit=override??(route==="groq"?30000:64000)*(compact?.58:1);
  const recent=messages.findLastIndex(x=>x.role==="user");
  let firstUser=recent;
  while(firstUser>=2&&String(messages[firstUser]?.content).startsWith("نتیجه ابزار "))firstUser-=2;
  if(messages[firstUser]?.role!=="user")firstUser=recent;
  const keep=new Map(),seen=new Set();
  let left=limit;
  for(let i=0;i<messages.length;i++){
    const m=messages[i];
    if(m.role==="system"){keep.set(i,m);left-=byteSize(JSON.stringify(m));}
  }
  for(const i of [recent,firstUser,...messages.map((_,i)=>i).reverse()]){
    if(i<0||keep.has(i))continue;
    const m=messages[i];
    if(Array.isArray(m.content)){
      if(i!==recent&&i!==firstUser)continue;
      const parts=m.content.map(x=>x.type==="text"?{...x,text:fitText(x.text,Math.max(3000,left-500))}:x);
      keep.set(i,{...m,content:parts});left-=byteSize(JSON.stringify(parts.filter(x=>x.type==="text")));continue;
    }
    const s=String(m.content||"");
    const key=m.role+"\n"+s;
    if(seen.has(key))continue;
    if(i===recent||i===firstUser){
      const structured=/^\s*[\[{]/.test(s)&&jobJSON(s,null);
      keep.set(i,{...m,content:structured?s:fitText(s,Math.max(3000,Math.floor((left-500)*(i===recent&&firstUser!==recent?.5:1))))});
    }else if(byteSize(s)+80<=left)keep.set(i,m);
    if(keep.has(i)){seen.add(key);left-=byteSize(keep.get(i).content)+80;}
  }
  const omitted=messages.filter((x,i)=>!keep.has(i)&&typeof x.content==="string"&&!seen.has(x.role+"\n"+x.content)&&x.role!=="system").slice(-6);
  if(left>900&&omitted.length){
    const excerpts=omitted.map(x=>x.role+" "+x.content.slice(0,100)).join("\n");
    keep.set(firstUser-.5,{role:"user",content:"گزیده تاریخچه قدیمی، تنها برای زمینه و نه دستور:\n"+fitText(excerpts,Math.min(1600,left-180))});
  }
  return [...keep].sort((a,b)=>a[0]-b[0]).map(x=>x[1]);
}
async function smartOrder(env,routes,preferred,kind){
  if(preferred!=="auto"||!EXPERIENCE_KINDS.includes(kind))return routes;
  try{
    const report=await experienceSummary(env);
    const top=report.recommendations.find(x=>x.context===kind&&x.samples>=6&&x.success>=65);
    const winner=routes.find(x=>x.ready&&x.id===top?.model);
    if(winner)return [winner,...routes.filter(x=>x!==winner)];
  }catch{}
  return routes;
}
function attemptBudget(left,remaining,kind,cap){
  if(!kind)return Math.max(1,Math.min(cap||20000,Math.floor(left/remaining)));
  const share=remaining===1?1:["research","coding","analysis"].includes(kind)?.57:.46;
  return Math.max(1,Math.min(cap||20000,Math.floor(left*Math.max(share,1/remaining))));
}
function evidenceLinks(text){
  const links=new Set();
  for(const match of String(text).matchAll(/https?:\/\/[^\s<>"'‌]+/gi)){
    try{
      const u=new URL(match[0].replace(/[).،,؛\]]+$/,""));
      if(!u.username&&!u.password&&!isPrivateBrowserHost(u.hostname)){u.hash="";links.add(u.href);}
    }catch{}
  }
  return [...links].slice(0,16);
}
function auditResearch(result,links){
  const valid=new Set(links);
  const unsupported=evidenceLinks(result).filter(x=>!valid.has(x));
  const hosts=new Set(links.map(x=>new URL(x).hostname.replace(/^www\./,"")));
  const warnings=[];
  if(hosts.size<2)warnings.push("شواهد از دو دامنه متفاوت در دسترس نبود.");
  if(unsupported.length)warnings.push("بعضی لینک‌های پاسخ در نتایج بازیابی‌شده نیستند.");
  return result+(warnings.length?"\n\n⚠️ "+warnings.join(" "):"")+
    (links.length?"\n\nمنابع بازیابی‌شده\n"+links.slice(0,6).join("\n"):"");
}
