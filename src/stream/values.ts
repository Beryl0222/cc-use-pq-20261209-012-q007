import {ManifestError,check} from "./table.js";

export function code(value:unknown,at=0){
  check(typeof value==="string"&&/^[A-Za-z][A-Za-z0-9_-]{0,39}$/u.test(value),
    "identifier",at,"编号必须以字母开头");
  return value;
}

export function int(value:unknown,min:number,max:number,at=0){
  check(typeof value==="number"&&Number.isSafeInteger(value)&&min<=value&&value<=max,
    "integer",at,"数量或时刻超出范围");
  return value;
}

export function digits(value:string,min:number,max:number,at=0){
  check(/^(?:0|[1-9]\d{0,11})$/u.test(value),"integer",at,"只接受规范的非负整数");
  return int(Number(value),min,max,at);
}

export function name(value:unknown,at=0){
  check(typeof value==="string"&&value.trim().length&&Array.from(value).length<=200&&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)&&value===value.normalize("NFC"),
    "name",at,"文字为空、含无效控制符或过长");
  return value;
}

export function flag(value:string,at=0){
  check(value==="0"||value==="1","flag",at,"标志只能为 0 或 1");
  return value==="1";
}

export function sha(value:unknown,at=0){
  check(typeof value==="string"&&/^[a-f0-9]{64}$/u.test(value),"sha",at,"摘要格式无效");
  return value;
}

export function shape(value:unknown,fields:string[]){
  check(value!==null&&typeof value==="object"&&!Array.isArray(value),"shape",0,"需要登记对象");
  const record=value as Record<string,unknown>;
  check(Object.keys(record).length===fields.length&&fields.every(k=>Object.hasOwn(record,k)),
    "fields",0,"登记项目与约定不一致");
  return record;
}

export function list(value:unknown,limit:number){
  check(Array.isArray(value)&&value.length<=limit,"list",0,"清单无效或超过容量");
  return value as unknown[];
}

export function unique<T>(list:Iterable<T>,id:(row:T)=>string,category:string){
  const result=new Map<string,T>();
  for(const row of list){
    const key=id(row);
    check(!result.has(key),category,0,"登记编号重复");
    result.set(key,row);
  }
  return result;
}

export const order=(a:string,b:string)=>a<b?-1:a>b?1:0;

export function parse(raw:string){
  try{return JSON.parse(raw) as unknown;}
  catch{throw new ManifestError("json",0,"登记文件不是有效 JSON");}
}
