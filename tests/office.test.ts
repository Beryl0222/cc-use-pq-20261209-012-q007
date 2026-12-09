import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {intake} from "../src/office/intake.js";
import {extract,durable} from "../src/office/evidence.js";
import {publish,verify,manifest} from "../src/office/certificates.js";
import {reconcile,observed,receipts,scope} from "../src/office/reconciliation.js";
import {crowd,station,transfers,accounts,journeyCompare} from "../src/office/service.js";
import {accessible,rights,stranded} from "../src/office/accessibility.js";
import {sheet,reviewSheet,sealSheet,verifySheet,boardingWindow} from "../src/office/runSheet.js";
import {overview,compareTickets,expectedTickets} from "../src/office/inspect.js";
import {convert} from "../src/stream/import.js";
import {printable} from "../src/office/print.js";
import {model,times,issued,finished,boardedNorth,board,issue,cancel,note,pack,filter,folder,put} from "./fixture.js";
import {Timetable} from "../src/network/timetable.js";

test("完整接驳在任意读取块长下产生相同的可复算凭单",()=>folder(async dir=>{
  const path=await put(dir,"a",finished());
  const small=await intake(path,model(),1);
  const good=await intake(path,model(),8192);
  assert.deepEqual(overview(small),overview(good));
  const report=publish(good,filter);
  assert.deepEqual(report,publish(small,filter));
  assert.equal(report.travelFare,420);
  assert.equal(report.counts.complete,1);
  assert.equal(verify(small,report).verified,true);
  assert.equal(verify(small,report).tickets,1);
}));

test("残缺车载回执保留前段并阻止最终凭单",()=>folder(async dir=>{
  const source=finished().subarray(0,-1);
  const path=await put(dir,"truncated",source);
  const read=await intake(path,model(),3,true);
  assert.equal(read.fault?.code,"partial_row");
  assert.equal(read.desk.history().length,2);
  assert.equal(read.desk.tickets.get("Alpha").status,"open");
  assert.equal(manifest(read,filter).counts.open,1);
  assert.throws(()=>publish(read,filter),{code:"partial"});
  await assert.rejects(intake(path,model(),8192),{code:"partial_row"});
}));

test("原始范围绑定对应票段及真实字节",()=>folder(async dir=>{
  const bytes=finished();
  const path=await put(dir,"tape",bytes);
  const read=await intake(path,model(),5);
  const ticket=read.desk.tickets.get("Alpha");
  const selected=[ticket.issue,...ticket.itinerary.map(r=>r.evidence!)];
  const extracted=await extract(path,read,selected);
  assert.deepEqual(extracted.map(r=>r.fields[0]),["issue","board","board"]);
  assert.deepEqual(extracted.map(r=>r.fields[2]),["Family","Shuttle","River"]);
  assert.deepEqual(extracted.map(r=>r.point),selected);
  await assert.rejects(extract(path,read,[{...selected[0],sha256:"0".repeat(64)}]),{code:"evidence_unknown"});
  const changed=Buffer.from(bytes);
  changed[selected[0].from+6]=88;
  await put(dir,"tape",changed);
  await assert.rejects(extract(path,read,[selected[0]]),{code:"evidence_digest"});
}));

test("原凭单不能套用到另一登记或含新收件的来件",()=>folder(async dir=>{
  const path=await put(dir,"tape",finished());
  const before=await intake(path,model(),257);
  const receipt=publish(before,filter);
  const modified=structuredClone(receipt);
  modified.travelFare=0;
  assert.throws(()=>verify(before,modified),{code:"receipt_integrity"});
  const data=times();
  data.stops[0].label="南灯广场";
  const other=await intake(path,new Timetable(data));
  assert.throws(()=>verify(other,receipt),{code:"receipt_schedule"});
  const updated=await intake(await put(dir,"repeated",Buffer.concat([finished(),boardedNorth()])),model());
  assert.throws(()=>verify(updated,receipt),{code:"receipt_input"});
  assert.equal(verify(before,receipt).verified,true);
}));

test("独立实点核查查清缺登的站与原核销依据",()=>folder(async dir=>{
  const path=await put(dir,"tape",finished());
  const read=await intake(path,model(),13);
  const request=observed({name:"点客",counts:[
    {trip:"Shuttle",stop:"Gate",people:2,chairs:1},
    {trip:"River",stop:"Dock",people:1,chairs:0},
    {trip:"Direct",stop:"Gate",people:0,chairs:0}
  ]});
  const report=reconcile(read,request);
  assert.equal(report.complete,false);
  assert.deepEqual(report.result.map(row=>row.status),["matched","different","matched"]);
  const mismatch=report.result[1];
  assert.deepEqual(mismatch.difference,{people:1,chairs:1});
  assert.equal((await extract(path,read,mismatch.proof))[0].fields[2],"River");
  assert.ok(reconcile(read,observed({name:"点客",counts:request.counts.slice(0,1)})).result
    .some(row=>row.status==="missing_count"));
}));

test("候车、换乘和核销记账各自根据有效状态",()=>folder(async dir=>{
  const first=await intake(await put(dir,"first",Buffer.concat([issued(),boardedNorth()])),model());
  const second=await intake(await put(dir,"second",finished()),model());
  assert.deepEqual(transfers(first).waiting.map(row=>[row.stop,row.margin]),[["Dock",1]]);
  assert.equal(transfers(second).finished[0].ticket,"Alpha");
  assert.equal(transfers(second).waiting.length,0);
  const booked=station(first,"Dock",20,30).departure;
  assert.deepEqual(booked.map(row=>[row.trip,row.canUseChair]),[["Tight",true],["River",false]]);
  const usage=accounts(second);
  assert.deepEqual(usage.map(row=>[row.line,row.passengers,row.fare]),[["North",2,250],["River",2,170]]);
  assert.equal(crowd(second,10,11).rows[0].noChairSegments,1);
  assert.equal(journeyCompare(first,second,"Alpha").rows[1].same,false);
}));

test("已错过换乘的乘客保留最后上车证据",()=>folder(async dir=>{
  const raw=Buffer.concat([issued(),boardedNorth(),pack("Next","Desk",2,[issue("Beta",1,0,28,80)])]);
  const read=await intake(await put(dir,"missed",raw),model());
  const row=stranded(read,29)[0];
  assert.equal(row.ticket,"Alpha");
  assert.equal(row.lastKnown,"Hill");
  assert.equal(row.expectedTrip,"River");
  assert.equal(row.recorded,true);
  assert.equal(rights(read,"Alpha").legs[1].acceptedSources[0],"RiverCar");
  assert.deepEqual(accessible(read,"Hill").connections.map(r=>r.usable),[true]);
}));

test("按照真实收件位置接续、并限制来源范围",()=>folder(async dir=>{
  const read=await intake(await put(dir,"tape",finished()),model());
  const first=receipts(read,0,1);
  assert.equal(first.receipts[0].source,"Desk");
  const next=receipts(read,first.next!,10);
  assert.deepEqual(next.receipts.map(b=>b.source),["NorthCar","RiverCar"]);
  const end=next.receipts[0].last.to;
  assert.equal(scope(read,first.next!,end).bundles.length,1);
  assert.equal(receipts(read,0,2,"RiverCar").receipts.length,1);
  assert.throws(()=>receipts(read,0,5,"Missing"),{code:"unknown_source"});
}));

test("统计核定区别仍在预留和实际车载",()=>folder(async dir=>{
  const plan=sheet({title:"站点核对",segments:[
    {trip:"Shuttle",from:"Gate",to:"Hill",minimum:2,maximum:3,chairs:1},
    {trip:"River",from:"Dock",to:"Ice",minimum:2,maximum:4,chairs:1}
  ]});
  const one=await intake(await put(dir,"pending",Buffer.concat([issued(),boardedNorth()])),model());
  const two=await intake(await put(dir,"complete",finished()),model());
  assert.deepEqual(reviewSheet(one,plan).rows[1].reasons,["short","chairs","pending"]);
  assert.throws(()=>sealSheet(one,plan),{code:"sheet_pending"});
  const result=sealSheet(two,plan);
  assert.equal(verifySheet(two,plan,result).count,2);
  assert.equal(boardingWindow(two,10,26).passengers,2);
  assert.equal(boardingWindow(two,10,27).chairBoardings,2);
}));

test("转换正常入口复验冻结物理范围并避免覆盖",()=>folder(async dir=>{
  const input={batches:[
    {id:"Desk1",source:"Desk",sequence:1,rows:[issue(),note("资料\t确认")]},
    {id:"Car",source:"NorthCar",sequence:1,rows:[board("Alpha","Shuttle","Gate",10)]},
    {id:"River1",source:"RiverCar",sequence:1,rows:[board("Alpha","River","Dock",26)]}
  ]};
  const data=convert(input,model());
  assert.equal(data.bundles,3);
  const read=await intake(await put(dir,"converted",data.tape),model(),1);
  assert.equal(read.sha256,data.sha256);
  const output=printable(read,{...filter,title:"状况 <今日>"});
  assert.ok(output.text.includes("状况 &lt;今日&gt;"));
  const original=await put(dir,"occupied","原始凭单");
  await assert.rejects(durable(original,output.text),{code:"output_exists"});
  assert.equal(await readFile(original,"utf8"),"原始凭单");
  const newFile=original+"-copy";
  await durable(newFile,output.text);
  assert.equal(await readFile(newFile,"utf8"),output.text);
}));

test("预约名单对比不会把尚未到站的乘客列为已完成",()=>folder(async dir=>{
  const expected=expectedTickets({list:[
    {ticket:"Alpha",party:"Family",destination:"Ice"},
    {ticket:"Beta",party:"Family",destination:"Ice"}
  ]});
  const read=await intake(await put(dir,"tape",issued()),model());
  const diff=compareTickets(read,expected);
  assert.equal(diff.ready,false);
  assert.deepEqual(diff.tickets.map(row=>row.issues),[["open"],["ticket"]]);
  const observed=await intake(await put(dir,"done",finished()),model());
  assert.equal(compareTickets(observed,expected.slice(0,1)).ready,true);
}));


test("异议按票段事实核定，并保持来源可复算",()=>folder(async dir=>{
  const {claims,disputes,sealDisputes,verifyDisputes}=await import("../src/office/disputes.js");
  const request=claims({label:"车载台确认",claims:[
    {number:"One",ticket:"Alpha",trip:"River",message:"是否上车"},
    {number:"Two",ticket:"Alpha",trip:"Direct",message:"旅客询问另一车"}
  ]});
  const pending=await intake(await put(dir,"pending",issued()),model());
  assert.throws(()=>sealDisputes(pending,request),{code:"dispute_pending"});
  const source=await intake(await put(dir,"done",finished()),model());
  assert.deepEqual(disputes(source,request).decision.map(r=>r.status),["boarded","unassigned_trip"]);
  const final=sealDisputes(source,request);
  assert.equal(verifyDisputes(source,request,final).claims,2);
}));
