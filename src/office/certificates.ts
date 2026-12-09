import {check,digest} from "../stream/table.js";
import {code,name,shape} from "../stream/values.js";
import {type Intake} from "./intake.js";
import {type Ticket} from "../ride/tickets.js";

export function selection(raw:unknown){
  const v=shape(raw,["title","party"]);
  return {title:name(v.title),party:v.party===null?null:code(v.party)};
}

function entry(ticket:Ticket){
  return {id:ticket.id,party:ticket.party,from:ticket.origin,to:ticket.destination,price:ticket.price,
    status:ticket.status,passengers:ticket.load.places,chairs:ticket.load.chairs,
    legs:ticket.itinerary.map(coupon=>({trip:coupon.segment.trip,from:coupon.from,to:coupon.to,
      departure:coupon.depart,arrival:coupon.arrive,state:coupon.state,proof:coupon.evidence})),
    issued:ticket.issue,latest:ticket.change};
}

export function manifest(data:Intake,filter:ReturnType<typeof selection>){
  const tickets=[...data.desk.tickets.byId.values()].filter(t=>!filter.party||t.party===filter.party);
  return {filter,tickets:tickets.map(entry),
    counts:{issued:tickets.length,complete:tickets.filter(t=>t.status==="complete").length,
      unused:tickets.filter(t=>t.status==="cancelled"||t.status==="missed").length,
      open:tickets.filter(t=>t.status==="open").length},
    travelFare:tickets.flatMap(t=>t.itinerary).filter(c=>c.state==="boarded").reduce((n,c)=>n+c.fare,0)};
}

export function publish(data:Intake,filter:ReturnType<typeof selection>){
  check(!data.fault,"partial",data.parsed,"接驳资料不完整，不能签发核账凭单");
  const draft=manifest(data,filter);
  check(draft.counts.issued>0&&draft.counts.open===0,"unsettled",0,"没有可结账的行程或仍有票段未结束");
  const result={version:1,festival:data.desk.schedule.festival,schedule:data.desk.schedule.hash,
    input:{length:data.length,sha256:data.sha256},...draft};
  return {...result,signature:digest(JSON.stringify(result))};
}

export function verify(data:Intake,raw:unknown){
  const v=shape(raw,["version","festival","schedule","input","filter","tickets","counts","travelFare","signature"]);
  const source=shape(v.input,["length","sha256"]);
  check(source.length===data.length&&source.sha256===data.sha256,"receipt_input",0,"凭单来自另一份运营资料");
  check(data.desk.schedule.hash===v.schedule,"receipt_schedule",0,"凭单来自另一版班车登记");
  const expected=publish(data,selection(v.filter));
  check(JSON.stringify(expected)===JSON.stringify(v),"receipt_integrity",0,"核账凭单无法按原营业事实复算");
  return {verified:true,tickets:expected.counts.issued,signature:expected.signature};
}
