export const revisions = {
  tiny: "5332fcc35e32a33b86612b9a57a89be7906102b1",
  base: "64da57285918e20ea79ea5c88eed7197933abaa8"
};

export function likelyLanguage(scores, tokens) {
  let best = -Infinity, language;
  for (const [token,index] of Object.entries(tokens)) {
    const match = /^<\|([a-z]{2,3})\|>$/.exec(token);
    if (match && scores[index] > best) {
      best = scores[index];
      language = match[1];
    }
  }
  if (!language) throw Error("No spoken language detected.");
  return language;
}

// Prefer a quiet boundary near the end of each Whisper window. Every sample
// belongs to exactly one window, keeping memory bounded during inference.
export function* windows(audio) {
  const rate = 16000;
  for (let start=0; start < audio.length;) {
    let end = audio.length;
    if (end-start > rate*30) {
      const latest = Math.min(end-rate*3,start+rate*29);
      let min = Infinity;
      for (let i=latest; i>=start+rate*24; i-=320) {
        let energy=0;
        for (let p=i-480; p<i+480; p+=4) energy+=audio[p]*audio[p];
        if (energy < min) {min=energy; end=i;}
        if (energy===0) break;
      }
    }
    yield {start,end};
    start=end;
  }
}

export function normalizeSegments(result, start, end) {
  const parts = result.chunks?.length ? result.chunks : [{text:result.text,timestamp:[0,end-start]}];
  let previous = start;
  const lines=[];
  for (let i=0;i<parts.length;i++) {
    const text = parts[i].text?.trim();
    if (!text) continue;
    const [from,to] = parts[i].timestamp ?? [];
    const left = Math.max(previous, Number.isFinite(from) ? start+from : previous);
    const next = parts[i+1]?.timestamp?.[0];
    const right = Math.min(end, Math.max(left+.02,start+(to ?? next ?? end-start)));
    if (left>=end && lines.length) {lines.at(-1).text += " "+text;continue;}
    lines.push({start:left>=end ? start : left, end:right, text});
    previous=right;
  }
  return lines;
}

export const languages = {
  "":"Auto-detect", en:"English", hi:"Hindi", bn:"Bengali", gu:"Gujarati", kn:"Kannada",
  ml:"Malayalam", mr:"Marathi", pa:"Punjabi", ta:"Tamil", te:"Telugu", ur:"Urdu",
  ar:"Arabic", zh:"Chinese", nl:"Dutch", fr:"French", de:"German", id:"Indonesian", it:"Italian",
  ja:"Japanese", ko:"Korean", pt:"Portuguese", ru:"Russian", es:"Spanish", tr:"Turkish"
};

export function channelURL(input) {
  let value = input.trim();
  if (value.startsWith("@")) value = "https://www.youtube.com/" + value;
  if (/^(?:www\.|m\.)?youtube\.com\//i.test(value)) value = "https://" + value;
  const match = /^https:\/\/(?:www\.|m\.)?youtube\.com\/(@[\p{L}\p{M}\p{N}_.-]+|(?:c|user)\/[\p{L}\p{M}\p{N}_-][\p{L}\p{M}\p{N}_.-]*|channel\/UC[A-Za-z0-9_-]{22})(?:\/videos)?\/?(?:[?#].*)?$/iu.exec(value);
  if (!match) throw Error("Enter a YouTube channel or @handle. A video or playlist link won’t work.");
  return "https://www.youtube.com/" + match[1];
}

export function cliCommands({url,quantity,language,model,platform}) {
  const address = channelURL(url);
  if (!["1","5","25",""].includes(quantity) || !Object.hasOwn(languages,language)
      || !["tiny","base","small","medium"].includes(model) || !["sh","ps"].includes(platform))
    throw Error("Choose a valid channel setting.");
  const powershell = platform==="ps";
  const python = powershell ? ".\\.venv\\Scripts\\python.exe" : ".venv/bin/python";
  const setup = [
    "git clone https://github.com/manan0308/channel-transcriber.git",
    "cd channel-transcriber",
    (powershell ? "py" : "python3")+" -m venv .venv",
    python+" -m pip install -r requirements.txt"
  ].join("\n");
  const run = [python,"src/channel_transcriber.py","--channel","'"+address+"'",
    quantity ? "--limit "+quantity : "", "--model "+model,
    language ? "--language "+language : "", "--export-zip channel.zip"].filter(Boolean).join(" ");
  return {setup,run};
}

export function clock(seconds, full=false) {
  const ms=Math.round(Math.max(0,seconds)*1000);
  const parts=[Math.floor(ms/3600000),Math.floor(ms/60000)%60,Math.floor(ms/1000)%60];
  if (!full && !parts[0]) parts.shift();
  return parts.map(n=>String(n).padStart(2,"0")).join(":")+(full ? ","+String(ms%1000).padStart(3,"0") : "");
}
export function plain(segments) {
  return segments.map(s => "["+clock(s.start)+"] "+s.text).join("\n");
}
export function subtitle(segments) {
  return segments.map((s,i) => (i+1)+"\n"+clock(s.start,true)+" --> "+clock(Math.max(s.start+.05,s.end),true)+"\n"+s.text+"\n").join("\n");
}
export function captions(input) {
  function seconds(value) { return value.replace(",",".").split(":").reduce((s,n)=>s*60+Number(n),0); }
  const cues=[];
  for(const block of input.replace(/\r/g,"").split(/\n\s*\n/)){
    const lines=block.trim().split("\n");
    const i=lines.findIndex(x=>x.includes("-->"));
    if(i<0) continue;
    const stamp=lines[i].match(/^((?:\d+:)?\d+:\d+[.,]\d+)\s+-->\s+((?:\d+:)?\d+:\d+[.,]\d+)/);
    if (!stamp) continue;
    const text=lines.slice(i+1).join(" ").replace(/<[^>]+>/g,"").trim();
    const start=seconds(stamp[1]),end=seconds(stamp[2]);
    if (text && Number.isFinite(start) && Number.isFinite(end) && start<end) cues.push({start,end,text});
  }
  if (!cues.length) throw Error("No timed captions found.");
  return cues;
}
export function checkedArchive(data) {
  if (data?.version!==1 || !Array.isArray(data.items) || !data.items.length) throw Error("Invalid archive");
  return data.items.map(item=>{
    if (!item || typeof item.title!=="string" || !item.title.trim() || !Array.isArray(item.segments)
      || !item.segments.length || (item.video!=null && (typeof item.video!=="string" || !/^[a-zA-Z0-9_-]{11}$/.test(item.video)))) throw Error("Invalid record");
    const segments=item.segments.map(({start,end,text})=>{
      if (!Number.isFinite(start) || !Number.isFinite(end) || start<0 || end<start || typeof text!=="string")
        throw Error("Invalid cue");
      return {start,end,text};
    });
    return {title:item.title,video:item.video || null,segments};
  });
}
