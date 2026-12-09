import {check,digest} from "../stream/table.js";
import {code,int,list,name,order,shape,unique} from "../stream/values.js";
import {type Intake} from "./intake.js";
import {minuteLimit} from "../network/timetable.js";

function planned(raw:unknown){
  const item=shape(raw,["trip","from","to","minimum","maximum","chairs"]);
  const max=int(item.maximum,0,150);
  return {trip:code(item.trip),from:code(item.from),to:code(item.to),
    minimum:int(item.minimum,0,max),maximum:max,chairs:int(item.chairs,0,max)};
}

export function sheet(raw:unknown){
  const value=shape(raw,["title","segments"]);
  const segments=list(value.segments,1800).map(planned);
  check(segments.length,"sheet_empty",0,"排班表没有登记区间");
  unique(segments,r=>r.trip+"/"+r.from+"/"+r.to,"sheet_duplicate");
  return {title:name(value.title),segments};
}

export function reviewSheet(source:Intake,plan:ReturnType<typeof sheet>){
  const rows=plan.segments.map(item=>{
    const trip=source.desk.schedule.trip(item.trip);
    const interval=source.desk.tickets.loads.report(trip).find(row=>row.from===item.from&&row.to===item.to);
    check(interval,"sheet_segment",0,"排班表的区间须是相邻站");
    const counted=interval.used.places;
    const awaiting=interval.reserved.places;
    const reasons=[];
    if(counted<item.minimum) reasons.push("short");
    if(counted>item.maximum) reasons.push("excess");
    if(interval.used.chairs<item.chairs) reasons.push("chairs");
    if(awaiting) reasons.push("pending");
    return {plan:item,counted,awaiting,chairsUsed:interval.used.chairs,reasons};
  });
  return {title:plan.title,rows,settled:!source.fault&&rows.every(row=>row.reasons.length===0)};
}

export function sealSheet(source:Intake,plan:ReturnType<typeof sheet>){
  const report=reviewSheet(source,plan);
  check(report.settled,"sheet_pending",0,"尚未完成排班核对");
  const body={version:1,input:source.sha256,schedule:source.desk.schedule.hash,...report};
  return {...body,signature:digest(JSON.stringify(body))};
}

export function verifySheet(source:Intake,plan:ReturnType<typeof sheet>,raw:unknown){
  const value=shape(raw,["version","input","schedule","title","rows","settled","signature"]);
  const expected=sealSheet(source,plan);
  check(JSON.stringify(expected)===JSON.stringify(value),"sheet_proof",0,"排班回执不能复算");
  return {verified:true,count:expected.rows.length,signature:expected.signature};
}

export function boardingWindow(source:Intake,from:number,to:number){
  int(from,0,minuteLimit);
  int(to,from+1,minuteLimit);
  const rows=[];
  for(const ticket of source.desk.tickets.byId.values()){
    for(const coupon of ticket.itinerary){
      if(coupon.state!=="boarded"||coupon.usedAt===null||coupon.usedAt<from||coupon.usedAt>=to) continue;
      rows.push({at:coupon.usedAt,ticket:ticket.id,trip:coupon.segment.trip,stop:coupon.from,
        passengers:ticket.load.places,chairs:ticket.load.chairs,proof:coupon.evidence});
    }
  }
  rows.sort((a,b)=>a.at-b.at||order(a.trip,b.trip)||order(a.ticket,b.ticket));
  return {from,to,rows,passengers:rows.reduce((tot,row)=>tot+row.passengers,0),
    chairBoardings:rows.reduce((tot,row)=>tot+row.chairs,0),fault:source.fault};
}
