import {type Trip} from "../network/timetable.js";
import {check} from "../stream/table.js";
export type Leg={trip:string;first:number;last:number};
export type Load={places:number;chairs:number};
type Reservation={segment:Leg;use:Load};
type Mode="reserve"|"release"|"board";

function counts(size:number){
  return Array.from({length:size},()=>({places:0,chairs:0}));
}

function handle(list:Load[],units:Load,leg:Leg,delta:number){
  for(let i=leg.first;i<leg.last;i++){
    list[i].places+=delta*units.places;
    list[i].chairs+=delta*units.chairs;
  }
}

export class Loads {
  private readonly reserved=new Map<string,Load[]>();
  private readonly used=new Map<string,Load[]>();

  constructor(private readonly lookup:(id:string)=>Trip){}

  clone(){
    const cloned=new Loads(this.lookup);
    for(const [id,items] of this.reserved) cloned.reserved.set(id,items.map(item=>({...item})));
    for(const [id,items] of this.used) cloned.used.set(id,items.map(item=>({...item})));
    return cloned;
  }

  private array(from:Map<string,Load[]>, trip:Trip){
    const values=from.get(trip.id)??counts(trip.calls.length-1);
    from.set(trip.id,values);
    return values;
  }

  room(leg:Leg){
    const trip=this.lookup(leg.trip);
    this.requireLeg(trip,leg);
    const booked=this.reserved.get(trip.id);
    const used=this.used.get(trip.id);
    let places=trip.places;
    let chairs=trip.chairs;
    for(let i=leg.first;i<leg.last;i++){
      places=Math.min(places,trip.places-(booked?.[i].places??0)-(used?.[i].places??0));
      chairs=Math.min(chairs,trip.chairs-(booked?.[i].chairs??0)-(used?.[i].chairs??0));
    }
    return {places,chairs};
  }

  fits(leg:Leg,required:Load){
    const room=this.room(leg);
    return required.places<=room.places&&required.chairs<=room.chairs;
  }

  private requireLeg(trip:Trip,leg:Leg){
    check(Number.isInteger(leg.first)&&Number.isInteger(leg.last)&&leg.first>=0&&leg.last<trip.calls.length&&leg.last>leg.first,
      "segment",0,"车次站点范围无效");
  }

  apply(reservation:Reservation,mode:Mode){
    const {segment,use}=reservation;
    const trip=this.lookup(segment.trip);
    this.requireLeg(trip,segment);
    check(use.places>=1&&use.chairs>=0&&use.chairs<=use.places,"load_units",0,"预留席位数量无效");
    const booked=this.array(this.reserved,trip);
    if(mode==="reserve"){
      check(this.fits(segment,use),"capacity",0,"没有足够的区间席位");
      handle(booked,use,segment,1);
      return;
    }
    for(let i=segment.first;i<segment.last;i++){
      check(booked[i].places>=use.places&&booked[i].chairs>=use.chairs,"load_underflow",0,"核销或释放超过预留");
    }
    handle(booked,use,segment,-1);
    if(mode==="board") handle(this.array(this.used,trip),use,segment,1);
  }

  report(trip:Trip){
    const reserved=this.reserved.get(trip.id);
    const used=this.used.get(trip.id);
    return trip.calls.slice(0,-1).map((call,i)=>({from:call.stop,to:trip.calls[i+1].stop,
      reserved:reserved?.[i]??{places:0,chairs:0},used:used?.[i]??{places:0,chairs:0},
      room:this.room({trip:trip.id,first:i,last:i+1})}));
  }
}
