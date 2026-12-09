import {constants,type Stats} from "node:fs";
import {open} from "node:fs/promises";
import {createHash} from "node:crypto";
import {TableReader,ManifestError,check,maxFile} from "../stream/table.js";
import {int,parse} from "../stream/values.js";
import {Bundles} from "../stream/bundle.js";
import {Timetable} from "../network/timetable.js";
import {Workbench} from "../ride/ledger.js";

export const openRead=(path:string)=>open(path,constants.O_RDONLY|constants.O_NONBLOCK|constants.O_NOFOLLOW);
export function unchanged(a:Stats,b:Stats,bytes:number){
  return a.isFile()&&b.isFile()&&a.dev===b.dev&&a.ino===b.ino&&
    a.size===bytes&&b.size===bytes&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs;
}

export async function readJson(path:string,max=1024*1024){
  const file=await openRead(path);
  try{
    const before=await file.stat();
    check(before.isFile()&&before.size<=max,"document_size",0,"登记文件过大或不是普通文件");
    const contents=Buffer.alloc(before.size+1);
    let used=0;
    while(used<contents.length){
      const {bytesRead}=await file.read(contents,used,contents.length-used,used);
      if(!bytesRead) break;
      used+=bytesRead;
    }
    check(unchanged(before,await file.stat(),used),"document_changed",0,"登记读取期间修改");
    let text:string;
    try{
      text=new TextDecoder("utf-8",{fatal:true}).decode(contents.subarray(0,used));
    }catch{
      throw new ManifestError("document_text",0,"登记文件不是有效的 UTF-8");
    }
    return parse(text);
  }finally{
    await file.close();
  }
}

export interface Intake {
  desk:Workbench;
  length:number;
  parsed:number;
  peak:number;
  sha256:string;
  fault:{code:string;at:number;message:string}|null;
}

export async function intake(path:string,schedule:Timetable,chunk=8192,diagnostic=false):Promise<Intake>{
  const size=int(chunk,1,256*1024);
  const file=await openRead(path);
  try{
    const before=await file.stat();
    check(before.isFile()&&before.size<=maxFile,"tape_size",0,"运营资料须为容量受限的普通文件");
    const desk=new Workbench(schedule);
    const bundles=new Bundles(batch=>desk.submit(batch));
    const parser=new TableReader();
    const digest=createHash("sha256");
    const buffer=Buffer.alloc(size);
    let cursor=0;
    let fault:Intake["fault"]=null;
    function problem(error:unknown){
      if(!diagnostic||!(error instanceof ManifestError)) throw error;
      fault={code:error.code,at:error.at,message:error.message};
    }
    for(;;){
      const {bytesRead}=await file.read(buffer,0,buffer.length,cursor);
      if(!bytesRead) break;
      cursor+=bytesRead;
      check(cursor<=maxFile,"tape_size",cursor,"运营资料已增长并超过容量");
      const incoming=buffer.subarray(0,bytesRead);
      digest.update(incoming);
      if(!fault){
        try{
          parser.push(incoming,row=>bundles.row(row));
        }catch(error){
          problem(error);
        }
      }
    }
    if(!fault){
      try{
        parser.finish();
        bundles.finish(parser.offset);
      }catch(error){
        problem(error);
      }
    }
    check(unchanged(before,await file.stat(),cursor),"tape_changed",0,"运营资料读取期间发生变化");
    return {desk,length:cursor,parsed:parser.offset,peak:parser.peakBytes,sha256:digest.digest("hex"),fault};
  }finally{
    await file.close();
  }
}
