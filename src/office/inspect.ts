import {type Intake} from "./intake.js";
import {list,code,shape} from "../stream/values.js";
import {check} from "../stream/table.js";

export function expectedTickets(raw:unknown){
  const r=shape(raw,["list"]);
  const items=list(r.list,1500).map(v=>{
    const value=shape(v,["ticket","party","destination"]);
    return {ticket:code(value.ticket),party:code(value.party),destination:code(value.destination)};
  });
  const duplicates=new Set<string>();
  for(const row of items){
    check(!duplicates.has(row.ticket),"ticket_duplicate",0,"核对清单中同一票号重复");
    duplicates.add(row.ticket);
  }
  return items;
}

export function compareTickets(source:Intake,claims:ReturnType<typeof expectedTickets>){
  const unmatched=new Set(source.desk.tickets.byId.keys());
  const tickets=claims.map(row=>{
    unmatched.delete(row.ticket);
    source.desk.schedule.stop(row.destination);
    const actual=source.desk.tickets.byId.get(row.ticket);
    if(!actual) return {ticket:row.ticket,status:"missing",evidence:null,issues:["ticket"]};
    const issues=[];
    if(actual.party!==row.party) issues.push("party");
    if(actual.destination!==row.destination) issues.push("destination");
    if(actual.status!=="complete") issues.push(actual.status);
    return {ticket:row.ticket,status:issues.length?"mismatch":"matched",evidence:actual.issue,issues};
  });
  return {tickets,unexpected:[...unmatched],ready:!source.fault&&unmatched.size===0&&tickets.every(t=>!t.issues.length)};
}

export function overview(source:Intake){
  const result={open:0,complete:0,missed:0,cancelled:0};
  for(const value of source.desk.tickets.byId.values()) result[value.status]++;
  const input=source.desk.history();
  const sourceCounts=new Map<string,{accepted:number;duplicate:number;last:number}>();
  for(const row of input){
    const entry=sourceCounts.get(row.source)??{accepted:0,duplicate:0,last:0};
    entry[row.status]++;
    entry.last=Math.max(entry.last,row.sequence);
    sourceCounts.set(row.source,entry);
  }
  return {festival:source.desk.schedule.festival,summary:result,sourceCounts:Object.fromEntries(sourceCounts),
    records:input.length,input:{length:source.length,sha256:source.sha256,parsed:source.parsed,peak:source.peak,fault:source.fault}};
}
