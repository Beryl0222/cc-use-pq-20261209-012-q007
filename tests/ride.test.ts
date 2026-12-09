import test from "node:test";
import assert from "node:assert/strict";
import {Timetable} from "../src/network/timetable.js";
import {paths} from "../src/network/paths.js";
import {Loads} from "../src/ride/capacity.js";
import {Workbench} from "../src/ride/ledger.js";
import {TableReader} from "../src/stream/table.js";
import {Bundles} from "../src/stream/bundle.js";
import {board,boardedNorth,cancel,finished,issue,issued,model,note,pack,times} from "./fixture.js";

function receive(input:Buffer,target=new Workbench(model())){
  const reader=new TableReader();
  const batches=new Bundles(part=>target.submit(part));
  reader.push(input,row=>batches.row(row));
  reader.finish();
  batches.finish(reader.offset);
  return target;
}

test("登记时刻、站点和来源都经过校验",()=>{
  const a=times(), b=times(), c=times();
  a.trips[0].calls[1].arrive=9;
  b.walks[0].to="Steps";
  c.sources[1].boarding=["Other"];
  assert.throws(()=>new Timetable(a),{code:"timetable"});
  assert.throws(()=>new Timetable(b),{code:"walk_access"});
  assert.throws(()=>new Timetable(c),{code:"boarding_unknown"});
  const d=times();
  d.stops.reverse();
  d.trips.reverse();
  assert.equal(new Timetable(d).hash,model().hash);
});

test("较早班次有步行时间不足时选能真正换乘的班次",()=>{
  const schedule=model();
  const loads=new Loads(id=>schedule.trip(id));
  const result=paths(schedule,loads,{from:"Gate",to:"Ice",after:1,by:55,load:{places:2,chairs:1}},3);
  assert.deepEqual(result[0].rides.map(r=>r.segment.trip),["Shuttle","River"]);
  assert.equal(result[0].arrive,34);
  assert.equal(result[0].minutesOnFoot,5);
  assert.equal(result[1].rides[0].segment.trip,"Direct");
  assert.equal(result.some(p=>p.rides.some(r=>r.segment.trip==="Tight")),false);
});

test("同车不同区间保有各自可用容量",()=>{
  const schedule=model();
  const loads=new Loads(id=>schedule.trip(id));
  const segment={trip:"Shuttle",first:0,last:1};
  const use={places:6,chairs:1};
  loads.apply({segment,use},"reserve");
  assert.equal(loads.room(segment).places,0);
  assert.equal(loads.room({trip:"Shuttle",first:1,last:2}).places,6);
  assert.equal(loads.room({trip:"Shuttle",first:0,last:2}).chairs,0);
  assert.throws(()=>loads.apply({segment,use},"reserve"),{code:"capacity"});
  loads.apply({segment,use},"board");
  assert.equal(loads.room(segment).places,0);
  assert.throws(()=>loads.apply({segment,use},"release"),{code:"load_underflow"});
});

test("无障碍资源不足时后发请求可选独立路线",()=>{
  const desk=receive(pack("One","Desk",1,[issue(),issue("Beta",1,1,2)]));
  const active=desk.tickets;
  assert.equal(active.get("Alpha").itinerary[0].segment.trip,"Shuttle");
  assert.equal(active.get("Beta").itinerary[0].segment.trip,"Direct");
  const loads=active.loads.report(desk.schedule.trip("Shuttle"));
  assert.deepEqual(loads[0].reserved,{places:2,chairs:1});
  assert.equal(loads[1].reserved.places,0);
});

test("错误车载权限及过早换乘保留原已确认记录",()=>{
  const one=issued();
  const first=boardedNorth();
  const target=receive(Buffer.concat([one,first]));
  assert.throws(()=>receive(pack("Unauth","Desk",2,[board("Alpha","River","Dock",26)]),target),{code:"onboard_source"});
  assert.throws(()=>receive(pack("Early","RiverCar",1,[board("Alpha","River","Dock",25)]),target),{code:"transfer_time"});
  assert.deepEqual(target.tickets.get("Alpha").itinerary.map(c=>c.state),["boarded","reserved"]);
  assert.equal(target.history().length,2);
  receive(pack("Okay","RiverCar",1,[board("Alpha","River","Dock",26)]),target);
  assert.equal(target.tickets.get("Alpha").status,"complete");
});

test("未确认辅助设备不进行上车核销",()=>{
  const desk=receive(issued());
  const name="Alpha";
  const noRamp=pack("North1","NorthCar",1,[board(name,"Shuttle","Gate",10,0)]);
  assert.throws(()=>receive(noRamp,desk),{code:"chair_unready"});
  const before=desk.tickets.loads.report(desk.schedule.trip("Shuttle"))[0];
  assert.equal(before.used.chairs,0);
  assert.equal(before.reserved.chairs,1);
  receive(boardedNorth(),desk);
  const after=desk.tickets.loads.report(desk.schedule.trip("Shuttle"))[0];
  assert.equal(after.used.chairs,1);
  assert.equal(after.reserved.chairs,0);
});

test("班次错过后释放后续预留而保留乘车证明",()=>{
  const desk=receive(Buffer.concat([issued(),boardedNorth(),pack("Late","Desk",2,[issue("Other",1,0,28,65)])]));
  const old=desk.tickets.get("Alpha");
  assert.equal(old.status,"missed");
  assert.deepEqual(old.itinerary.map(p=>p.state),["boarded","missed"]);
  assert.equal(desk.tickets.loads.report(desk.schedule.trip("Shuttle"))[0].used.places,2);
  assert.equal(desk.tickets.loads.report(desk.schedule.trip("River"))[0].reserved.places,0);
  assert.ok(old.itinerary[0].evidence);
  assert.equal(desk.tickets.get("Other").itinerary[0].segment.trip,"Later");
});

test("撤销未使用路线不会释放已核销资源",()=>{
  const desk=receive(Buffer.concat([issued(),boardedNorth(),pack("Stop","Desk",2,[cancel("Alpha",22)])]));
  const result=desk.tickets.get("Alpha");
  assert.equal(result.status,"cancelled");
  assert.deepEqual(result.itinerary.map(c=>c.state),["boarded","released"]);
  assert.deepEqual(desk.tickets.loads.report(desk.schedule.trip("River"))[0].room,{places:4,chairs:1});
  assert.equal(desk.tickets.loads.report(desk.schedule.trip("Shuttle"))[0].used.places,2);
});

test("批次后半项失败不会保留先前出票或消耗序号",()=>{
  const desk=receive(issued());
  const bad=pack("Desk2","Desk",2,[issue("Beta",1,0,2),issue("Alpha",1,0,2)]);
  assert.throws(()=>receive(bad,desk),{code:"ticket_exists"});
  assert.equal(desk.history().length,1);
  assert.equal(desk.tickets.byId.has("Beta"),false);
  receive(pack("Desk2","Desk",2,[issue("Beta",1,0,2)]),desk);
  assert.equal(desk.tickets.get("Beta").status,"open");
  assert.equal(desk.history().length,2);
});

test("同号合法重传不重复登记而冲突不能吞掉原记录",()=>{
  const desk=receive(Buffer.concat([finished(),boardedNorth()]));
  assert.deepEqual(desk.history().map(row=>row.status),["accepted","accepted","accepted","duplicate"]);
  assert.equal(desk.tickets.byId.size,1);
  assert.throws(()=>receive(pack("North1","NorthCar",1,[note("不一致")]),desk),{code:"bundle_conflict"});
  assert.throws(()=>receive(pack("Gap","Desk",3,[note("跳序号")]),desk),{code:"bundle_sequence"});
  assert.equal(desk.tickets.get("Alpha").status,"complete");
});
