import {check,digest} from "../stream/table.js";
import {code,int,list,name,order,shape,unique} from "../stream/values.js";
export const minuteLimit=10080;

export type Stop={id:string;label:string;stepFree:boolean;minimum:number};
export type Call={stop:string;arrive:number;depart:number};
export type Trip={id:string;line:string;places:number;chairs:number;fare:number;calls:Call[]};
export type Walk={from:string;to:string;minutes:number;stepFree:boolean};
export type Source={id:string;dispatch:boolean;boarding:string[]};

function bool(value:unknown){
  check(typeof value==="boolean","boolean",0,"通达或权限标志必须是布尔值");
  return value;
}

function stop(value:unknown):Stop{
  const s=shape(value,["id","label","stepFree","minimum"]);
  return {id:code(s.id),label:name(s.label),stepFree:bool(s.stepFree),minimum:int(s.minimum,0,60)};
}

function call(value:unknown):Call{
  const c=shape(value,["stop","arrive","depart"]);
  const arrive=int(c.arrive,0,minuteLimit);
  return {stop:code(c.stop),arrive,depart:int(c.depart,arrive,minuteLimit)};
}

function trip(value:unknown,stops:Map<string,Stop>):Trip{
  const t=shape(value,["id","line","places","chairs","fare","calls"]);
  const calls=list(t.calls,32).map(call);
  check(calls.length>=2,"calls",0,"班车至少有两个站");
  unique(calls,c=>c.stop,"repeated_stop");
  for(const [i,stop] of calls.entries()){
    check(stops.has(stop.stop),"unknown_stop",0,"班车经过未登记的站点");
    if(i>0) check(calls[i-1].depart<stop.arrive,"timetable",0,"下一站到达必须晚于上站发车");
  }
  const places=int(t.places,1,150);
  return {id:code(t.id),line:code(t.line),places,chairs:int(t.chairs,0,places),fare:int(t.fare,0,10000),calls};
}

function path(value:unknown,stops:Map<string,Stop>):Walk{
  const row=shape(value,["from","to","minutes","stepFree"]);
  const from=code(row.from);
  const to=code(row.to);
  check(from!==to&&stops.has(from)&&stops.has(to),"walk_stops",0,"步行换乘站点无效");
  const stepFree=bool(row.stepFree);
  check(!stepFree||stops.get(from)!.stepFree&&stops.get(to)!.stepFree,"walk_access",0,"无障碍通道两端须可无障碍通行");
  return {from,to,minutes:int(row.minutes,1,90),stepFree};
}

function source(raw:unknown,trips:Map<string,Trip>):Source{
  const value=shape(raw,["id","dispatch","boarding"]);
  const boarding=list(value.boarding,240).map(x=>code(x));
  unique(boarding,k=>k,"boarding_duplicate");
  check(boarding.every(id=>trips.has(id)),"boarding_unknown",0,"车载来源引用未登记车次");
  return {id:code(value.id),dispatch:bool(value.dispatch),boarding:boarding.sort(order)};
}

export interface Departure {
  trip:Trip;
  index:number;
}

export class Timetable {
  readonly festival:string;
  readonly hash:string;
  private readonly stops:Map<string,Stop>;
  private readonly trips:Map<string,Trip>;
  private readonly paths:Map<string,Walk>;
  private readonly sources:Map<string,Source>;
  private readonly departures=new Map<string,Departure[]>();
  private readonly walks=new Map<string,Walk[]>();

  constructor(raw:unknown){
    const conf=shape(raw,["festival","stops","trips","walks","sources"]);
    this.festival=code(conf.festival);
    this.stops=unique(list(conf.stops,100).map(stop),v=>v.id,"stop_duplicate");
    this.trips=unique(list(conf.trips,240).map(v=>trip(v,this.stops)),v=>v.id,"trip_duplicate");
    this.paths=unique(list(conf.walks,400).map(v=>path(v,this.stops)),v=>v.from+"/"+v.to,"walk_duplicate");
    this.sources=unique(list(conf.sources,250).map(v=>source(v,this.trips)),v=>v.id,"source_duplicate");
    check(this.trips.size&&[...this.sources.values()].some(s=>s.dispatch),"dispatch_missing",0,"须登记车次和出票来源");
    for(const v of this.trips.values()){
      for(let index=0;index<v.calls.length-1;index++){
        const id=v.calls[index].stop;
        const available=this.departures.get(id)??[];
        available.push({trip:v,index});
        this.departures.set(id,available);
      }
    }
    for(const pool of this.departures.values()){
      pool.sort((a,b)=>a.trip.calls[a.index].depart-b.trip.calls[b.index].depart||order(a.trip.id,b.trip.id));
    }
    for(const v of this.paths.values()){
      const next=this.walks.get(v.from)??[];
      next.push(v);
      this.walks.set(v.from,next);
    }
    this.hash=digest(JSON.stringify(this.catalogue()));
  }

  catalogue(){
    const stable=<T extends {id:string}>(rows:Map<string,T>)=>[...rows.values()].sort((a,b)=>order(a.id,b.id));
    return {festival:this.festival,stops:stable(this.stops),trips:stable(this.trips),sources:stable(this.sources),
      walks:[...this.paths.values()].sort((a,b)=>order(a.from+"/"+a.to,b.from+"/"+b.to))};
  }

  stop(id:string,at=0){
    const result=this.stops.get(id);
    check(result,"unknown_stop",at,"找不到该站点");
    return result;
  }

  trip(id:string,at=0){
    const result=this.trips.get(id);
    check(result,"unknown_trip",at,"找不到该车次");
    return result;
  }

  origin(id:string,at=0){
    const result=this.sources.get(id);
    check(result,"unknown_source",at,"找不到资料来源");
    return result;
  }

  walking(id:string){
    return this.walks.get(id)??[];
  }

  next(id:string,earliest:number){
    const items=this.departures.get(id)??[];
    let lo=0;
    let hi=items.length;
    while(lo<hi){
      const middle=Math.floor((lo+hi)/2);
      const {trip,index}=items[middle];
      if(trip.calls[index].depart<earliest) lo=middle+1;
      else hi=middle;
    }
    return items.slice(lo);
  }
}
