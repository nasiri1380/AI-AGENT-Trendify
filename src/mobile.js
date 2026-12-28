// Telegram offsets use UTF-16 units, like JS string indices. Only emit styles,
// never interpret arbitrary HTML or hide a link destination behind model text.
function phoneProse(text){
  const lines=text.split(/(^[^\n]*\x60[^\n]*$)/gm).map((s,i)=>i%2?s:readableReply(s)).join("").split("\n"),out=[];
  for(let line of lines){
    if(!line.trim()){out.push("");continue}
    if(/^(?: {4}|\t|\/[a-z]+|https?:\/\/|[{}[\]])/i.test(line)||line.includes(String.fromCharCode(96))){
      out.push(line);
      continue;
    }
    line=line.trimEnd();
    if(/[\u0600-\u06ff]/u.test(line)&&!/^https?:/i.test(line)){
      line=line.replace(/^[*-] +(?=\S)/u,"• ")
        .replace(/([.!؟]) +(?=(?:نکته مهم|نکته|نتیجه|جمع‌بندی|خلاصه|پیشنهاد|منابع|هشدار|مزایا|معایب|مراحل)[:：])/gu,"$1\n\n")
        .replace(/([.!؟]) +(?=(?:⚠️|📌|✅|💡|🔎|📚) )/gu,"$1\n\n")
        .replace(/(\S) +• +(?=\S)/gu,"$1\n• ");
      if(/(?:^|[:：] +)[1۱١][.)] +/u.test(line)&&/ [2۲٢][.)] +/u.test(line))
        line=line.replace(/(\S) +(?=[0-9۰-۹٠-٩]{1,2}[.)] +\S)/gu,"$1\n");
      if(line.length>230&&!/https?:\/\/|[*]{2}/.test(line)){
        let paragraph="";
        for(const s of line.split(/(?<=[.!؟]) +(?=[\p{L}\p{Extended_Pictographic}])/u)){
          if(paragraph.length>=135){out.push(paragraph,"");paragraph=""}
          paragraph+=(paragraph?" ":"")+s;
        }
        line=paragraph;
      }
    }
    if(/^(?:(?:📅|📆|🎯|📌|📚|🗓|💡|⚠️|🔎) |(?:نکته|جمع‌بندی|خلاصه|منابع|هشدار|نتیجه|مزایا|معایب)[:：])/u.test(line)&&out.at(-1))out.push("");
    if(/^(?:#{1,4} |[*]{2}[^*]{1,55}[*]{2}$)/u.test(line)){
      if(out.at(-1))out.push("");
      out.push(line,"");
    }else out.push(line);
  }
  return out.join("\n").replace(/\n{3,}/g,"\n\n");
}

function phoneLayout(value,verbatim=false){
  const source=String(value);
  if(verbatim||/^(?:📄|🧪) کدی که قرار است|^\s*[\[{][\s\S]*[\]}]\s*$/u.test(source))return {text:source,entities:[]};
  let text="";
  const entities=[];
  function write(s,type){
    if(type&&s.trim())entities.push({type,offset:text.length,length:s.trimEnd().length});
    text+=s;
  }
  function prose(s){
    const lines=phoneProse(s).split("\n");
    for(let i=0;i<lines.length;i++){
      if(i)text+="\n";
      let line=lines[i];
      const first=line.match(/^#{1,4} +(.+)$/u);
      if(first)line=first[1];
      const heading=first||/^(?:📚|📅|📆|🎯|🗓|📌|🔎|💡|⚠️|🧠 تحلیل) .{1,85}$|^[^/:\n]{1,38}[:：]$/u.test(line);
      const card=/^• .{1,90}$/u.test(line)&&/^(?:ساعت |[^\n]{1,12}، [۰-۹\d]{4}\/)/u.test(lines[i+1]||"");
      const footer=/^(?:🤖 مدل |↩️ |شناسه: )/u.test(line);
      if(/^(?: {4}|\t|\/[a-z]+|https?:\/\/)/i.test(line)){write(line);continue}
      let pos=0;
      const style=heading||card?"bold":footer?"italic":null;
      for(const m of line.matchAll(/\x60([^\x60]+)\x60|\*\*([^\n*]+)\*\*/gu)){
        write(line.slice(pos,m.index),style);
        write(m[1]||m[2],m[1]?"code":"bold");
        pos=m.index+m[0].length;
      }
      write(line.slice(pos),style);
    }
  }
  const raw=source.replace(/\r\n?/g,"\n");
  let start=0;
  for(const block of raw.matchAll(/^\x60{3}[\w.+#-]*[ \t]*\n([\s\S]*?)^\x60{3}[ \t]*(?=\n|$)/gm)){
    prose(raw.slice(start,block.index));
    const code=block[1].replace(/\n$/,"");
    write(code||block[0],"pre");
    start=block.index+block[0].length;
  }
  prose(raw.slice(start));
  return {text,entities};
}

function phoneChunks(layout){
  const {text,entities}=layout,parts=[];
  let start=0;
  while(start<text.length){
    while(start<text.length&&text[start]==="\n")start++;
    if(start>=text.length)break;
    let end=Math.min(start+3850,text.length);
    if(end<text.length){
      const candidates=["\n\n","\n","۔ ",". ","؟ ","! "," "];
      for(const sep of candidates){
        const cut=text.lastIndexOf(sep,end-sep.length);
        if(cut>=start+1800){end=cut+sep.length;break}
      }
      // Keep a short section heading with the following paragraph.
      const tail=text.slice(start,end).match(/\n\n([^\n]{1,65})\n\n$/u);
      if(tail&&tail.index>1500&&entities.some(e=>e.type==="bold"&&e.offset===start+tail.index+2&&e.length===tail[1].length))end=start+tail.index+2;
      const crossing=entities.find(e=>e.offset<end&&e.offset+e.length>end&&e.offset>start+1500);
      if(crossing)end=crossing.offset;
      if(/[\uD800-\uDBFF]/.test(text[end-1]))end--;
      if(typeof Intl.Segmenter==="function"&&(/[\u200d\ufe0f\p{M}\p{Emoji_Modifier}\p{Regional_Indicator}]/u.test(String.fromCodePoint(text.codePointAt(end)))||text[end-1]==="\u200d")){
        const segment=new Intl.Segmenter("fa",{granularity:"grapheme"}).segment(text).containing(end-1);
        const safe=segment&&segment.index+segment.segment.length>end?segment.index:end;
        if(safe>start)end=safe;
      }
    }
    const chunk=text.slice(start,end).replace(/\n+$/,"");
    const styles=[];
    for(const e of entities){
      if(e.offset>=start+chunk.length)break;
      const a=Math.max(e.offset,start),b=Math.min(e.offset+e.length,start+chunk.length);
      if(a<b&&styles.length<90)styles.push({type:e.type,offset:a-start,length:b-a});
    }
    if(chunk.trim())parts.push({text:chunk,...(styles.length?{entities:styles}:{})});
    start=end;
  }
  return parts;
}
