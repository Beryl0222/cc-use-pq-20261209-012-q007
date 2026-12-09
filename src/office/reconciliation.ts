import {check,type Point} from "../stream/table.js";
import {code,int,list,name,order,shape,unique} from "../stream/values.js";
import {type Intake} from "./intake.js";

export function observed(raw:unknown){
  const data=shape(raw,["name","counts"]);
  const counts=list(data.counts,2000).map(value=>{
    const row=shape(value,["trip","stop","people","chairs"]);
    const people=int(row.people,0,100_000);
    return {trip:code(row.trip),stop:code(row.stop),people,chairs:int(row.chairs,0,people)};
  });
  unique(counts,item=>item.trip+"/"+item.stop,"count_duplicate");
  return {name:name(data.name),counts};
}

export function reconcile(source:Intake,observation:ReturnType<typeof observed>){
  const service=source.desk.schedule;
  const expected=new Map<string,{trip:string;stop:string;people:number;chairs:number;points:Point[]}>();
  for(const ticket of source.desk.tickets.byId.values()){
    for(const ride of ticket.itinerary){
      if(ride.state!=="boarded") continue;
      const key=ride.segment.trip+"/"+ride.from;
      const row=expected.get(key)??{trip:ride.segment.trip,stop:ride.from,people:0,chairs:0,points:[]};
      row.people+=ticket.load.places;
      row.chairs+=ticket.load.chairs;
      if(ride.evidence) row.points.push(ride.evidence);
      expected.set(key,row);
    }
  }
  const result=[];
  for(const row of observation.counts){
    const trip=service.trip(row.trip);
    check(trip.calls.slice(0,-1).some(c=>c.stop===row.stop),"count_stop",0,"实点站不在此车次的上车清单");
    const key=row.trip+"/"+row.stop;
    const before=expected.get(key);
    const people=(before?.people??0)-row.people;
    const chairs=(before?.chairs??0)-row.chairs;
    result.push({trip:row.trip,stop:row.stop,boarded:before?.people??0,counted:row.people,
      difference:{people,chairs},status:people||chairs?"different":"matched",proof:before?.points??[]});
    expected.delete(key);
  }
  for(const row of expected.values()){
    result.push({trip:row.trip,stop:row.stop,boarded:row.people,counted:null,
      difference:{people:row.people,chairs:row.chairs},status:"missing_count",proof:row.points});
  }
  result.sort((a,b)=>order(a.trip,b.trip)||order(a.stop,b.stop));
  return {name:observation.name,complete:!source.fault&&result.every(row=>row.status==="matched"),result};
}

export function receipts(source:Intake,offset:number,length:number,origin?:string){
  int(offset,0,source.length);
  int(length,1,100);
  if(origin) source.desk.schedule.origin(origin);
  const rows=source.desk.history().filter(row=>row.first.from>=offset&&(!origin||row.source===origin));
  return {receipts:rows.slice(0,length),next:rows[length]?.first.from??null,fault:source.fault};
}

export function scope(source:Intake,from:number,to:number){
  int(from,0,source.length);
  int(to,from+1,source.length);
  const bundles=source.desk.history().filter(b=>b.first.from<to&&from<b.last.to);
  return {from,to,bundles,length:source.length,fault:source.fault};
}
