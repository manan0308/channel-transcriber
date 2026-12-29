import { cached, prepare, shell } from "./offline.js";
import { revisions, languages, cliCommands, clock, plain, subtitle, captions, checkedArchive } from "./shared.js";
import { zipSync, unzipSync, strToU8, strFromU8 } from "./vendor/fflate.js";

const $ = id => document.getElementById(id);
const make = (tag, text, cls) => {
  const element=document.createElement(tag);
  if (text!=null) element.textContent=text;
  if (cls) element.className=cls;
  return element;
};
const button=(text,call,cls="small")=>{
  const b=make("button",text,cls);
  b.onclick=call;
  return b;
};
const files=[];
const mediaPattern=/\.(mp3|m4a|aac|flac|wav|wave|ogg|oga|opus|mp4|m4v|webm|mov|mkv|aiff?)$/i;
let active=null, current=null, modelWorker=null, cancelWorker=null, stopped=false, audioURL=null;
const ready=()=>files.filter(f=>f.segments?.length);
const pending=()=>files.filter(f=>f.file && !f.segments?.length);
function notice(message="") { $("notice").textContent=message; $("notice").hidden=!message; }
function status(text="") { $("status").textContent=text; $("status").hidden=!text; }
function save(blob,name) {
  const url=URL.createObjectURL(blob);
  const link=make("a"); link.href=url; link.download=name;
  document.body.append(link); link.click(); link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
}
async function copy(value,b) {
  const label=b.textContent;
  try { await navigator.clipboard.writeText(value);b.textContent="Copied"; }
  catch { const box=make("textarea");box.value=value;document.body.append(box);box.select();
    const copied=document.execCommand("copy");box.remove();
    if (!copied) notice("Select and copy the text manually."); else b.textContent="Copied";
  }
  setTimeout(()=>{b.textContent=label;},1500);
}
function safeName(title) {
  return title.replace(/\.[a-z0-9]{2,5}$/i,"").replace(/[^\p{L}\p{M}\p{N}_. -]+/gu,"_").replace(/^\.+/,"").slice(0,110) || "transcript";
}
for(const id of ["language","cli-language"]) {
  for(const [code,name] of Object.entries(languages)) $(id).append(new Option(name,code));
}
if(navigator.platform?.startsWith("Win")) $("platform").value="ps";
for(const mode of ["media","channel"]) $(mode+"-tab").onclick=()=>{
  for(const id of ["media","channel"]) {
    $(id).hidden=id!==mode; $(id+"-tab").setAttribute("aria-pressed",String(id===mode));
  }
};
async function modelStatus() {
  const model = $("model").value;
  const {offline, model:hit} = await cached("channel", "Xenova/whisper-" + model, revisions[model]);
  if ($("model").value !== model) return;
  $("model-size").textContent = offline ? "Ready offline. This browser has saved the app and selected model." :
    hit ? "Model saved. Run one file online to prepare this browser for offline use." :
    "The first run downloads about " + (model === "tiny" ? "65" : "105") + " MB for Whisper and the speech engine.";
}
$("model").onchange=modelStatus;
modelStatus();
shell.then(modelStatus);
$("job").oninput=()=>{ $("command").hidden=true; $("url-error").hidden=true; };
$("job").onsubmit=e=>{
  e.preventDefault();
  try {
    const commands=cliCommands({url:$("url").value,language:$("cli-language").value,
      model:$("cli-model").value,quantity:$("quantity").value,platform:$("platform").value});
    for(const name of ["setup","run"]) $(name).textContent=commands[name];
    $("command").hidden=false; $("url-error").hidden=true;
    $("command").focus({preventScroll:true});
    $("command").scrollIntoView({block:"start"});
  } catch (err) { $("url-error").textContent=err.message; $("url-error").hidden=false; }
};
document.querySelectorAll("[data-copy]").forEach(b=>b.onclick=()=>copy($(b.dataset.copy).textContent,b));
$("choose").onclick=()=>$("files").click();
$("folder").onclick=()=>$("folders").click();
if (!("webkitdirectory" in $("folders"))) $("folder").hidden=true;
$("import").onclick=$("open-channel").onclick=()=>$("archives").click();
for (const id of ["files","folders","archives"]) $(id).onchange=e=>{
  const items=Array.from(e.target.files);e.target.value="";addFiles(items);
};
async function readEntry(entry) {
  if (entry.isFile) return [await new Promise((ok,fail)=>entry.file(ok,fail))];
  const result=[], reader=entry.createReader();
  while(true) {
    const batch=await new Promise((ok,fail)=>reader.readEntries(ok,fail));
    if (!batch.length) break;
    for(const child of batch) result.push(...await readEntry(child));
  }
  return result;
}
const drop=$("drop");
for (const event of ["dragover","drop"]) document.addEventListener(event,e=>e.preventDefault());
drop.ondragover=()=>drop.classList.add("active");
drop.ondragleave=()=>drop.classList.remove("active");
drop.ondrop=async e=>{
  drop.classList.remove("active");
  try {
    const fallback=Array.from(e.dataTransfer.files);
    const entries=Array.from(e.dataTransfer.items||[]).map(i=>i.webkitGetAsEntry?.()).filter(Boolean);
    const batch=entries.length ? (await Promise.all(entries.map(readEntry))).flat() : fallback;
    await addFiles(batch);
  } catch {notice("Could not read that folder. Use Choose files instead.");}
};
async function readZip(file) {
  // Read just our uncompressed JSON index. Never extract user-supplied paths.
  if (file.size>512*1024*1024) throw Error("Split this ZIP into smaller channel batches.");
  const bytes=new Uint8Array(await file.arrayBuffer());
  let found=false;
  const index=unzipSync(bytes,{filter:entry=>{
    if (entry.name!=="channel.json") return false;
    if (found || entry.compression!==0 || entry.size>128*1024*1024) throw Error("Invalid ZIP index");
    found=true;
    return true;
  }})["channel.json"];
  if (!index) throw Error("No channel index");
  return checkedArchive(JSON.parse(strFromU8(index)));
}
async function addFiles(batch) {
  notice();
  let ignored=0, imported=null;
  const errors=[];
  for(const file of batch) {
    if (!file.size || file.name.startsWith(".")) {ignored++; continue;}
    try {
      if (/\.zip$/i.test(file.name) || /\.(srt|vtt)$/i.test(file.name)) {
        const records=/\.zip$/i.test(file.name) ? await readZip(file)
          : [{title:file.name,segments:captions(await file.text())}];
        for (const record of records) {
          if (record.video && files.some(f=>f.video===record.video)) {ignored++;continue;}
          files.push(record); imported ||=record;
        }
      } else if (mediaPattern.test(file.name) || /^(video|audio)\//.test(file.type)) {
        const key=[file.webkitRelativePath || file.name,file.size,file.lastModified].join("|");
        if (files.some(f=>f.key===key)) {ignored++;continue;}
        files.push({file,key,title:file.name});
      } else ignored++;
    } catch {
      errors.push(file.name+" could not be imported. Use timed SRT, VTT or a Channel Transcriber ZIP.");
    }
  }
  if (ignored) errors.push(ignored+" duplicate, empty or unsupported item(s) skipped.");
  if (!batch.length) errors.push("No files found in this selection.");
  if (!active) status();
  if (pending().length && $("media").hidden) $("media-tab").click();
  notice(errors.join(" "));
  render();
  if (imported) show(imported,true);
}
function render() {
  $("count").textContent=files.length;
  $("empty").hidden=!!files.length;
  $("clear").hidden=!files.length || !!active;
  $("jump").hidden=$("export").hidden=$("results").hidden=!ready().length;
  $("start").disabled=active ? stopped : !pending().length;
  $("start").textContent=active ? (stopped ? "Stopping…" : "Stop batch")
    : pending().length ? "Transcribe "+pending().length+" file"+(pending().length===1?"":"s") : "Start transcription";
  $("channel-tab").disabled=$("model").disabled=$("language").disabled=!!active;
  $("items").replaceChildren();
  $("items").hidden=!files.length;
  files.forEach((f,i)=>{
    const row=make("div",null,"item");
    const record=make("div",null,"record");
    const done=f.segments?.length;
    record.append(done ? button(f.title,()=>show(f,true),"link") : make("b",f.title));
    const size=f.file ? (f.file.size/1048576).toFixed(1)+" MB · " : "";
    const spoken=f.language ? (languages[f.language] || f.language.toUpperCase())+" · " : "";
    record.append(make("small",size+(f.error || (f===active ? "Working" : done ? spoken+done+(done===1?" caption":" captions")+" · Open transcript" : "Queued"))));
    row.append(make("span",String(i+1).padStart(2,"0"),"number"),record);
    if (!active) {
      const b=button("×",()=>{
        files.splice(files.indexOf(f),1); status();
        if (current===f) show(ready()[0]);
        render();searchAll();
        const buttons=$("items").querySelectorAll(".remove");
        (buttons[Math.min(i,buttons.length-1)] || $("choose")).focus();
      },"remove");
      b.setAttribute("aria-label","Remove "+f.title);
      row.append(b);
    }
    $("items").append(row);
  });
}
function releasePlayer(){
  $("player").pause();$("player").removeAttribute("src");$("player").load();
  if (audioURL) URL.revokeObjectURL(audioURL);
  audioURL=null;
}
$("clear").onclick=()=>{
  if(ready().length && !confirm("Clear the transcripts in this tab? Download a copy first if you need them.")) return;
  files.length=0;show(null);notice();status();render();$("search-results").replaceChildren();
  $("import").focus({preventScroll:true});
};
function goToTranscripts() {
  $("results-title").focus({preventScroll:true});
  $("results").scrollIntoView({block:"start"});
}
$("jump").onclick=goToTranscripts;
function show(f,scroll=false) {
  releasePlayer();current=f;
  $("viewer").hidden=!f;$("search-results").hidden=true;$("search").value="";
  $("lines").replaceChildren();
  if(!f) { $("title").textContent=""; $("hint").textContent=""; return; }
  $("title").textContent=f.title;
  $("player").hidden=!f.file;
  if (f.file) {audioURL=URL.createObjectURL(f.file);$("player").src=audioURL;}
  $("hint").textContent=f.video ? "Select a timestamp to play this video on YouTube." :
    f.file ? "Select a timestamp to listen from that point." : "Text archive · no recording attached.";
  const nodes=document.createDocumentFragment();
  for(const s of f.segments) {
    const line=make("div",null,"cue");
    let stamp;
    if(f.video) {
      stamp=make("a",clock(s.start),"stamp");
      stamp.href="https://www.youtube.com/watch?v="+f.video+"&t="+Math.floor(s.start)+"s";
      stamp.target="_blank";stamp.rel="noreferrer";
    } else if(f.file) stamp=button(clock(s.start),async()=>{
      try { $("player").currentTime=s.start;await $("player").play(); }
      catch {notice("This browser cannot play the original file. Download the transcript to use with an external player.");}
    },"stamp");
    else stamp=make("span",clock(s.start),"stamp");
    if(f.video || f.file) stamp.setAttribute("aria-label","Play "+clock(s.start)+(f.video ? " on YouTube" : ""));
    line.append(stamp,make("span",s.text,"body"));nodes.append(line);
  }
  $("lines").append(nodes);
  $("lines").scrollTop=0;
  if(scroll) goToTranscripts();
}
$("player").ontimeupdate=()=>{
  if(!current?.file) return;
  const t=$("player").currentTime;
  const index=current.segments.findIndex(x=>x.start<=t && x.end>t);
  $("lines").querySelector(".now")?.classList.remove("now");
  $("lines").children[index]?.classList.add("now");
};
function searchAll() {
  const query=$("search").value.trim().toLocaleLowerCase();
  const box=$("search-results");
  box.hidden=!query;$("viewer").hidden=!!query || !current;
  box.replaceChildren();
  if(!query) return;
  let count=0;
  for(const f of ready()) {
    f.segments.forEach((line,i)=>{
      if(!line.text.toLocaleLowerCase().includes(query))return;
      count++;
      if(count>200) return;
      const result=button(f.title+" · "+clock(line.start),()=>{
        show(f);
        const cue=$("lines").children[i];
        cue.tabIndex=-1;cue.focus({preventScroll:true});
        cue.scrollIntoView({block:"center"});cue.classList.add("now");
      },"match");
      result.append(make("span",line.text)); box.append(result);
    });
  }
  box.prepend(make("p",count===0 ? "No matching captions." : count+" matching captions"+(count>200?" · showing the first 200":""),"fine"));
  box.scrollTop=0;
}
$("search").oninput=searchAll;
$("search").onkeydown=event=>{
  if(event.isComposing) return;
  if(event.key==="Enter") {
    event.preventDefault();
    $("search-results").querySelector(".match")?.click();
  } else if(event.key==="Escape") {
    $("search").value=""; searchAll();
  }
};
$("copy-text").onclick=()=>copy(current.segments.map(s=>s.text).join(" "),$("copy-text"));
$("txt").onclick=()=>save(new Blob([plain(current.segments)],{type:"text/plain;charset=utf-8"}),safeName(current.title)+".txt");
$("srt").onclick=()=>save(new Blob([subtitle(current.segments)],{type:"application/x-subrip"}),safeName(current.title)+".srt");
$("export").onclick=()=>{
  const zipped={}, items=[];
  ready().forEach(({video,title,segments},i)=>{
    const name=(i+1)+"-"+safeName(title);
    zipped["text/"+name+".txt"]=strToU8(plain(segments));
    zipped["captions/"+name+".srt"]=strToU8(subtitle(segments));
    items.push({video,title,segments});
  });
  zipped["channel.json"]=[strToU8(JSON.stringify({version:1,items})),{level:0}];
  save(new Blob([zipSync(zipped,{level:3})],{type:"application/zip"}),"transcripts.zip");
};

async function decode(file){
  const context=new OfflineAudioContext(1,1,16000);
  const buffer=await context.decodeAudioData(await file.arrayBuffer());
  const audio=new Float32Array(buffer.length);
  for (let i=0;i<buffer.numberOfChannels;i++){
    const channel=buffer.getChannelData(i);
    for(let j=0;j<audio.length;j++) audio[j]+=channel[j]/buffer.numberOfChannels;
  }
  if (!audio.length || !audio.some(x=>Math.abs(x)>.0001)) throw Error("No audible signal.");
  return audio;
}
function transcribe(audio,prefix) {
  return new Promise((resolve,reject)=>{
    const duration=audio.length/16000;
    try { modelWorker ||= new Worker("./engine.js",{type:"module"}); }
    catch { reject(Object.assign(Error("Your browser blocked the speech worker. Use HTTPS or localhost."),{fatal:true})); return; }
    const progress=$("progress");
    progress.hidden=false;progress.removeAttribute("value");progress.max=duration;
    cancelWorker=()=>reject(Error("Stopped"));
    modelWorker.onmessage=({data})=>{
      if(data.type==="load"){
        status(prefix+"Loading Whisper"+(data.bytes?" · "+(data.bytes/1048576).toFixed(1)+" MB":"…"));
      } else if(data.type==="progress" || data.type==="partial") {
        progress.value=data.seconds;
        status(prefix+"Transcribing "+clock(data.seconds)+" of "+clock(duration));
      } else if(data.type==="complete") {
        if(data.segments.length){active.language=data.language;resolve(data.segments);}
        else reject(Error("No speech recognized. Check the language or use Base."));
      } else if(data.type==="error") {
        const msg=data.stage==="load" ? "Model download failed. Check your connection and browser settings, then retry." :
          "Speech recognition failed. Try Tiny or use the local CLI.";
        reject(Object.assign(Error(msg),{fatal:true}));
      }
    };
    modelWorker.onerror=()=>reject(Object.assign(Error("The speech engine stopped. Try a current desktop browser or the local CLI."),{fatal:true}));
    modelWorker.postMessage({audio,model:$("model").value,language:$("language").value},[audio.buffer]);
  });
}
$("start").onclick=async()=>{
  if(active) {
    stopped=true;modelWorker?.terminate();modelWorker=null;
    cancelWorker?.();render();return;
  }
  notice();stopped=false;
  const batch=pending();
  let complete=0,failed=0,halted=false;
  for(const [idx,f] of batch.entries()){
    active=f;f.error=null;render();
    const prefix="File "+(idx+1)+" of "+batch.length+" · ";
    status(prefix+"Reading audio…");
    let decoding=true;
    try{
      if(idx===0) await prepare();
      if(stopped) break;
      const audio=await decode(f.file);
      if(stopped)break;
      decoding=false;
      f.segments=await transcribe(audio,prefix);
      complete++;
      if(!current)show(f);
      if($("search").value) searchAll();
    }catch(error) {
      if(stopped)break;
      failed++;
      f.error=decoding ? "Couldn’t decode audio. Check for speech or convert to WAV." : error.message;
      if(error.fatal){halted=true;modelWorker?.terminate();modelWorker=null;break;}
    }finally{
      cancelWorker=null;
      $("progress").hidden=true;
    }
  }
  active=null;
  status((stopped||halted?"Batch stopped · ":"")+complete+" completed"+(failed?" · "+failed+" failed":"")+
    (pending().length?" · "+pending().length+" remaining":""));
  stopped=false;render();modelStatus();
  if (ready().length && $("start").disabled) $("jump").focus({preventScroll:true});
};
render();
