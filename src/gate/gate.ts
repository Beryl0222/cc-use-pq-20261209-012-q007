import {createHash} from "node:crypto";

export class GateError extends Error {
  constructor(readonly code:string,readonly at:number,message:string){
    super(message);
  }
}

export function check(value:unknown,code:string,at:number,message:string):asserts value{
  if(!value) throw new GateError(code,at,message);
}

const digest=(value:string)=>createHash("sha256").update(value).digest("hex");

/** 两个上客口：宽口（无障碍进站更快）与近口（靠近临时班车）。 */
export type GateId="wide"|"near";
export type SwitchMode="hold"|"conditional";
export type CommitPhase="confirmed"|"provisional";

export interface GateConfig {
  id:GateId;
  label:string;
  /** 宽口对行动不便旅客进站更快，记录为通道属性。 */
  stepFree:boolean;
}

export interface DoorConfig {
  id:string;
  gate:GateId;
  trip:string;
  /** 车门对应的合格发车时刻（整数分钟）。 */
  depart:number;
  capacity:number;
}

export type GateEvent=
  | {kind:"arrive";eventId:string;ticket:string;gate:GateId;trip:string;at:number;evidence:string}
  | {kind:"switch";eventId:string;ticket:string;from:GateId;to:GateId;trip:string;at:number;
     mode:SwitchMode;ttlMinutes?:number;confirm?:boolean;door?:string;evidence:string}
  | {kind:"redeem";eventId:string;ticket:string;gate:GateId;door:string;at:number;evidence:string};

interface Pending {
  to:GateId;
  /** 条件式暂留绑定的新口车门；hold 模式不占名额，为空。 */
  door:string|null;
  mode:SwitchMode;
  /** 条件式确认的截止时刻；保留原口（hold）时为空。 */
  provisionalUntil:number|null;
  evidence:string;
  eventId:string;
}

export interface PassengerState {
  ticket:string;
  trip:string;
  /** 当前唯一 confirmed 上车资格所在口。办理中始终只有一个确认资格。 */
  gate:GateId;
  /** 已承诺的车门；首次核销时可按口唯一合格车门补全。 */
  door:string|null;
  phase:CommitPhase;
  /** 换口办理中的临时材料；落定或条件式超时后清空。 */
  pending:Pending|null;
  boarded:boolean;
  boardedAt:number|null;
  boardedGate:GateId|null;
  boardedDoor:string|null;
  evidence:string;
  arrivedAt:number;
  updatedAt:number;
}

type Applied=GateEvent&{
  shard:number;
  sequence:number;
};

export interface DoorView {
  door:string;gate:GateId;trip:string;depart:number;capacity:number;
  confirmed:number;
  provisional:number;
  boarded:number;
  /** 仍可向别人放行的可售区间名额（条件式暂留也先扣减）。 */
  room:number;
  /** 现场可直接放行的确认资格票号（不含条件式暂留）。 */
  redeemable:string[];
}

export interface GateView {
  gate:GateId;
  label:string;
  stepFree:boolean;
  confirmed:number;
  provisional:number;
  pendingIn:number;
  boarded:number;
  /** 尚未落定的条件式确认及截止时刻，现场据此判断哪边还能向别人放行。 */
  provisionalHolds:{ticket:string;until:number;door:string}[];
  doors:DoorView[];
}

export interface HeadcountRow {
  gate:GateId;
  door:string;
  trip:string;
  /** 实际核销的唯一旅客数；同一旅客在两个口都登记也只计一次。 */
  redeemed:number;
  tickets:string[];
}

function isGate(value:unknown):value is GateId{
  return value==="wide"||value==="near";
}

function identifier(value:unknown,code:string,at:number){
  check(typeof value==="string"&&/^[A-Za-z][A-Za-z0-9_-]{0,39}$/u.test(value),code,at,"编号必须以字母开头且不超过 40 字");
  return value;
}

function natural(value:unknown,code:string,at:number){
  check(typeof value==="number"&&Number.isSafeInteger(value)&&value>=0&&value<=10080,code,at,"时刻或容量须为受限非负整数");
  return value;
}

/** 同一票号稳定落到同一分片；分片内串行，分片间相互独立。 */
function shardOf(ticket:string,shards:number){
  let hash=0;
  for(let i=0;i<ticket.length;i++) hash=(hash*31+ticket.charCodeAt(i))>>>0;
  return hash%shards;
}

/**
 * 接驳台对入口承诺的办理。
 * 到站、换口、核销材料可能先后到达；以票号分片保证同一旅客顺序处理，
 * 重传按事件号幂等，办理中只保留一个有效上车资格，结账不重复计人。
 */
export class GateDesk {
  readonly gates:Record<GateId,GateConfig>;
  private readonly doors:DoorConfig[];
  private readonly doorsById=new Map<string,DoorConfig>();
  private readonly shardCount:number;
  private readonly states=new Map<string,PassengerState>();
  private readonly journal:Applied[]=[];
  private readonly seen=new Map<string,string>();
  /** 各分片已观测到的最大时刻，仅用于条件式窗口的自然超时；不要求事件严格按时刻到达。 */
  private readonly highWater:number[];
  private readonly sequence:number[];

  constructor(gates:GateConfig[],doors:DoorConfig[],shards=4){
    check(Array.isArray(gates)&&gates.length===2,"gate_config",0,"须登记两个上客口");
    const ids=new Set<GateId>();
    for(const gate of gates){
      check(gate&&isGate(gate.id)&&typeof gate.label==="string"&&gate.label.trim().length,"gate_config",0,"上客口登记无效");
      check(!ids.has(gate.id),"gate_config",0,"上客口重复登记");
      ids.add(gate.id);
    }
    check(ids.has("wide")&&ids.has("near"),"gate_config",0,"须同时包含宽口与近口");
    this.gates={wide:gates.find(g=>g.id==="wide")!,near:gates.find(g=>g.id==="near")!};
    check(Array.isArray(doors)&&doors.length>=1&&doors.length<=400,"door_config",0,"车门登记数量无效");
    const doorIds=new Set<string>();
    for(const door of doors){
      check(door&&ids.has(door.gate),"door_config",0,"车门挂接了未登记的上客口");
      natural(door.depart,"door_config",0);
      natural(door.capacity,"door_config",0);
      check(door.capacity>=1,"door_config",0,"车门容量至少为 1");
      identifier(door.id,"door_config",0);
      identifier(door.trip,"door_config",0);
      check(!doorIds.has(door.id),"door_config",0,"车门编号重复");
      doorIds.add(door.id);
      this.doorsById.set(door.id,door);
    }
    this.doors=[...doors].sort((a,b)=>
      a.gate.localeCompare(b.gate)||a.depart-b.depart||a.id.localeCompare(b.id));
    check(Number.isInteger(shards)&&shards>=1&&shards<=64,"shard_config",0,"分片数须在 1 到 64 之间");
    this.shardCount=shards;
    this.highWater=Array.from({length:shards},()=>-1);
    this.sequence=Array.from({length:shards},()=>0);
  }

  get shards(){return this.shardCount;}

  private doorsOf(gate:GateId){
    return this.doors.filter(door=>door.gate===gate);
  }

  /** 该口覆盖给定车次的合格车门。 */
  private eligibleDoors(gate:GateId,trip:string){
    const matches=this.doorsOf(gate).filter(door=>door.trip===trip);
    check(matches.length>0,"gate_door",0,"该入口没有此车次的合格车门");
    return matches;
  }

  /** 解析换口/暂留应绑定的新口车门：唯一合格车门可省略，多个须显式指定。 */
  private resolveDoor(gate:GateId,trip:string,doorId:string|undefined,at:number){
    const matches=this.eligibleDoors(gate,trip);
    if(doorId===undefined){
      check(matches.length===1,"door_ambiguous",at,"该口此车次有多个车门，换口须指明承诺车门");
      return matches[0].id;
    }
    const door=this.doorsById.get(doorId);
    check(door&&door.gate===gate&&door.trip===trip,"door_commitment",at,"指定车门不属于该入口的合格车次车门");
    return door.id;
  }

  /**
   * 按分片已观测时刻让条件式确认自然超时，退回原口承诺。
   * 材料允许先后到达，因此这里只在时间向前推进时失效暂留，不拒绝较旧事件。
   */
  private noteTime(shard:number,now:number){
    const before=this.highWater[shard];
    if(now<=before) return;
    this.highWater[shard]=now;
    for(const state of this.states.values()){
      if(shardOf(state.ticket,this.shardCount)!==shard) continue;
      const pending=state.pending;
      if(pending&&pending.mode==="conditional"&&pending.provisionalUntil!==null&&
         pending.provisionalUntil<now){
        // 条件式窗口已过（严格小于）仍未确认：保留原口，新口暂留释放。
        // 恰好等于截止时刻的核销由 onRedeem 的边界校验给出 provisional_expired。
        state.pending=null;
        state.updatedAt=now;
      }
    }
  }

  apply(event:GateEvent):{duplicate:boolean;shard:number}{
    check(event&&typeof event.kind==="string","event",0,"事件种类无效");
    const ticket=identifier(event.ticket,"identifier",event.at);
    natural(event.at,"integer",event.at);
    const eventId=identifier(event.eventId,"identifier",event.at);
    check(typeof event.evidence==="string"&&event.evidence.trim().length,"evidence",event.at,"事件缺少办理材料");
    const shard=shardOf(ticket,this.shardCount);
    // 先推进分片时间（含条件式窗口超时清理），再判断是否为重传。
    this.noteTime(shard,event.at);
    const prior=this.seen.get(eventId);
    if(prior!==undefined){
      check(prior===JSON.stringify(event),"event_conflict",event.at,"同一事件号的材料内容不一致");
      return {duplicate:true,shard};
    }
    if(event.kind==="arrive") this.onArrive(event);
    else if(event.kind==="switch") this.onSwitch(event);
    else this.onRedeem(event);
    this.sequence[shard]+=1;
    this.journal.push({...event,shard,sequence:this.sequence[shard]});
    this.seen.set(eventId,JSON.stringify(event));
    return {duplicate:false,shard};
  }

  private onArrive(event:Extract<GateEvent,{kind:"arrive"}>){
    const {gate,trip,at,ticket}=event;
    check(isGate(gate),"gate_unknown",at,"上客口必须是 wide 或 near");
    this.eligibleDoors(gate,trip);
    const existing=this.states.get(ticket);
    if(!existing){
      this.states.set(ticket,{
        ticket,trip,gate,door:null,phase:"confirmed",pending:null,
        boarded:false,boardedAt:null,boardedGate:null,boardedDoor:null,
        evidence:event.evidence,arrivedAt:at,updatedAt:at});
      return;
    }
    check(existing.trip===trip,"trip_conflict",at,"同一旅客的车次材料不一致");
    check(!existing.boarded,"already_boarded",at,"旅客已上车，到站登记不再有效");
    if(existing.gate===gate&&!existing.pending){
      // 同口重复到站：幂等重确认，不改变结束状态或可售区间。
      existing.evidence=event.evidence;
      existing.updatedAt=at;
      return;
    }
    check(false,"gate_conflict",at,"旅客已在另一口排队，换口须提交 switch 材料");
  }

  private onSwitch(event:Extract<GateEvent,{kind:"switch"}>){
    const {from,to,at,trip,mode,ticket}=event;
    check(isGate(from)&&isGate(to),"gate_unknown",at,"上客口必须是 wide 或 near");
    check(this.gates[from]&&this.gates[to],"gate_unknown",at,"上客口未登记");
    check(from!==to,"gate_same",at,"换口的两个入口不能相同");
    check(mode==="hold"||mode==="conditional","switch_mode",at,"换口模式无效");
    const state=this.states.get(ticket);
    check(state,"passenger_unknown",at,"找不到该旅客的到站记录");
    check(!state.boarded,"already_boarded",at,"旅客已上车，不能再换口");
    check(state.trip===trip,"trip_conflict",at,"换口材料的车次与登记不一致");
    check(state.gate===from,"gate_from",at,"原口与旅客当前有效入口不一致");
    // 无论哪种换口模式，都先核实新口有覆盖该车次的合格车门。
    this.eligibleDoors(to,trip);

    if(event.confirm){
      // 原子落定：可直接确认，或把进行中的 hold 换口落定；条件式在窗口内核销即落定。
      check(!state.pending||state.pending.mode==="hold"&&state.pending.to===to,
        "switch_in_flight",at,"上一笔条件式换口尚未落定，不能直接确认到其他入口");
      state.gate=to;
      state.door=this.resolveDoor(to,trip,event.door,at);
      state.phase="confirmed";
      state.pending=null;
      state.evidence=event.evidence;
      state.updatedAt=at;
      return;
    }

    check(!state.pending,"switch_in_flight",at,"上一笔换口尚未落定，不能重复办理");

    if(mode==="conditional"){
      const ttl=event.ttlMinutes??5;
      check(Number.isInteger(ttl)&&ttl>=1&&ttl<=240,"switch_ttl",at,"条件式确认时长须在 1 到 240 分钟");
      const door=this.resolveDoor(to,trip,event.door,at);
      // 短时条件式确认：新口暂留名额（先扣可售），原口确认资格保留到新口确认或超时。
      state.pending={to,door,mode:"conditional",provisionalUntil:at+ttl,
        evidence:event.evidence,eventId:event.eventId};
      state.updatedAt=at;
      return;
    }

    // 保留原口直到新口确认：原口仍为确认资格，新口仅挂办理中标记、不占可售名额。
    state.pending={to,door:null,mode:"hold",provisionalUntil:null,
      evidence:event.evidence,eventId:event.eventId};
    state.updatedAt=at;
  }

  private onRedeem(event:Extract<GateEvent,{kind:"redeem"}>){
    const {gate,door:doorId,at,ticket}=event;
    check(isGate(gate),"gate_unknown",at,"上客口必须是 wide 或 near");
    const state=this.states.get(ticket);
    check(state,"passenger_unknown",at,"找不到该旅客的到站记录");
    if(state.boarded){
      check(state.boardedGate===gate&&state.boardedDoor===doorId,
        "double_redeem",at,"旅客已在另一入口核销，不能重复上车");
      // 同口同车门重复核销：幂等，仍只计一次。
      state.updatedAt=at;
      return;
    }

    const active=state.pending;
    if(active&&active.to===gate){
      if(active.mode==="conditional"){
        if(active.provisionalUntil===null||active.provisionalUntil<=at){
          // 核销时刻已到或越过条件式窗口：暂留确定失效，回退原口。
          state.pending=null;
          state.updatedAt=at;
          check(false,"provisional_expired",at,"条件式确认已超时，原口仍是有效入口");
        }
        // 在条件式窗口内核销：暂留升级为确认，原口资格释放。
        state.gate=gate;
        state.door=active.door;
      }else{
        check(false,"gate_pending",at,"新口尚未确认，保留原口期间不能在新口核销");
      }
    }else{
      check(state.gate===gate,"gate_mismatch",at,"该入口没有旅客的有效上车资格");
    }
    state.pending=null;

    const door=this.doorsById.get(doorId);
    check(door,"door_unknown",at,"找不到该车次车门");
    check(door.gate===state.gate,"door_gate",at,"车门不属于该上客口");
    check(door.trip===state.trip,"door_trip",at,"车门车次与旅客登记不一致");
    if(state.door===null){
      const matches=this.doorsOf(state.gate).filter(d=>d.trip===state.trip);
      check(matches.length===1||matches.some(d=>d.id===doorId),"door_ambiguous",at,
        "该口同车次有多个车门，核销须指明承诺车门");
      state.door=doorId;
    }else{
      check(state.door===doorId,"door_commitment",at,"核销车门与原座位承诺不一致");
    }
    check(at<=door.depart,"door_departed",at,"核销晚于本班发车");
    state.phase="confirmed";
    state.boarded=true;
    state.boardedAt=at;
    state.boardedGate=state.gate;
    state.boardedDoor=state.door;
    state.evidence=event.evidence;
    state.updatedAt=at;
  }

  inspect(ticket:string){
    const state=this.states.get(ticket);
    check(state,"passenger_unknown",0,"找不到该旅客的到站记录");
    return structuredClone(state);
  }

  /** 已接收事件（含分片与片内序号），按到达顺序可审计。 */
  events():Applied[]{
    return [...this.journal];
  }

  private allStates(){
    return [...this.states.values()].sort((a,b)=>a.ticket.localeCompare(b.ticket));
  }

  /** 推进所有分片到 now，令条件式暂留按窗口失效。 */
  private expireAll(now:number){
    for(let shard=0;shard<this.shardCount;shard++) this.noteTime(shard,Math.max(now,this.highWater[shard]));
  }

  snapshot(now:number):GateView[]{
    natural(now,"integer",0);
    this.expireAll(now);
    const states=this.allStates();
    const views:GateView[]=[];
    for(const gateId of ["wide","near"] as GateId[]){
      const provisionalHolds=states.flatMap(s=>
        s.pending&&s.pending.mode==="conditional"&&s.pending.to===gateId?
          [{ticket:s.ticket,until:s.pending.provisionalUntil!,door:s.pending.door!}]:[]);
      const doors:DoorView[]=this.doorsOf(gateId).map(door=>{
        // 确认资格：当前 confirmed 口、尚未上车，并按承诺车门归位；
        // 未指定车门且该口此车次只有唯一合格车门时，归入该车门。
        const confirmedHere=states.filter(s=>{
          if(s.boarded||s.gate!==gateId) return false;
          if(s.door) return s.door===door.id;
          const matches=this.doorsOf(gateId).filter(d=>d.trip===s.trip);
          return matches.length===1&&matches[0].id===door.id;
        });
        // 条件式暂留：pending 指向该口且绑定该车门。
        const provisionalHere=states.filter(s=>
          !s.boarded&&s.pending?.mode==="conditional"&&s.pending.to===gateId&&s.pending.door===door.id);
        const boardedHere=states.filter(s=>s.boarded&&s.boardedGate===gateId&&s.boardedDoor===door.id);
        return {
          door:door.id,gate:gateId,trip:door.trip,depart:door.depart,capacity:door.capacity,
          confirmed:confirmedHere.length,
          provisional:provisionalHere.length,
          boarded:boardedHere.length,
          room:Math.max(0,door.capacity-confirmedHere.length-provisionalHere.length),
          redeemable:confirmedHere.map(s=>s.ticket).sort()
        };
      });
      views.push({
        gate:gateId,label:this.gates[gateId].label,stepFree:this.gates[gateId].stepFree,
        confirmed:states.filter(s=>!s.boarded&&s.gate===gateId).length,
        provisional:provisionalHolds.length,
        pendingIn:states.filter(s=>s.pending&&s.pending.to===gateId&&s.pending.mode==="hold").length,
        boarded:states.filter(s=>s.boarded&&s.boardedGate===gateId).length,
        provisionalHolds:provisionalHolds.sort((a,b)=>a.ticket.localeCompare(b.ticket)),
        doors});
    }
    return views;
  }

  /** 点客员口径：按车门统计实际核销的唯一旅客，绝不把两口候车都算上车。 */
  headcount():HeadcountRow[]{
    const states=this.allStates();
    return this.doors.map(door=>{
      const tickets=states
        .filter(s=>s.boarded&&s.boardedGate===door.gate&&s.boardedDoor===door.id)
        .map(s=>s.ticket).sort();
      return {gate:door.gate,door:door.id,trip:door.trip,redeemed:tickets.length,tickets};
    });
  }

  reconcile(observed:{gate:GateId;door:string;people:number}[]){
    check(Array.isArray(observed)&&observed.length<=2000,"reconcile_input",0,"点客名单无效或过长");
    const actual=new Map(this.headcount().map(row=>[row.gate+"/"+row.door,row]));
    const seenDoor=new Set<string>();
    const result=[];
    for(const row of observed){
      check(isGate(row.gate)&&typeof row.door==="string","reconcile_input",0,"点客记录的入口或车门无效");
      natural(row.people,"integer",0);
      const key=row.gate+"/"+row.door;
      check(!seenDoor.has(key),"count_duplicate",0,"同一车门重复点客");
      seenDoor.add(key);
      const door=this.doorsById.get(row.door);
      check(door&&door.gate===row.gate,"door_unknown",0,"点客车门不在该入口");
      const expected=actual.get(key);
      const redeemed=expected?.redeemed??0;
      const difference=redeemed-row.people;
      result.push({gate:row.gate,door:row.door,boarded:redeemed,counted:row.people,
        difference,status:difference?"different":"matched",
        tickets:expected?.tickets??[]});
      actual.delete(key);
    }
    for(const row of actual.values()){
      // 点客未覆盖且本就无人核销的车门是空门，不影响结账；有核销而漏点才列为缺登。
      if(row.redeemed===0) continue;
      result.push({gate:row.gate,door:row.door,boarded:row.redeemed,counted:null,
        difference:row.redeemed,status:"missing_count",tickets:row.tickets});
    }
    result.sort((a,b)=>a.gate.localeCompare(b.gate)||a.door.localeCompare(b.door));
    return {complete:result.every(r=>r.status==="matched"),result};
  }

  /** 封口：状态完全由已接收事件决定，重复确认不改变摘要。 */
  seal(){
    const body={
      version:1,
      gates:this.gates,
      doors:this.doors,
      shards:this.shardCount,
      events:this.journal.length,
      snapshot:this.snapshot(Math.max(0,...this.highWater)),
      headcount:this.headcount()
    };
    return {...body,signature:digest(JSON.stringify(body))};
  }

  verify(raw:unknown){
    const value=raw as {version?:number;signature?:string};
    check(value&&typeof value==="object"&&value.version===1&&typeof value.signature==="string",
      "seal_shape",0,"封口回执结构无效");
    const expected=this.seal();
    check(JSON.stringify(raw)===JSON.stringify(expected),"seal_integrity",0,"入口承诺封口无法按事实复算");
    return {verified:true,events:expected.events,signature:expected.signature};
  }
}
