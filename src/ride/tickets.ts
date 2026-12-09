import {type Point,check} from "../stream/table.js";
import {type Issue,type Swipe,type Cancel} from "../stream/bundle.js";
import {type Timetable,type Source} from "../network/timetable.js";
import {type Plan,type Ride,paths} from "../network/paths.js";
import {Loads,type Load} from "./capacity.js";

export type RideState="reserved"|"boarded"|"missed"|"released";
export type Coupon=Ride&{state:RideState;usedAt:number|null;evidence:Point|null};
export type Ticket={
  id:string;party:string;origin:string;destination:string;issued:number;deadline:number;
  load:Load;itinerary:Coupon[];price:number;issue:Point;change:Point|null;
  status:"open"|"complete"|"missed"|"cancelled";
};

export function progress(ticket:Ticket){
  return ticket.itinerary.findIndex(item=>item.state==="reserved");
}

function setLeg(ticket:Ticket,index:number,state:RideState,at:number,point:Point){
  const list=[...ticket.itinerary];
  list[index]={...list[index],state,usedAt:at,evidence:point};
  return list;
}

export class Tickets {
  readonly byId=new Map<string,Ticket>();
  readonly loads:Loads;
  private clock=0;

  constructor(readonly schedule:Timetable,old?:Tickets) {
    this.loads=old?.loads.clone()??new Loads(id=>schedule.trip(id));
    if(old){
      for(const [id,ticket] of old.byId) this.byId.set(id,ticket);
      this.clock=old.clock;
    }
  }

  private addPlan(event:Issue,plan:Plan){
    const load={places:event.size,chairs:event.chairs};
    for(const ride of plan.rides) this.loads.apply({segment:ride.segment,use:load},"reserve");
    return {id:event.ticket,party:event.party,origin:event.from,destination:event.to,issued:event.request,
      deadline:event.deadline,load,price:plan.fare,issue:event.point,change:null,status:"open",
      itinerary:plan.rides.map(ride=>({...ride,state:"reserved",usedAt:null,evidence:null}))} satisfies Ticket;
  }

  issue(event:Issue,origin:Source){
    const at=event.point.from;
    check(origin.dispatch,"dispatch",at,"出票必须由调度来源登记");
    check(!this.byId.has(event.ticket),"ticket_exists",at,"该票号已登记");
    check(this.byId.size<20_000,"ticket_limit",at,"同一来件的票号过多");
    this.advance(event.request,event.point);
    const candidates=paths(this.schedule,this.loads,{from:event.from,to:event.to,after:event.request,
      by:event.deadline,load:{places:event.size,chairs:event.chairs}});
    check(candidates.length,"no_route",at,"没有符合时间和席位要求的接驳路线");
    this.byId.set(event.ticket,this.addPlan(event,candidates[0]));
  }

  get(id:string,at=0){
    const value=this.byId.get(id);
    check(value,"ticket_unknown",at,"找不到对应票号");
    return value;
  }

  private drop(ticket:Ticket,first:number,state:"missed"|"cancelled",at:number,point:Point){
    const list=[...ticket.itinerary];
    for(let i=first;i<list.length;i++){
      const ride=list[i];
      if(ride.state!=="reserved") continue;
      this.loads.apply({segment:ride.segment,use:ticket.load},"release");
      list[i]={...ride,state:state==="missed"&&i===first?"missed":"released",usedAt:at,evidence:point};
    }
    this.byId.set(ticket.id,{...ticket,itinerary:list,status:state,change:point});
  }

  private advance(now:number,point:Point){
    check(now>=this.clock,"event_time",point.from,"接驳事件时刻倒退");
    this.clock=now;
    for(const ticket of this.byId.values()){
      if(ticket.status!=="open") continue;
      const first=progress(ticket);
      if(first>=0&&ticket.itinerary[first].depart<now) this.drop(ticket,first,"missed",now,point);
    }
  }

  cancel(event:Cancel,origin:Source){
    check(origin.dispatch,"dispatch",event.point.from,"调度来源才可撤销车票");
    this.advance(event.at,event.point);
    const ticket=this.get(event.ticket,event.point.from);
    check(ticket.status==="open","ticket_closed",event.point.from,"车票已经结束办理");
    this.drop(ticket,progress(ticket),"cancelled",event.at,event.point);
  }

  board(event:Swipe,origin:Source){
    const byte=event.point.from;
    check(origin.boarding.includes(event.trip),"onboard_source",byte,"该来源无权核销此班次");
    this.advance(event.at,event.point);
    const ticket=this.get(event.ticket,byte);
    check(ticket.status==="open","ticket_closed",byte,"车票已经结束办理");
    const current=progress(ticket);
    const coupon=ticket.itinerary[current];
    check(coupon&&coupon.segment.trip===event.trip&&coupon.from===event.stop,"coupon",byte,"车次或上车站点与票段不一致");
    if(current>0){
      const previous=ticket.itinerary[current-1];
      const wait=this.schedule.stop(event.stop).minimum+(coupon.transfer?.minutes??0);
      check(previous.state==="boarded"&&previous.arrive+wait<=event.at,"transfer_time",byte,"当前乘客尚未完成上一段换乘");
    }else{
      check(ticket.issued<=event.at,"boarding_time",byte,"上车不能早于出票");
    }
    check(event.at<=coupon.depart,"boarding_time",byte,"核销晚于本班发车");
    check(!ticket.load.chairs||event.chairReady,"chair_unready",byte,"车载未确认可接收无障碍乘客");
    this.loads.apply({segment:coupon.segment,use:ticket.load},"board");
    const itinerary=setLeg(ticket,current,"boarded",event.at,event.point);
    const complete=itinerary.every(ride=>ride.state==="boarded");
    this.byId.set(ticket.id,{...ticket,itinerary,status:complete?"complete":"open",change:event.point});
  }

  inspect(now:number){
    check(now>=this.clock,"event_time",0,"查询时间早于已接收的最后事件");
    return [...this.byId.values()].map(ticket=>{
      const index=progress(ticket);
      return {id:ticket.id,status:ticket.status,party:ticket.party,
        next:index<0?null:ticket.itinerary[index].segment.trip,
        noShow:ticket.status==="open"&&index>=0&&ticket.itinerary[index].depart<now};
    });
  }
}
