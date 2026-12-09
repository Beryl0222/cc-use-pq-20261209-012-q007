import test from "node:test";
import assert from "node:assert/strict";
import {GateDesk,GateError,type GateConfig,type DoorConfig,type GateEvent} from "../src/gate/gate.js";

const gates:GateConfig[]=[
  {id:"wide",label:"宽口",stepFree:true},
  {id:"near",label:"近口",stepFree:false}
];
const doors:DoorConfig[]=[
  {id:"W1",gate:"wide",trip:"Shuttle",depart:30,capacity:2},
  {id:"W2",gate:"wide",trip:"Backup",depart:40,capacity:1},
  {id:"N1",gate:"near",trip:"Shuttle",depart:25,capacity:2}
];

const desk=(shards=4)=>new GateDesk(gates,doors,shards);
const arrive=(ticket:string,gate:"wide"|"near",at:number,trip="Shuttle",eventId="A-"+ticket+"-"+at):GateEvent=>
  ({kind:"arrive",eventId,ticket,gate,trip,at,evidence:"到站材料 "+ticket});
const switchEv=(ticket:string,from:"wide"|"near",to:"wide"|"near",at:number,
  extra:Partial<Extract<GateEvent,{kind:"switch"}>>={},trip="Shuttle"):GateEvent=>
  ({kind:"switch",eventId:"S-"+ticket+"-"+at,ticket,from,to,trip,at,mode:"conditional",...extra,
    evidence:"换口材料 "+ticket});
const redeem=(ticket:string,gate:"wide"|"near",door:string,at:number,eventId="R-"+ticket+"-"+at):GateEvent=>
  ({kind:"redeem",eventId,ticket,gate,door,at,evidence:"核销材料 "+ticket});

function throws(code:string,fn:()=>void){
  assert.throws(fn,(error:unknown)=>error instanceof GateError&&error.code===code,
    "应抛出 "+code);
}

test("两个入口各自登记，办理中同一旅客只保留一个确认资格",()=>{
  const d=desk();
  d.apply(arrive("Alpha","wide",1));
  d.apply(arrive("Beta","near",2));
  assert.equal(d.inspect("Alpha").gate,"wide");
  assert.equal(d.inspect("Beta").gate,"near");
  // 未走 switch 直接到另一口到站被拒，避免双口同时占位。
  throws("gate_conflict",()=>d.apply(arrive("Alpha","near",3)));
  const view=d.snapshot(10);
  const wide=view.find(v=>v.gate==="wide")!;
  const near=view.find(v=>v.gate==="near")!;
  assert.equal(wide.confirmed,1);
  assert.equal(near.confirmed,1);
});

test("条件式换口在新口暂留名额，原口仍可向别人放行直到确认",()=>{
  const d=desk();
  d.apply(arrive("Alpha","wide",1));
  d.apply(switchEv("Alpha","wide","near",5,{mode:"conditional",ttlMinutes:10}));
  const alpha=d.inspect("Alpha");
  assert.equal(alpha.gate,"wide");
  assert.equal(alpha.pending?.to,"near");
  assert.equal(alpha.pending?.provisionalUntil,15);
  let view=d.snapshot(6);
  const near=view.find(v=>v.gate==="near")!;
  assert.equal(near.provisional,1);
  assert.deepEqual(near.provisionalHolds,[{ticket:"Alpha",until:15,door:"N1"}]);
  // 暂留先扣可售名额。
  assert.equal(near.doors.find(x=>x.door==="N1")!.room,1);
  // 原口仍是确认资格、可放行。
  const wide=view.find(v=>v.gate==="wide")!;
  assert.deepEqual(wide.doors.find(x=>x.door==="W1")!.redeemable,["Alpha"]);
  // 窗口内确认核销：暂留升级，原口释放。
  d.apply(redeem("Alpha","near","N1",12));
  view=d.snapshot(12);
  assert.equal(view.find(v=>v.gate==="wide")!.confirmed,0);
  assert.equal(view.find(v=>v.gate==="near")!.boarded,1);
  assert.equal(d.inspect("Alpha").boardedGate,"near");
});

test("条件式确认超时后保留原口，新口名额释放",()=>{
  const d=desk();
  d.apply(arrive("Alpha","wide",1));
  d.apply(switchEv("Alpha","wide","near",5,{mode:"conditional",ttlMinutes:10}));
  // 跨过 ttl（15）推进，暂留失效。
  const view=d.snapshot(16);
  const near=view.find(v=>v.gate==="near")!;
  assert.equal(near.provisional,0);
  assert.equal(near.doors.find(x=>x.door==="N1")!.room,2);
  const alpha=d.inspect("Alpha");
  assert.equal(alpha.gate,"wide");
  assert.equal(alpha.pending,null);
  // 超时后再到新口核销被拒。
  throws("gate_mismatch",()=>d.apply(redeem("Alpha","near","N1",16)));
  // 原口仍可正常核销。
  d.apply(redeem("Alpha","wide","W1",17));
  assert.equal(d.inspect("Alpha").boardedGate,"wide");
});

test("hold 模式保留原口直到新口确认，新口暂不占名额",()=>{
  const d=desk();
  d.apply(arrive("Alpha","wide",1));
  d.apply(switchEv("Alpha","wide","near",5,{mode:"hold"}));
  const view=d.snapshot(6);
  const near=view.find(v=>v.gate==="near")!;
  assert.equal(near.pendingIn,1);
  assert.equal(near.provisional,0);
  assert.equal(near.doors.find(x=>x.door==="N1")!.room,2);
  // hold 期间新口不能直接核销。
  throws("gate_pending",()=>d.apply(redeem("Alpha","near","N1",7)));
  // 原子确认换口后再核销。
  d.apply(switchEv("Alpha","wide","near",8,{mode:"hold",confirm:true}));
  assert.equal(d.inspect("Alpha").gate,"near");
  d.apply(redeem("Alpha","near","N1",9));
  assert.equal(d.inspect("Alpha").boarded,true);
});

test("换口核实合格车门及原座位承诺",()=>{
  const d=desk();
  d.apply(arrive("Alpha","wide",1,"Shuttle"));
  // 新口没有该车次的合格车门。
  d.apply(arrive("Gamma","wide",2,"Backup"));
  throws("gate_door",()=>d.apply(switchEv("Gamma","wide","near",3,{mode:"hold"},"Backup")));
  // 多车门时换口须显式指定承诺车门。
  const twoDoors=new GateDesk(gates,[
    {id:"W1",gate:"wide",trip:"Shuttle",depart:30,capacity:2},
    {id:"W3",gate:"wide",trip:"Shuttle",depart:35,capacity:2},
    {id:"N1",gate:"near",trip:"Shuttle",depart:25,capacity:2}],4);
  twoDoors.apply(arrive("Beta","near",1));
  throws("door_ambiguous",()=>twoDoors.apply(switchEv("Beta","near","wide",2,{mode:"conditional",ttlMinutes:5})));
  twoDoors.apply(switchEv("Beta","near","wide",2,{mode:"conditional",ttlMinutes:5,door:"W3"}));
  // 核销车门必须与承诺一致。
  throws("door_commitment",()=>twoDoors.apply(redeem("Beta","wide","W1",4)));
  twoDoors.apply(redeem("Beta","wide","W3",4));
  assert.equal(twoDoors.inspect("Beta").boardedDoor,"W3");
});

test("已上车事实持续有效，任何口都不能重复核销",()=>{
  const d=desk();
  d.apply(arrive("Alpha","wide",1));
  d.apply(redeem("Alpha","wide","W1",10));
  throws("already_boarded",()=>d.apply(arrive("Alpha","near",11)));
  throws("already_boarded",()=>d.apply(switchEv("Alpha","wide","near",11,{mode:"hold"})));
  throws("double_redeem",()=>d.apply(redeem("Alpha","near","N1",12)));
  // 同口同车门重复核销是新的核销材料，幂等且仍只计一次。
  assert.doesNotThrow(()=>d.apply(redeem("Alpha","wide","W1",13)));
  assert.equal(d.headcount().reduce((n,r)=>n+r.redeemed,0),1);
});

test("到站、换口、核销材料先后到达都收敛到同一结束状态",()=>{
  // 乱序 A：先到换口再补到站，因旅客未知被拒，补到站后重新办理。
  const a=desk();
  throws("passenger_unknown",()=>a.apply(switchEv("Alpha","wide","near",5,{mode:"hold"})));
  a.apply(arrive("Alpha","wide",1));
  a.apply(switchEv("Alpha","wide","near",5,{mode:"hold",confirm:true}));
  a.apply(redeem("Alpha","near","N1",9));
  // 乱序 B：核销材料先于到站被拒，材料补齐后成功。
  const b=desk();
  throws("passenger_unknown",()=>b.apply(redeem("Alpha","near","N1",9)));
  b.apply(arrive("Alpha","near",1));
  b.apply(redeem("Alpha","near","N1",9));
  assert.deepEqual(a.seal().headcount,b.seal().headcount);
  assert.equal(a.inspect("Alpha").boardedDoor,b.inspect("Alpha").boardedDoor);
});

test("事件号重传幂等，冲突重传不吞掉原记录",()=>{
  const d=desk();
  const first=arrive("Alpha","wide",1);
  d.apply(first);
  const dup=d.apply({...first});
  assert.equal(dup.duplicate,true);
  // 同事件号但内容不同。
  const conflicted:GateEvent={kind:"arrive",eventId:first.eventId,ticket:first.ticket,
    gate:"near",trip:"Shuttle",at:first.at,evidence:first.evidence};
  throws("event_conflict",()=>d.apply(conflicted));
  assert.equal(d.inspect("Alpha").gate,"wide");
  assert.equal(d.events().length,1);
});

test("分片把同一票号固定到同片，不同片独立且不重复计人",()=>{
  const d=desk(8);
  const seen=new Map<number,string[]>();
  for(const ticket of ["Alpha","Beta","Gamma","Delta","Echo"]){
    const r=d.apply(arrive(ticket,"wide",1));
    const list=seen.get(r.shard)??[];
    list.push(ticket);
    seen.set(r.shard,list);
  }
  // 同一票号始终固定到同一分片。
  assert.equal(d.apply(arrive("Alpha","wide",2)).shard,
    [...seen.entries()].find(([,tickets])=>tickets.includes("Alpha"))![0]);
  assert.ok(seen.size>=1);
  // 两片分别核销，点客按唯一旅客统计。
  d.apply(redeem("Alpha","wide","W1",10));
  d.apply(redeem("Beta","wide","W1",11));
  const rows=d.headcount();
  assert.deepEqual(rows.find(r=>r.door==="W1")!.tickets,["Alpha","Beta"]);
  assert.equal(rows.reduce((n,r)=>n+r.redeemed,0),2);
});

test("点客员结账不把两个入口的候车都算上车",()=>{
  const d=desk();
  d.apply(arrive("Alpha","wide",1));
  d.apply(arrive("Beta","near",1));
  d.apply(arrive("Gamma","wide",2));
  // Alpha 条件式换到近口并核销；Gamma 仍在宽口候车。
  d.apply(switchEv("Alpha","wide","near",3,{mode:"conditional",ttlMinutes:8}));
  d.apply(redeem("Alpha","near","N1",8));
  d.apply(redeem("Beta","near","N1",9));
  const head=d.headcount();
  const near=head.find(r=>r.door==="N1")!;
  assert.deepEqual(near.tickets,["Alpha","Beta"]);
  assert.equal(near.redeemed,2);
  const wide=head.find(r=>r.door==="W1")!;
  assert.equal(wide.redeemed,0);
  // 点客口径：实点 2 与核销 2 相符；候车的 Gamma 不算上车。
  const ok=d.reconcile([{gate:"near",door:"N1",people:2},{gate:"wide",door:"W1",people:0}]);
  assert.equal(ok.complete,true);
  const bad=d.reconcile([{gate:"near",door:"N1",people:3}]);
  assert.equal(bad.complete,false);
  assert.equal(bad.result[0].status,"different");
});

test("重复确认与数据切块不改变结束状态、封口或可售区间",()=>{
  const build=(replay:boolean)=>{
    const d=desk(4);
    const events:GateEvent[]=[
      arrive("Alpha","wide",1),
      switchEv("Alpha","wide","near",4,{mode:"conditional",ttlMinutes:8}),
      redeem("Alpha","near","N1",9)
    ];
    for(const e of events) d.apply(e);
    if(replay) for(const e of events) d.apply(e);
    return d;
  };
  const one=build(false);
  const two=build(true);
  assert.deepEqual(one.seal(),two.seal());
  // 不同分片数（切块）下，同一事件流的点客结果一致。
  const cut=new GateDesk(gates,doors,1);
  for(const e of [
    arrive("Alpha","wide",1),
    switchEv("Alpha","wide","near",4,{mode:"conditional",ttlMinutes:8}),
    redeem("Alpha","near","N1",9)]) cut.apply(e);
  assert.deepEqual(cut.headcount(),one.headcount());
  assert.equal(one.verify(one.seal()).verified,true);
  const tampered=one.seal();
  (tampered as {events:number}).events=999;
  throws("seal_integrity",()=>one.verify(tampered));
});

test("容量与发车时限约束可售区间和核销",()=>{
  const smallDoors:DoorConfig[]=[
    {id:"N1",gate:"near",trip:"Shuttle",depart:25,capacity:1},
    {id:"W1",gate:"wide",trip:"Shuttle",depart:30,capacity:2}
  ];
  const small=new GateDesk(gates,smallDoors,4);
  small.apply(arrive("Alpha","near",1));
  small.apply(arrive("Beta","near",2));
  const view=small.snapshot(3);
  const n1=view.find(v=>v.gate==="near")!.doors.find(d=>d.door==="N1")!;
  assert.equal(n1.confirmed,2);
  assert.equal(n1.room,0);
  // 晚于发车不能核销。
  small.apply(arrive("Gamma","wide",3));
  throws("door_departed",()=>small.apply(redeem("Gamma","wide","W1",31)));
});

test("同一旅客的材料允许先后到达，分片不因时刻倒退拒收",()=>{
  const d=desk(1);
  // 先到较晚的核销材料（旅客未知先拒），再补较早的到站与换口，最后核销成功。
  throws("passenger_unknown",()=>d.apply(redeem("Alpha","near","N1",20)));
  d.apply(arrive("Alpha","wide",10));
  d.apply(switchEv("Alpha","wide","near",12,{mode:"hold",confirm:true}));
  d.apply(redeem("Alpha","near","N1",20));
  assert.equal(d.inspect("Alpha").boarded,true);
  // 另一旅客更早时刻的材料在不同票号上也可正常接收。
  assert.doesNotThrow(()=>d.apply(arrive("Beta","wide",5)));
});

test("进行中的换口不能重复办理，原口与目标口字段都受校验",()=>{
  const d=desk();
  d.apply(arrive("Alpha","wide",1));
  d.apply(switchEv("Alpha","wide","near",4,{mode:"hold"}));
  throws("switch_in_flight",()=>d.apply(switchEv("Alpha","wide","near",5,{mode:"hold"})));
  // 原口写错。
  throws("gate_from",()=>d.apply(switchEv("Alpha","near","wide",6,{mode:"hold"})));
  // 同口换口无意义。
  throws("gate_same",()=>d.apply({
    kind:"switch",eventId:"S-same",ticket:"Alpha",from:"wide",to:"wide",trip:"Shuttle",
    at:6,mode:"hold",evidence:"x"}));
});

test("条件式窗口内核销才落定，窗口边界按严格大于判定",()=>{
  const d=desk();
  d.apply(arrive("Alpha","wide",1));
  d.apply(switchEv("Alpha","wide","near",10,{mode:"conditional",ttlMinutes:5}));
  // until=15；恰好 15 已超时。
  throws("provisional_expired",()=>d.apply(redeem("Alpha","near","N1",15)));
  // 超时回退后状态干净，可重新办理。
  assert.equal(d.inspect("Alpha").pending,null);
  d.apply(switchEv("Alpha","wide","near",16,{mode:"conditional",ttlMinutes:10}));
  assert.doesNotThrow(()=>d.apply(redeem("Alpha","near","N1",17)));
  assert.equal(d.inspect("Alpha").boardedGate,"near");
});

test("乱序重放整段事件流得到相同封口，与顺序交付一致",()=>{
  const stream:GateEvent[]=[
    arrive("Alpha","wide",1),
    arrive("Beta","near",1),
    switchEv("Alpha","wide","near",4,{mode:"conditional",ttlMinutes:8}),
    redeem("Alpha","near","N1",9),
    redeem("Beta","near","N1",10)
  ];
  const ordered=desk();
  for(const e of stream) ordered.apply(e);
  // 打乱交付顺序；前置条件不满足的材料先被拒，补齐后重放，最终事实一致。
  const shuffled=desk();
  const reversed=[...stream].reverse();
  for(const e of reversed){
    try{shuffled.apply(e);}catch{/* 前置材料未到，稍后重放 */}
  }
  for(const e of stream) shuffled.apply(e);
  assert.deepEqual(shuffled.seal().headcount,ordered.seal().headcount);
});

test("入口登记本身受校验：两口齐全、车门挂接合法、分片受限",()=>{
  throws("gate_config",()=>new GateDesk([{id:"wide",label:"宽",stepFree:true}],doors,4));
  const zeroCapacity:DoorConfig={id:"X",gate:"wide",trip:"T",depart:10,capacity:0};
  throws("door_config",()=>new GateDesk(gates,[zeroCapacity],4));
  const dangling:DoorConfig={id:"X",gate:"near",trip:"T",depart:10,capacity:1};
  (dangling as {gate:string}).gate="middle";
  throws("door_config",()=>new GateDesk(gates,[dangling],4));
  throws("shard_config",()=>new GateDesk(gates,doors,0));
  throws("shard_config",()=>new GateDesk(gates,doors,65));
});
