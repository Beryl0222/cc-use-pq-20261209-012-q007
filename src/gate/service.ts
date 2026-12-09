import {check,GateDesk,type GateEvent,type GateId,type SwitchMode} from "./gate.js";
import {readJson,openRead} from "../office/intake.js";
import {createHash} from "node:crypto";
import {open} from "node:fs/promises";

function isGate(value:unknown):value is GateId{
  return value==="wide"||value==="near";
}

function text(value:unknown,code:string,at=0){
  check(typeof value==="string"&&value.trim().length&&Array.from(value).length<=200,code,at,"文字为空或过长");
  return value as string;
}

function integer(value:unknown,code:string,at=0){
  check(typeof value==="number"&&Number.isSafeInteger(value)&&value>=0&&value<=10080,code,at,"数量或时刻超出范围");
  return value;
}

export interface GateSetup {
  gates:{id:GateId;label:string;stepFree:boolean}[];
  doors:{id:string;gate:GateId;trip:string;depart:number;capacity:number}[];
  shards:number;
}

export function gateSetup(raw:unknown):GateSetup{
  check(raw!==null&&typeof raw==="object"&&!Array.isArray(raw),"shape",0,"需要登记对象");
  const record=raw as Record<string,unknown>;
  check(Object.keys(record).length===3&&Object.hasOwn(record,"gates")&&
    Object.hasOwn(record,"doors")&&Object.hasOwn(record,"shards"),"fields",0,"入口登记项目与约定不一致");
  const gates=(record.gates as unknown[]).map(value=>{
    check(value!==null&&typeof value==="object","gate_shape",0,"上客口登记无效");
    const row=value as Record<string,unknown>;
    check(Object.keys(row).length===3&&isGate(row.id)&&typeof row.stepFree==="boolean","gate_shape",0,"上客口登记无效");
    return {id:row.id,label:text(row.label,"gate_label"),stepFree:row.stepFree};
  });
  const doors=(record.doors as unknown[]).map(value=>{
    check(value!==null&&typeof value==="object","door_shape",0,"车门登记无效");
    const row=value as Record<string,unknown>;
    check(Object.keys(row).length===5&&isGate(row.gate),"door_shape",0,"车门登记无效");
    return {id:text(row.id,"door_id"),gate:row.gate,trip:text(row.trip,"trip_id"),
      depart:integer(row.depart,"door_depart"),capacity:integer(row.capacity,"door_capacity")};
  });
  const shards=record.shards;
  check(typeof shards==="number"&&Number.isInteger(shards)&&shards>=1&&shards<=64,"shards",0,"分片数须在 1 到 64 之间");
  return {gates,doors,shards};
}

const modes=new Set<SwitchMode>(["hold","conditional"]);

export function gateEvents(raw:unknown):GateEvent[]{
  check(raw!==null&&typeof raw==="object"&&!Array.isArray(raw),"shape",0,"需要事件登记对象");
  const record=raw as Record<string,unknown>;
  check(Object.keys(record).length===1&&Array.isArray(record.events),"fields",0,"事件登记须仅含 events 清单");
  const list=record.events as unknown[];
  check(list.length>=1&&list.length<=20000,"events",0,"事件清单为空或超过容量");
  // 不在此处要求事件号唯一：合法重传会带相同事件号，幂等由 GateDesk 按事件号处理。
  const events=list.map(value=>{
    check(value!==null&&typeof value==="object","event_shape",0,"事件登记无效");
    const row=value as Record<string,unknown>;
    const eventId=text(row.eventId,"event_id");
    const at=integer(row.at,"event_at");
    const ticket=text(row.ticket,"ticket_id");
    const evidence=text(row.evidence,"evidence");
    if(row.kind==="arrive"){
      check(isGate(row.gate)&&typeof row.trip==="string","event_shape",at,"到站事件字段无效");
      return {kind:"arrive",eventId,ticket,gate:row.gate,trip:row.trip,at,evidence} satisfies GateEvent;
    }
    if(row.kind==="switch"){
      check(isGate(row.from)&&isGate(row.to)&&typeof row.trip==="string"&&
        typeof row.mode==="string"&&modes.has(row.mode as SwitchMode),"event_shape",at,"换口事件字段无效");
      const event:GateEvent={
        kind:"switch",eventId,ticket,from:row.from,to:row.to,trip:row.trip,at,
        mode:row.mode as SwitchMode,
        ...(row.ttlMinutes===undefined?{}:{ttlMinutes:integer(row.ttlMinutes,"ttl",at)}),
        ...(row.confirm===undefined?{}:{confirm:row.confirm===true}),
        ...(row.door===undefined?{}:{door:text(row.door,"door_id")}),
        evidence};
      return event;
    }
    check(row.kind==="redeem","event_kind",at,"未知的入口事件种类");
    check(isGate(row.gate)&&typeof row.door==="string","event_shape",at,"核销事件字段无效");
    return {kind:"redeem",eventId,ticket,gate:row.gate,door:row.door,at,evidence} satisfies GateEvent;
  });
  return events;
}

export interface GateIntake {
  desk:GateDesk;
  accepted:number;
  duplicates:number;
  sha256:string;
}

/** 读取入口登记与事件包，重传按事件号幂等，构建接驳台。 */
export async function gateIntake(setupPath:string,eventsPath:string):Promise<GateIntake>{
  const setup=gateSetup(await readJson(setupPath));
  const file=await openRead(eventsPath);
  const hash=createHash("sha256");
  try{
    const buffer=Buffer.alloc(64*1024);
    let used=0;
    for(;;){
      const {bytesRead}=await file.read(buffer,0,buffer.length,used);
      if(!bytesRead) break;
      used+=bytesRead;
      check(used<=8*1024*1024,"tape_size",0,"事件包超过容量");
      hash.update(buffer.subarray(0,bytesRead));
    }
  }finally{
    await file.close();
  }
  const desk=new GateDesk(setup.gates,setup.doors,setup.shards);
  let accepted=0;
  let duplicates=0;
  for(const event of gateEvents(await readJson(eventsPath,8*1024*1024))){
    const result=desk.apply(event);
    if(result.duplicate) duplicates++;
    else accepted++;
  }
  return {desk,accepted,duplicates,sha256:hash.digest("hex")};
}

export function headcountRequest(raw:unknown){
  check(raw!==null&&typeof raw==="object"&&!Array.isArray(raw),"shape",0,"需要点客登记对象");
  const record=raw as Record<string,unknown>;
  check(Object.keys(record).length===2&&typeof record.name==="string"&&Array.isArray(record.counts),"fields",0,"点客登记项目与约定不一致");
  const name=text(record.name,"count_name");
  const counts=(record.counts as unknown[]).map(value=>{
    check(value!==null&&typeof value==="object","count_shape",0,"点客记录无效");
    const row=value as Record<string,unknown>;
    check(Object.keys(row).length===3&&isGate(row.gate)&&typeof row.door==="string","count_shape",0,"点客记录无效");
    return {gate:row.gate,door:row.door,people:integer(row.people,"people")};
  });
  const keys=new Set<string>();
  for(const row of counts){
    const key=row.gate+"/"+row.door;
    check(!keys.has(key),"count_duplicate",0,"同一车门重复点客");
    keys.add(key);
  }
  return {name,counts};
}

export async function writeSeal(path:string,sealed:object){
  const handle=await open(path,"wx",0o600);
  try{
    await handle.writeFile(JSON.stringify(sealed,null,2)+"\n","utf8");
    await handle.sync();
  }finally{
    await handle.close();
  }
}
