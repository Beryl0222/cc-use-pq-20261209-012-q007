import test from "node:test";
import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {join} from "node:path";
import {mkdtemp,rm,writeFile,readFile} from "node:fs/promises";
import {tmpdir} from "node:os";

const run=promisify(execFile);

const setup={
  gates:[
    {id:"wide",label:"宽口（无障碍）",stepFree:true},
    {id:"near",label:"近口（临时候车）",stepFree:false}
  ],
  doors:[
    {id:"W1",gate:"wide",trip:"Shuttle",depart:30,capacity:2},
    {id:"N1",gate:"near",trip:"Shuttle",depart:25,capacity:2}
  ],
  shards:4
};

const events={events:[
  {kind:"arrive",eventId:"E1",ticket:"Alpha",gate:"wide",trip:"Shuttle",at:1,evidence:"到站登记 Alpha"},
  {kind:"arrive",eventId:"E2",ticket:"Beta",gate:"near",trip:"Shuttle",at:2,evidence:"到站登记 Beta"},
  {kind:"switch",eventId:"E3",ticket:"Alpha",from:"wide",to:"near",trip:"Shuttle",at:4,
   mode:"conditional",ttlMinutes:8,evidence:"Alpha 申请换到近口"},
  {kind:"redeem",eventId:"E4",ticket:"Alpha",gate:"near",door:"N1",at:9,evidence:"近口核销 Alpha"},
  {kind:"redeem",eventId:"E5",ticket:"Beta",gate:"near",door:"N1",at:10,evidence:"近口核销 Beta"},
  // 重传：同一事件号完全一致，应记为重复而不改变状态。
  {kind:"redeem",eventId:"E5",ticket:"Beta",gate:"near",door:"N1",at:10,evidence:"近口核销 Beta"}
]};

const counts={name:"点客员现场核对",counts:[
  {gate:"near",door:"N1",people:2},
  {gate:"wide",door:"W1",people:0}
]};

await test("入口承诺 CLI 端到端办理、点客与封口复算",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"gate-"));
  try{
    const setupPath=join(dir,"setup.json");
    const eventsPath=join(dir,"events.json");
    const countPath=join(dir,"counts.json");
    const sealPath=join(dir,"seal.json");
    await writeFile(setupPath,JSON.stringify(setup));
    await writeFile(eventsPath,JSON.stringify(events));
    await writeFile(countPath,JSON.stringify(counts));
    const cli=(name:string,extra:string[]=[])=>
      run(process.execPath,["dist/src/cli.js",name,"--setup",setupPath,"--events",eventsPath,...extra]);
    const applied=JSON.parse((await cli("gate-apply")).stdout);
    assert.equal(applied.accepted,5);
    assert.equal(applied.duplicates,1);

    const snap=JSON.parse((await cli("gate-snapshot",["--at","10"])).stdout);
    const near=snap.gates.find((g:{gate:string})=>g.gate==="near");
    const wide=snap.gates.find((g:{gate:string})=>g.gate==="wide");
    assert.equal(near.boarded,2);
    assert.equal(wide.boarded,0);
    assert.equal(wide.confirmed,0);

    const head=JSON.parse((await cli("gate-headcount")).stdout);
    const n1=head.headcount.find((r:{door:string})=>r.door==="N1");
    assert.deepEqual(n1.tickets,["Alpha","Beta"]);
    assert.equal(n1.redeemed,2);

    const reconcile=JSON.parse((await cli("gate-reconcile",["--request",countPath])).stdout);
    assert.equal(reconcile.complete,true);

    const sealed=JSON.parse((await cli("gate-seal",["--output",sealPath])).stdout);
    const verified=JSON.parse((await cli("gate-verify",["--report",sealPath])).stdout);
    assert.equal(verified.verified,true);
    assert.equal(verified.signature,sealed.signature);
    const onDisk=JSON.parse(await readFile(sealPath,"utf8"));
    assert.equal(onDisk.signature,sealed.signature);
  }finally{
    await rm(dir,{recursive:true,force:true});
  }
});
