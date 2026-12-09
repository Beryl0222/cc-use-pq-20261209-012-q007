import {createHash,type Hash} from "node:crypto";
import {type Point,type Row,cells,digest,check} from "./table.js";
import {code,digits,flag,name,sha} from "./values.js";

const latest=7*24*60;
type Origin={point:Point};

export interface Issue extends Origin {
  kind:"issue";
  ticket:string;
  party:string;
  from:string;
  to:string;
  request:number;
  deadline:number;
  size:number;
  chairs:number;
}

export interface Swipe extends Origin {
  kind:"board";
  ticket:string;
  trip:string;
  stop:string;
  at:number;
  chairReady:boolean;
}

export interface Cancel extends Origin {
  kind:"cancel";
  ticket:string;
  at:number;
  reason:string;
}

export interface Audit extends Origin {
  kind:"note";
  description:string;
}

export type Event=Issue|Swipe|Cancel|Audit;

export interface Batch {
  id:string;
  source:string;
  sequence:number;
  begin:Point;
  end:Point;
  records:Event[];
  payload:string;
}

function equalSize(row:Row,expected:number){
  check(row.fields.length===expected,"arity",row.point.from,"资料列数不符");
}

export function decode(row:Row):Event{
  const [kind,...v]=row.fields;
  const {point}=row;
  const at=point.from;
  if(kind==="issue"){
    equalSize(row,9);
    const [ticket,party,from,to,request,deadline,size,chairs]=v;
    const first=digits(request,0,latest,at);
    const people=digits(size,1,30,at);
    return {kind,ticket:code(ticket,at),party:code(party,at),from:code(from,at),to:code(to,at),
      request:first,deadline:digits(deadline,first+1,latest,at),
      size:people,chairs:digits(chairs,0,people,at),point};
  }
  if(kind==="board"){
    equalSize(row,6);
    return {kind,ticket:code(v[0],at),trip:code(v[1],at),stop:code(v[2],at),at:digits(v[3],0,latest,at),
      chairReady:flag(v[4],at),point};
  }
  if(kind==="cancel"){
    equalSize(row,4);
    return {kind,ticket:code(v[0],at),at:digits(v[1],0,latest,at),reason:name(v[2],at),point};
  }
  check(kind==="note","event",at,"未知的接驳资料种类");
  equalSize(row,2);
  return {kind,description:name(v[0],at),point};
}

function canonical(hash:Hash,fields:string[]){
  hash.update(JSON.stringify(fields));
  hash.update("\n");
}

export class Bundles {
  private current:Omit<Batch,"end"|"payload">|undefined;
  private checksum:Hash|undefined;

  constructor(private readonly accept:(batch:Batch)=>void){}

  row(row:Row){
    const {point,fields}=row;
    const [kind,a,b,c]=fields;
    const at=point.from;
    if(kind==="open"){
      check(!this.current,"already_open",at,"上一份运营包尚未封口");
      equalSize(row,4);
      this.current={id:code(a,at),source:code(b,at),sequence:digits(c,1,100_000,at),begin:point,records:[]};
      this.checksum=createHash("sha256");
      canonical(this.checksum,fields);
      return;
    }
    const work=this.current;
    const hash=this.checksum;
    check(work&&hash,"missing_open",at,"接驳记录须位于运营包内");
    if(kind==="seal"){
      equalSize(row,4);
      check(a===work.id&&digits(b,1,3000,at)===work.records.length,"seal_id",at,"封口编号或记录数不匹配");
      const payload=hash.digest("hex");
      check(sha(c,at)===payload,"seal_digest",at,"运营包封口摘要不符");
      this.accept({...work,end:point,payload});
      this.current=undefined;
      this.checksum=undefined;
      return;
    }
    check(work.records.length<3000,"bundle_limit",at,"单份运营包超过容量");
    work.records.push(decode(row));
    canonical(hash,fields);
  }

  finish(at:number){
    check(!this.current,"open_bundle",at,"最后一份运营包未完整封口");
  }
}

export function bundle(id:string,source:string,sequence:number,rows:readonly (readonly (string|number)[])[],ending="\n"){
  const all=[["open",id,source,String(sequence)],...rows.map(row=>row.map(String))];
  const checksum=digest(all.map(v=>JSON.stringify(v)+"\n").join(""));
  return Buffer.from([...all.map(cells),cells(["seal",id,rows.length,checksum]),""].join(ending));
}
