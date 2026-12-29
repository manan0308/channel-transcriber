import assert from "node:assert/strict";
import test from "node:test";
import {channelURL,cliCommands,checkedArchive,windows,captions,subtitle,clock,normalizeSegments} from "../web/shared.js";

test("channel handles, normalized URL and ID",()=>{
  assert.equal(channelURL("@My.Channel"),"https://www.youtube.com/@My.Channel");
  assert.equal(channelURL("youtube.com/@MyChannel/videos?view=0"),"https://www.youtube.com/@MyChannel");
  const id="UC"+"A".repeat(22);
  assert.equal(channelURL("https://m.youtube.com/channel/"+id),"https://www.youtube.com/channel/"+id);
});
test("only channel paths and fixed command options reach the shell",()=>{
  for(const invalid of ["https://notyoutube.com/@Example","https://youtube.com/watch?v=abc",
    "@abc'; echo bad","@foo\nrm -rf","https://www.youtube.com/@foo%2Fbar","@$(id)",
    "https://youtube.com/@foo/../../bad","file:///etc/passwd"]) assert.throws(()=>channelURL(invalid));
  const options={url:"@Yes",platform:"sh",quantity:"",model:"base",language:"hi"};
  assert.throws(()=>cliCommands({...options,model:"base;echo x"}));
  const {run}=cliCommands(options);
  assert.match(run,/--language hi --export-zip channel.zip$/);
  assert.doesNotMatch(run,/--limit/);
  assert.match(cliCommands({...options,platform:"ps",quantity:"5"}).run,/--limit 5/);
});
test("window boundaries cover all audio without gaps",()=>{
  const samples=new Float32Array(16000*92);
  let next=0;
  for(const {start,end} of windows(samples)) {
    assert.equal(start,next);assert.ok(end-start<=16000*30 && end>start);
    next=end;
  }
  assert.equal(next,samples.length);
});
test("caption offsets, last timestamp fallback and hour formatting",()=>{
  const cues=normalizeSegments({chunks:[{text:"word",timestamp:[0,3]},{text:"again",timestamp:[3,null]}]},3600,3607);
  assert.equal(cues[1].end,3607);
  assert.equal(clock(cues[1].start),"01:00:03");
  assert.deepEqual(captions(subtitle(cues)),cues);
  assert.equal(captions("WEBVTT\n\n00:00.000 --> 00:03.100\n<b>Spoken text</b>")[0].text,"Spoken text");
  assert.throws(()=>captions("untimed words"));
});
test("archive source IDs and cue timing validated",()=>{
  const item={title:"recording",video:"abc_1234567",segments:[{start:1,end:4,text:"voice"}]};
  const check=x=>checkedArchive({version:1,items:[x]});
  assert.deepEqual(check(item),[item]);
  assert.throws(()=>check({...item,video:"https://somewhere.invalid/"}));
  assert.throws(()=>check({...item,segments:[{start:-1,end:Infinity,text:"x"}]}));
});

test("language detection considers only the language tokens in the audio scores", async()=>{
  const {likelyLanguage}=await import("../web/shared.js");
  const tokens={"<|en|>":2,"<|hi|>":3,"<|fr|>":4,"<|translate|>":1};
  assert.equal(likelyLanguage([100,50,0.2,0.9,0.3],tokens),"hi");
  assert.equal(likelyLanguage([-2,3,-1,-4,-2],tokens),"en");
  assert.throws(()=>likelyLanguage([],tokens));
});
