import {bundle,Bundles} from "./bundle.js";
import {check,digest,maxFile,TableReader} from "./table.js";
import {code,int,list,shape} from "./values.js";
import {type Timetable} from "../network/timetable.js";
import {Workbench} from "../ride/ledger.js";

function operation(value:unknown){
  const cells=list(value,31).map(raw=>{
    check(typeof raw==="string"||Number.isSafeInteger(raw),"cell",0,"原始资料项须为文字或整数");
    return typeof raw==="string"?raw:String(raw);
  });
  check(cells.length&&cells.every(v=>Buffer.byteLength(v)<=8192),"cell",0,"资料行为空或超过容量");
  return cells;
}

function group(raw:unknown){
  const value=shape(raw,["id","source","sequence","rows"]);
  const rows=list(value.rows,3000).map(operation);
  check(rows.length,"group",0,"运营包内至少要有一条资料");
  return {id:code(value.id),source:code(value.source),sequence:int(value.sequence,1,100000),rows};
}

export function convert(raw:unknown,schedule:Timetable){
  const data=shape(raw,["batches"]);
  const rows=list(data.batches,2500);
  check(rows.length,"empty",0,"没有可转换的运营资料");
  const reader=new TableReader();
  const desk=new Workbench(schedule);
  const groups=new Bundles(value=>desk.submit(value));
  const output:Buffer[]=[];
  let size=0;
  for(const raw of rows){
    const {id,source,sequence,rows}=group(raw);
    const encoded=bundle(id,source,sequence,rows);
    size+=encoded.length;
    check(size<=maxFile,"tape_size",0,"生成资料超出总容量");
    reader.push(encoded,row=>groups.row(row));
    output.push(encoded);
  }
  reader.finish();
  groups.finish(reader.offset);
  const tape=Buffer.concat(output);
  return {tape:tape.toString("utf8"),bytes:tape.length,sha256:digest(tape),bundles:desk.history().length};
}
