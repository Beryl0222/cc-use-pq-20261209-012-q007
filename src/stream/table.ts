import {createHash} from "node:crypto";

export const maxRecord=8192;
export const maxFile=24*1024*1024;
export const digest=(value:string|Uint8Array)=>createHash("sha256").update(value).digest("hex");

export class ManifestError extends Error {
  constructor(readonly code:string,readonly at:number,message:string){
    super(message);
  }
}
export function check(value:unknown,code:string,at:number,message:string): asserts value{
  if(!value) throw new ManifestError(code,at,message);
}
export type Point={from:number;to:number;row:number;sha256:string};
export type Row={fields:string[];point:Point};

const decoder=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true});
type Phase="edge"|"plain"|"quoted"|"quote_end"|"cr";

export class TableReader {
  private readonly cell=Buffer.alloc(maxRecord);
  private readonly record=Buffer.alloc(maxRecord);
  private cellSize=0;
  private recordSize=0;
  private phase:Phase="edge";
  private values:string[]=[];
  private row=1;
  private from=0;
  private at=0;
  private closed=false;
  private peak=0;

  get offset(){return this.at;}
  get peakBytes(){return this.peak;}

  private add(byte:number){
    this.cell[this.cellSize++]=byte;
  }

  private field(){
    let value:string;
    try{
      value=decoder.decode(this.cell.subarray(0,this.cellSize));
    }catch{
      throw new ManifestError("utf8",this.from,"资料项不是完整的 UTF-8");
    }
    check(this.values.length<32,"row_columns",this.from,"资料项过多");
    this.values.push(value);
    this.cellSize=0;
  }

  private emit(to:number,consume:(row:Row)=>void){
    const point={from:this.from,to,row:this.row,sha256:digest(this.record.subarray(0,this.recordSize))};
    const fields=this.values;
    this.from=to;
    this.row++;
    this.values=[];
    this.recordSize=0;
    this.phase="edge";
    consume({fields,point});
  }

  private outside(byte:number,consume:(row:Row)=>void){
    if(byte===9){
      this.field();
      this.phase="edge";
    }else if(byte===10){
      this.field();
      this.emit(this.at,consume);
    }else if(byte===13){
      this.field();
      this.phase="cr";
    }else if(byte===34&&this.phase==="edge"){
      this.phase="quoted";
    }else{
      check(byte!==34&&this.phase!=="quote_end","quote",this.at-1,"引号位置不合法");
      check(byte!==0,"nul",this.at-1,"资料中不能使用空字节");
      this.add(byte);
      this.phase="plain";
    }
  }

  push(bytes:Uint8Array,consume:(row:Row)=>void){
    check(!this.closed,"closed",this.at,"接收已停止");
    try{
      for(const byte of bytes){
        check(this.recordSize<maxRecord,"record_limit",this.from,"单条资料超过容量");
        this.record[this.recordSize++]=byte;
        this.peak=Math.max(this.peak,this.recordSize);
        this.at++;
        if(this.phase==="cr"){
          check(byte===10,"newline",this.at-1,"引号外回车后须接换行");
          this.emit(this.at,consume);
        }else if(this.phase==="quoted"){
          if(byte===34) this.phase="quote_end";
          else{
            check(byte!==0,"nul",this.at-1,"资料中不能使用空字节");
            this.add(byte);
          }
        }else if(this.phase==="quote_end"&&byte===34){
          this.add(byte);
          this.phase="quoted";
        }else{
          this.outside(byte,consume);
        }
      }
    }catch(error){
      this.closed=true;
      throw error;
    }
  }

  finish(){
    check(!this.closed,"closed",this.at,"接收已停止");
    this.closed=true;
    check(this.recordSize===0,"partial_row",this.from,"最后一条资料不完整");
  }
}

export function cells(fields:readonly (number|string)[]){
  return fields.map(String).map(value=>/[\t\r\n"]/u.test(value)?
    '"'+value.replaceAll('"','""')+'"':value).join("\t");
}
