import {minuteLimit,type Timetable,type Walk} from "./timetable.js";
import {type Leg,type Loads,type Load} from "../ride/capacity.js";
import {check} from "../stream/table.js";
import {int,order} from "../stream/values.js";

export type Search={from:string;to:string;after:number;by:number;load:Load};
export type Ride={segment:Leg;from:string;to:string;depart:number;arrive:number;fare:number;transfer:Walk|null};
export type Plan={rides:Ride[];arrive:number;fare:number;minutesOnFoot:number};

function key(items:Ride[]){
  return items.map(row=>row.segment.trip+"/"+row.segment.first+"/"+row.segment.last).join("|");
}

function rank(a:Plan,b:Plan){
  return a.arrive-b.arrive||a.rides.length-b.rides.length||a.minutesOnFoot-b.minutesOnFoot||
    a.fare-b.fare||order(key(a.rides),key(b.rides));
}

export function paths(schedule:Timetable,loads:Loads,request:Search,limit=1){
  const {from,to,after,by,load}=request;
  int(after,0,minuteLimit-1);
  int(by,1,minuteLimit);
  int(limit,1,20);
  int(load.places,1,30);
  int(load.chairs,0,load.places);
  check(from!==to&&after<by,"journey_bounds",0,"起终站或旅行时限无效");
  const origin=schedule.stop(from);
  const destination=schedule.stop(to);
  if(load.chairs&&(!origin.stepFree||!destination.stepFree)) return [];
  const results:Plan[]=[];
  let work=0;
  function visit(stop:string,at:number,rides:Ride[],used:Set<string>,walked:number){
    const choices:{stop:string;window:number;walk:Walk|null}[]=[{stop,window:rides.length?schedule.stop(stop).minimum:0,walk:null}];
    if(rides.length){
      for(const walk of schedule.walking(stop)){
        if(!load.chairs||walk.stepFree){
          choices.push({stop:walk.to,window:walk.minutes+schedule.stop(walk.to).minimum,walk});
        }
      }
    }
    for(const slot of choices){
      for(const {trip,index} of schedule.next(slot.stop,at+slot.window)){
        const first=trip.calls[index];
        if(first.depart>=by) break;
        if(used.has(trip.id)||load.chairs&&!schedule.stop(first.stop).stepFree) continue;
        for(let last=index+1;last<trip.calls.length;last++){
          check(++work<=180_000,"search_budget",0,"可选路线过多，请缩小出行时段");
          const end=trip.calls[last];
          if(end.arrive>by) break;
          if(load.chairs&&!schedule.stop(end.stop).stepFree) continue;
          const segment={trip:trip.id,first:index,last};
          if(!loads.fits(segment,load)) break;
          const next=[...rides,{segment,from:first.stop,to:end.stop,depart:first.depart,arrive:end.arrive,
            fare:trip.fare,transfer:slot.walk}];
          const minutes=walked+(slot.walk?.minutes??0);
          if(end.stop===to){
            results.push({rides:next,arrive:end.arrive,fare:next.reduce((sum,v)=>sum+v.fare,0),minutesOnFoot:minutes});
            results.sort(rank);
            if(results.length>limit) results.pop();
          }else if(next.length<3&&(!results[limit-1]||end.arrive<results[limit-1].arrive)){
            used.add(trip.id);
            visit(end.stop,end.arrive,next,used,minutes);
            used.delete(trip.id);
          }
        }
      }
    }
  }
  visit(from,after,[],new Set(),0);
  return results;
}
