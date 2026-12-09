import {type Intake} from "./intake.js";
import {order} from "../stream/values.js";
import {int,code} from "../stream/values.js";
import {check} from "../stream/table.js";
import {minuteLimit} from "../network/timetable.js";
import {type Coupon,type Ticket} from "../ride/tickets.js";

export function crowd(data:Intake,from:number,until:number){
  int(from,0,minuteLimit);
  int(until,from+1,minuteLimit);
  const schedule=data.desk.schedule;
  const loads=data.desk.tickets.loads;
  const rows=[];
  for(const trip of schedule.catalogue().trips){
    const occupancy=loads.report(trip);
    const segments=trip.calls.flatMap((call,i)=>{
      if(i===trip.calls.length-1||call.depart<from||call.depart>=until) return [];
      return [{departure:call.depart,arrival:trip.calls[i+1].arrive,...occupancy[i]}];
    });
    if(segments.length){
      rows.push({trip:trip.id,line:trip.line,segments,totalPlaces:trip.places,totalChairs:trip.chairs,
        fullSegments:segments.filter(s=>!s.room.places).length,
        noChairSegments:segments.filter(s=>!s.room.chairs).length});
    }
  }
  return {from,until,rows,fault:data.fault};
}

export function station(data:Intake,id:string,from:number,until:number){
  int(from,0,minuteLimit);
  int(until,from+1,minuteLimit);
  const schedule=data.desk.schedule;
  const stop=schedule.stop(id);
  const departure=[];
  for(const {trip,index} of schedule.next(id,from)){
    const current=trip.calls[index];
    if(current.depart>=until) break;
    const next=trip.calls[index+1];
    const room=data.desk.tickets.loads.room({trip:trip.id,first:index,last:index+1});
    departure.push({trip:trip.id,line:trip.line,depart:current.depart,next:next.stop,arrive:next.arrive,
      room,canUseChair:stop.stepFree&&room.chairs>0});
  }
  return {stop,from,until,departure,walking:schedule.walking(id),fault:data.fault};
}

function used(ticket:Ticket){
  return ticket.itinerary.filter(coupon=>coupon.state==="boarded");
}

export function transfers(data:Intake,stop?:string){
  if(stop) data.desk.schedule.stop(stop);
  const waiting=[];
  const finished=[];
  const missed=[];
  for(const ticket of data.desk.tickets.byId.values()){
    const {itinerary}=ticket;
    for(let i=1;i<itinerary.length;i++){
      const earlier=itinerary[i-1];
      const next=itinerary[i];
      if(earlier.state!=="boarded"||stop&&next.from!==stop) continue;
      const margin=next.depart-earlier.arrive-(next.transfer?.minutes??0)-data.desk.schedule.stop(next.from).minimum;
      const row={ticket:ticket.id,previous:earlier.segment.trip,trip:next.segment.trip,stop:next.from,
        depart:next.depart,margin,proof:next.evidence};
      if(next.state==="boarded") finished.push(row);
      else if(next.state==="reserved") waiting.push(row);
      else missed.push({...row,state:next.state});
    }
  }
  const sequence=(a:{depart:number;ticket:string},b:{depart:number;ticket:string})=>
    a.depart-b.depart||order(a.ticket,b.ticket);
  return {waiting:waiting.sort(sequence),finished:finished.sort(sequence),missed:missed.sort(sequence)};
}

export function accounts(data:Intake){
  const lines=new Map<string,{line:string;boardings:number;passengers:number;chairs:number;fare:number;proof:Coupon["evidence"][]}>();
  for(const t of data.desk.tickets.byId.values()){
    for(const coupon of used(t)){
      const line=data.desk.schedule.trip(coupon.segment.trip).line;
      const row=lines.get(line)??{line,boardings:0,passengers:0,chairs:0,fare:0,proof:[]};
      row.boardings++;
      row.passengers+=t.load.places;
      row.chairs+=t.load.chairs;
      row.fare+=coupon.fare;
      row.proof.push(coupon.evidence);
      lines.set(line,row);
    }
  }
  return [...lines.values()].sort((a,b)=>order(a.line,b.line));
}

export function journeyCompare(a:Intake,b:Intake,raw:string){
  const ticket=code(raw);
  const one=a.desk.tickets.get(ticket);
  const two=b.desk.tickets.get(ticket);
  check(a.desk.schedule.hash===b.desk.schedule.hash,"schedule",0,"只能比较相同班车登记下的同号凭单");
  check(!a.fault&&!b.fault,"comparison_partial",0,"仅能比较已完整接收的凭单");
  const line=(ride:Coupon)=>({trip:ride.segment.trip,from:ride.from,to:ride.to,state:ride.state,usedAt:ride.usedAt,proof:ride.evidence});
  const rows=Array.from({length:Math.max(one.itinerary.length,two.itinerary.length)},(_,i)=>{
    const first=one.itinerary[i],last=two.itinerary[i];
    return {leg:i+1,first:first?line(first):null,last:last?line(last):null,
      same:Boolean(first&&last&&first.segment.trip===last.segment.trip&&first.from===last.from&&first.to===last.to&&
        first.state===last.state&&first.usedAt===last.usedAt)};
  });
  return {ticket,changed:one.status!==two.status||rows.some(row=>!row.same),rows};
}
