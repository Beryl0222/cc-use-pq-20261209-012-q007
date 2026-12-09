import {check,digest} from "../stream/table.js";
import {code,list,name,order,shape,unique} from "../stream/values.js";
import {type Intake} from "./intake.js";

function claim(value:unknown){
  const row=shape(value,["number","ticket","trip","message"]);
  return {number:code(row.number),ticket:code(row.ticket),trip:code(row.trip),message:name(row.message)};
}

export function claims(raw:unknown){
  const value=shape(raw,["label","claims"]);
  const items=list(value.claims,1000).map(claim);
  check(items.length,"claims_empty",0,"没有要核对的上下车异议");
  unique(items,row=>row.number,"claim_id");
  return {label:name(value.label),claims:items.sort((a,b)=>order(a.number,b.number))};
}

export function disputes(data:Intake,request:ReturnType<typeof claims>){
  const decision=request.claims.map(item=>{
    data.desk.schedule.trip(item.trip);
    const ticket=data.desk.tickets.byId.get(item.ticket);
    if(!ticket) return {claim:item,status:"unknown_ticket",point:null,issued:null,stop:null};
    const ride=ticket.itinerary.find(row=>row.segment.trip===item.trip);
    if(!ride) return {claim:item,status:"unassigned_trip",point:null,issued:ticket.issue,stop:null};
    return {claim:item,status:ride.state,point:ride.evidence,issued:ticket.issue,stop:ride.from};
  });
  return {label:request.label,decision,open:decision.filter(r=>r.status==="reserved").map(r=>r.claim.number),fault:data.fault};
}

export function sealDisputes(data:Intake,request:ReturnType<typeof claims>){
  const review=disputes(data,request);
  check(!review.fault&&!review.open.length,"dispute_pending",0,"资料不完整或仍有异议待确认");
  const body={version:1,input:data.sha256,schedule:data.desk.schedule.hash,review};
  return {...body,signature:digest(JSON.stringify(body))};
}

export function verifyDisputes(data:Intake,request:ReturnType<typeof claims>,raw:unknown){
  const value=shape(raw,["version","input","schedule","review","signature"]);
  const actual=sealDisputes(data,request);
  check(value.input===actual.input&&value.schedule===actual.schedule,"dispute_source",0,"异议核定采用不同资料");
  check(JSON.stringify(value)===JSON.stringify(actual),"dispute_integrity",0,"异议核定结果无法复算");
  return {verified:true,claims:actual.review.decision.length,signature:actual.signature};
}
