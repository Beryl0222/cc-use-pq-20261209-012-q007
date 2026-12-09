import {randomUUID} from "node:crypto";
import {open,link,unlink} from "node:fs/promises";
import {basename,dirname,join} from "node:path";
import {TableReader,ManifestError,check,maxRecord,type Row,type Point} from "../stream/table.js";
import {shape,int,list,sha} from "../stream/values.js";
import {openRead,unchanged,type Intake} from "./intake.js";

function selection(raw:unknown,length:number):Point{
  const value=shape(raw,["from","to","row","sha256"]);
  const from=int(value.from,0,length);
  const to=int(value.to,from+1,length);
  check(to-from<=maxRecord,"record_limit",from,"证据范围超出单条资料限制");
  return {from,to,row:int(value.row,1,24*1024*1024),sha256:sha(value.sha256,from)};
}

export async function extract(path:string,data:Intake,query:unknown){
  const keys=list(query,180).map(row=>selection(row,data.length));
  const file=await openRead(path);
  try{
    const before=await file.stat();
    check(before.isFile()&&before.size===data.length,"evidence_source",0,"运营资料长度不同");
    const result=[];
    for(const item of keys){
      const known=data.desk.point(item.from);
      check(known&&known.to===item.to&&known.sha256===item.sha256&&known.row===item.row,
        "evidence_unknown",item.from,"对应行并非已接收的运营资料");
      const row=Buffer.alloc(item.to-item.from);
      let used=0;
      while(used<row.length){
        const {bytesRead}=await file.read(row,used,row.length-used,item.from+used);
        check(bytesRead,"evidence_short",item.from,"资料已被截断");
        used+=bytesRead;
      }
      const rows:Row[]=[];
      const reader=new TableReader();
      reader.push(row,row=>rows.push(row));
      reader.finish();
      check(rows.length===1&&rows[0].point.sha256===item.sha256,"evidence_digest",item.from,"原资料的摘要发生变化");
      result.push({point:item,fields:rows[0].fields});
    }
    check(unchanged(before,await file.stat(),data.length),"evidence_changed",0,"证据在回读期间变更");
    return result;
  }finally{
    await file.close();
  }
}

export async function durable(path:string,text:string){
  const folder=dirname(path);
  const temporary=join(folder,"."+basename(path)+"."+randomUUID()+".pending");
  const handle=await open(temporary,"wx",0o600);
  try{
    try{
      await handle.writeFile(text,"utf8");
      await handle.sync();
    }finally{
      await handle.close();
    }
    try{
      await link(temporary,path);
    }catch(error){
      if((error as NodeJS.ErrnoException).code==="EEXIST") throw new ManifestError("output_exists",0,"已有凭单，请使用新输出");
      throw error;
    }
    const dir=await open(folder,"r");
    try{await dir.sync();}
    finally{await dir.close();}
  }finally{
    await unlink(temporary);
  }
}
