import test from "node:test";
import assert from "node:assert/strict";
import {TableReader,maxRecord,cells,digest,type Row} from "../src/stream/table.js";
import {Bundles,type Batch} from "../src/stream/bundle.js";
import {issued,finished,pack,issue,note} from "./fixture.js";

function parse(data:Buffer,ends:number[]){
  const reader=new TableReader();
  const rows:Row[]=[];
  const batches:Batch[]=[];
  const groups=new Bundles(part=>batches.push(part));
  let start=0;
  let fault:unknown;
  try{
    for(const end of [...ends,data.length]){
      reader.push(data.subarray(start,end),row=>{
        rows.push(row);
        groups.row(row);
      });
      start=end;
    }
    reader.finish();
    groups.finish(reader.offset);
  }catch(error){
    fault=error;
  }
  const err=fault as {code:string;at:number}|undefined;
  return {rows,batches,offset:reader.offset,peak:reader.peakBytes,error:err?{code:err.code,at:err.at}:null};
}

test("带引号多行备注在每一个字节切点上不变",()=>{
  const data=issued();
  const all=parse(data,[]);
  assert.equal(all.error,null);
  assert.equal(all.rows.length,4);
  assert.equal(all.batches[0].records.length,2);
  assert.equal(all.rows[2].fields[1],'旅客说："送到冰场\t旁站"\n只核第一站');
  for(let i=0;i<=data.length;i++){
    const split=parse(data,[i]);
    assert.deepEqual(split,all);
  }
  const remark=all.rows[2].point;
  assert.equal(digest(data.subarray(remark.from,remark.to)),remark.sha256);
  assert.equal(remark.row,3);
});

test("运营包以真实封口为准并在任意切分下维持顺序",()=>{
  const data=finished();
  const full=parse(data,[]);
  const broken=parse(data,[...data.keys()]);
  assert.deepEqual(broken,full);
  assert.deepEqual(full.batches.map(x=>x.source),["Desk","NorthCar","RiverCar"]);
  const middle=full.batches[1];
  assert.equal(middle.begin.from,full.batches[0].end.to);
  assert.equal(full.offset,data.length);
  assert.ok(full.peak>32&&full.peak<maxRecord);
});

test("同样的语义采用不同物理记录行尾时可核验重复",()=>{
  const unix=pack("Desk1","Desk",1,[issue(),note("已核对")]);
  const dos=pack("Desk1","Desk",1,[issue(),note("已核对")],"\r\n");
  const a=parse(unix,[]);
  const b=parse(dos,[...dos.keys()]);
  assert.equal(a.error,null);
  assert.equal(b.error,null);
  assert.equal(a.batches[0].payload,b.batches[0].payload);
  assert.notEqual(a.batches[0].begin.sha256,b.batches[0].begin.sha256);
  assert.notEqual(a.batches[0].end.to,b.batches[0].end.to);
});

test("断尾、缺行及不完整引号都保留正确事务前缀",()=>{
  const one=issued();
  const next=pack("Desk2","Desk",2,[note('复查"资料"\n下一行')]);
  for(const width of [1,7,next.indexOf(10)+1,next.length-1]){
    const partial=Buffer.concat([one,next.subarray(0,width)]);
    const whole=parse(partial,[]);
    assert.deepEqual(parse(partial,[...partial.keys()]),whole);
    assert.ok(whole.error);
    assert.equal(whole.batches.length,1);
    assert.equal(whole.batches[0].id,"Desk1");
  }
});

test("裸回车、裸引号和空字节各自报告原坐标",()=>{
  for(const [text,code,at] of [["bad\rX\n","newline",4],['bad"x\n',"quote",3],["a\0b\n","nul",1]] as const){
    const data=Buffer.from(text);
    const result=parse(data,[]);
    assert.deepEqual(result.error,{code,at});
    assert.deepEqual(parse(data,[...data.keys()]),result);
    assert.equal(result.batches.length,0);
  }
});

test("引号结束后只能分项或分行",()=>{
  const junk=Buffer.from('"abc"x\n');
  assert.equal(parse(junk,[5]).error?.code,"quote");
  const line=cells(['x"y',"头\t尾","双\n行"]);
  assert.equal(line,'"x""y"\t"头\t尾"\t"双\n行"');
  const valid=pack("One","Desk",1,[note("头\t尾")]);
  assert.equal(parse(valid,[...valid.keys()]).error,null);
});

test("非法 UTF-8 只在实际行坐标报告一次",()=>{
  const row=Buffer.concat([Buffer.from("bad\t"),Buffer.from([0xe7,0x80]),Buffer.from("\n")]);
  const prev=issued();
  const data=Buffer.concat([prev,row]);
  const fault=parse(data,[prev.length+5]);
  assert.equal(fault.batches.length,1);
  assert.deepEqual(fault.error,{code:"utf8",at:prev.length});
});

test("超长记录在固定边界终止且不跨进后续包",()=>{
  const bytes=Buffer.concat([Buffer.from('"'),Buffer.alloc(maxRecord+50,116),Buffer.from('"\n'),issued()]);
  for(const cut of [[],[1],[maxRecord-1,maxRecord+1]]){
    const result=parse(bytes,cut);
    assert.equal(result.error?.code,"record_limit");
    assert.equal(result.offset,maxRecord);
    assert.equal(result.peak,maxRecord);
    assert.equal(result.batches.length,0);
  }
});

test("篡改事项、计数和版本分别被封口拒绝",()=>{
  const text=issued().toString("utf8");
  const marker=text.indexOf("seal\t");
  const cases=[
    [text.replace("Family","Other"),"seal_digest"],
    [text.replace("seal\tDesk1\t2","seal\tDesk1\t3"),"seal_id"],
    [text.replace("seal\tDesk1","seal\tElse"),"seal_id"],
    [text.slice(0,marker),"open_bundle"]
  ];
  for(const [changed,code] of cases){
    const result=parse(Buffer.from(changed),[1,15,65]);
    assert.equal(result.error?.code,code);
    assert.equal(result.batches.length,0);
  }
});
