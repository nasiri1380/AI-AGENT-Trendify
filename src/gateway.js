// Alternate endpoints are selected only by operator-supplied policy, never model output.
const adapterURLs={
  openai:"https://api.openai.com/v1/chat/completions",
  gemini:"https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
  anthropic:"https://api.anthropic.com/v1/messages",
  ollama:null,compatible:null
};
function configuredRoutes(env,kind,order,all,preferred,vision){
  const cfg=jobJSON(env.AI_ROUTES||"{}",null);
  if(!cfg||typeof cfg!=="object"||Array.isArray(cfg))return [];
  const selected=preferred==="auto"?(cfg[kind]??cfg.default):cfg[preferred];
  if(selected===undefined)return env.AI_STRICT_MODEL==="1"&&preferred!=="auto"?order.filter(r=>r.id===preferred):order;
  if(!Array.isArray(selected)||selected.length>6)return [];
  const result=[];
  for(const id of new Set(selected)){
    if(typeof id!=="string")return [];
    const existing=all.find(r=>r.id===id);
    if(existing){if(!vision||existing.vision)result.push(existing);continue}
    if(!Object.hasOwn(adapterURLs,id))return [];
    const prefix=id.toUpperCase(),key=env[prefix+"_API_KEY"],model=env[prefix+"_MODEL"];
    const url=adapterURLs[id]||env[prefix+"_URL"];
    if(!key||!model||!url||!webSafeURL(url)||!url.startsWith("https://"))continue;
    const supportsImages=env[prefix+"_VISION"]==="1";
    if(vision&&!supportsImages)continue;
    result.push({id,name:id,short:id,event:id,provider:id,model,key,url,custom:true,ready:true,vision:supportsImages,
      capabilities:{vision:supportsImages,stream:env[prefix+"_STREAM"]==="1"&&id!=="anthropic",context:Number(env[prefix+"_CONTEXT"])||null}});
  }
  return result;
}
function anthropicBody(body){
  const messages=body.messages.filter(m=>m.role!=="system").map(m=>({
    role:m.role,content:typeof m.content==="string"?m.content:m.content.map(p=>{
      if(p.type==="text")return {type:"text",text:p.text};
      const match=p.image_url?.url?.match(/^data:(image\/(?:png|jpeg|webp|gif));base64,(.+)$/);
      if(!match)throw Error("unsupported image");
      return {type:"image",source:{type:"base64",media_type:match[1],data:match[2]}};
    })
  }));
  return {model:body.model,max_tokens:body.max_tokens,system:body.messages.filter(m=>m.role==="system").map(m=>m.content).join("\n"),messages};
}
function normalizedCompletion(text,adapter){
  if(adapter==="anthropic"){
    const d=JSON.parse(text);
    return {usage:d.usage,choices:[{finish_reason:d.stop_reason,message:{content:d.content?.filter(p=>p.type==="text"),
      tool_calls:d.content?.filter(p=>p.type==="tool_use").map(p=>({function:{name:p.name,arguments:p.input}}))}}]};
  }
  if(!/^data:/m.test(text))return JSON.parse(text);
  let usage,content="",finish_reason;
  const calls=[];
  for(const line of text.split(/\r?\n/)){
    if(!line.startsWith("data:"))continue;
    const part=line.slice(5).trim();
    if(!part||part==="[DONE]")continue;
    const chunk=JSON.parse(part),choice=chunk.choices?.[0];
    if(chunk.error)throw Error("stream error");
    if(chunk.usage)usage=chunk.usage;
    if(choice?.finish_reason)finish_reason=choice.finish_reason;
    content+=choice?.delta?.content||"";
    for(const delta of choice?.delta?.tool_calls||[]){
      if(delta.index!==0)throw Error("multiple calls");
      const fn=(calls[0]??={function:{name:"",arguments:""}}).function;
      fn.name+=delta.function?.name||"";
      fn.arguments+=delta.function?.arguments||"";
    }
  }
  if(!finish_reason)throw Error("interrupted stream");
  return {usage,choices:[{message:{content,tool_calls:calls},finish_reason}]};
}
function nativeRequest(calls){
  if(!Array.isArray(calls)||calls.length!==1)return null;
  const fn=calls[0]?.function,args=typeof fn?.arguments==="string"?jobJSON(fn.arguments,null):fn?.arguments;
  if(!fn?.name||!args||typeof args!=="object"||Array.isArray(args))return null;
  const raw=TOOL_MARK+" "+JSON.stringify({...args,tool:fn.name});
  return parseToolCall(raw)?raw:null;
}
async function reserveModelPrice(env,route,estimate){
  if(!env.AI_DAILY_MICRO_USD)return;
  const rates=jobJSON(env.AI_MICRO_USD_PER_1K,null)?.[route.id+"/"+route.model];
  const limit=Number(env.AI_DAILY_MICRO_USD);
  if(!Number.isSafeInteger(limit)||limit<=0||!Array.isArray(rates)||rates.length!==2||rates.some(x=>!Number.isSafeInteger(x)||x<0))throw Error("pricing /budget");
  const amount=Math.ceil(Math.max(...rates)*estimate/1000);
  const day=usageDay();
  if(!Number.isSafeInteger(amount)||amount>limit)throw Error("price /budget");
  const r=await env.DB.prepare("INSERT INTO budget_daily(day,kind,spent,calls) VALUES(?,'micro_usd',?,1) ON CONFLICT(day,kind) DO UPDATE SET spent=spent+excluded.spent,calls=calls+1 WHERE spent+excluded.spent<=?").bind(day,amount,limit).run();
  if(!r.meta.changes)throw Error("price /budget");
  return async trace=>{
    const u=trace.usage;
    if(!u||!u.total_tokens||u.total_tokens!==u.prompt_tokens+u.completion_tokens)return;
    const price=Math.ceil((rates[0]*u.prompt_tokens+rates[1]*u.completion_tokens)/1000);
    trace.cost=price;
    await env.DB.prepare("UPDATE budget_daily SET spent=spent+?,reported=reported+? WHERE day=? AND kind='micro_usd'").bind(price-amount,price,day).run();
  };
}
