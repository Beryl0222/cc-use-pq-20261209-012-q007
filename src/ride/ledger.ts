import {type Batch,type Event} from "../stream/bundle.js";
import {check,type Point} from "../stream/table.js";
import {type Timetable} from "../network/timetable.js";
import {Tickets} from "./tickets.js";

export interface Receipt {
  id:string;
  source:string;
  sequence:number;
  status:"accepted"|"duplicate";
  count:number;
  first:Point;
  last:Point;
  original:Point;
}

export class Workbench {
  private readonly receipts:Receipt[]=[];
  private readonly originals=new Map<string,{payload:string;first:Point}>();
  private readonly sequences=new Map<string,number>();
  private readonly evidence=new Map<number,Point>();
  private current:Tickets;

  constructor(readonly schedule:Timetable){
    this.current=new Tickets(schedule);
  }

  get tickets(){return this.current;}

  submit(batch:Batch){
    const {id,source,sequence,records,begin,end}=batch;
    const origin=this.schedule.origin(source,begin.from);
    const kind:Receipt={id,source,sequence,status:"accepted",count:records.length,first:begin,last:end,original:begin};
    check(this.receipts.length<2500,"receipt_limit",begin.from,"运营包数量超过容量");
    const identity=source+"/"+id;
    const prior=this.originals.get(identity);
    if(prior){
      check(prior.payload===batch.payload,"bundle_conflict",begin.from,"同一来源的运营包内容不一致");
      this.receipts.push({...kind,status:"duplicate",original:prior.first});
      return;
    }
    check(sequence===(this.sequences.get(source)??0)+1,"bundle_sequence",begin.from,"此来源的运营包序号不连续");
    const next=new Tickets(this.schedule,this.current);
    for(const event of records){
      switch(event.kind){
        case "issue": next.issue(event,origin);break;
        case "board": next.board(event,origin);break;
        case "cancel": next.cancel(event,origin);break;
      }
    }
    this.current=next;
    this.sequences.set(source,sequence);
    this.originals.set(identity,{payload:batch.payload,first:begin});
    this.receipts.push(kind);
    for(const item of [begin,...records.map((event:Event)=>event.point),end]){
      this.evidence.set(item.from,item);
    }
  }

  history(){return [...this.receipts];}
  point(at:number){return this.evidence.get(at);}
}
