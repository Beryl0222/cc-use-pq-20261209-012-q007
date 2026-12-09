import {check,ManifestError,maxFile} from "./stream/table.js";
import {code,digits,flag,name,shape} from "./stream/values.js";
import {minuteLimit,Timetable} from "./network/timetable.js";
import {paths} from "./network/paths.js";
import {intake,readJson} from "./office/intake.js";
import {extract,durable} from "./office/evidence.js";
import {manifest,publish,selection,verify} from "./office/certificates.js";
import {observed,reconcile,receipts,scope} from "./office/reconciliation.js";
import {accounts,crowd,journeyCompare,station,transfers} from "./office/service.js";
import {compareTickets,expectedTickets,overview} from "./office/inspect.js";

import {accessible,rights,stranded} from "./office/accessibility.js";
import {convert} from "./stream/import.js";
import {printable} from "./office/print.js";
import {sheet,reviewSheet,sealSheet,verifySheet,boardingWindow} from "./office/runSheet.js";

import {claims,disputes,sealDisputes,verifyDisputes} from "./office/disputes.js";
import {gateIntake,headcountRequest,writeSeal} from "./gate/service.js";
import {GateError} from "./gate/gate.js";

const journey=["--from","--to","--after","--until","--size","--chairs","--limit"];
const display=["--title","--party"];
const hours=["--after","--until"];
const gateIO=["--setup","--events"];
const commands:Record<string,string[]>={
  disputes:["--request"],"seal-disputes":["--request","--output"],"verify-disputes":["--request","--report"],
  "gate-apply":[...gateIO],"gate-snapshot":[...gateIO,"--at"],"gate-ticket":[...gateIO,"--id"],
  "gate-headcount":gateIO,"gate-reconcile":[...gateIO,"--request"],
  "gate-seal":[...gateIO,"--output"],"gate-verify":[...gateIO,"--report"],
  catalogue:[],convert:["--output"],print:[...display,"--output"],access:["--stop"],rights:["--id"],stranded:["--at"],
  sheet:["--request"],"seal-sheet":["--request","--output"],"verify-sheet":["--request","--report"],boardings:hours,intake:[],plan:journey,ticket:["--id"],trip:["--id"],
  station:["--id",...hours],crowd:hours,transfers:["--stop"],accounts:[],pending:["--at"],
  receipts:["--after","--limit","--source"],locate:["--from","--to"],evidence:["--request"],
  reconcile:["--request"],check:["--request"],compare:["--other","--id"],
  manifest:display,publish:[...display,"--output"],verify:["--report"]
};

const help=[
  "冬季活动接驳凭单工作台",
  "运行：node dist/src/cli.js 命令 --timetable 登记.json --input 来件.tsv [--chunk 字节]",
  "disputes --request 乘车异议.json 核对票段",
  "seal-disputes --request 乘车异议.json --output 核定.json",
  "verify-disputes --request 乘车异议.json --report 核定.json",
  "gate-apply --setup 入口.json --events 入口事件.json 办理到站、换口与核销",
  "gate-snapshot --setup 入口.json --events 入口事件.json --at 时间 查看两口承诺与可售名额",
  "gate-ticket --setup 入口.json --events 入口事件.json --id 票号 查询单个旅客资格",
  "gate-headcount --setup 入口.json --events 入口事件.json 按车门统计唯一核销旅客",
  "gate-reconcile --setup 入口.json --events 入口事件.json --request 点客.json",
  "gate-seal --setup 入口.json --events 入口事件.json --output 入口封口.json",
  "gate-verify --setup 入口.json --events 入口事件.json --report 入口封口.json",
  "catalogue 查看线路、车站及来源登记",
  "intake 查看运营包接收状态",
  "convert --output 来件.tsv 转换结构化资料",
  "access [--stop 站点] 查询车次及通道无障碍资源",
  "rights --id 票号 查询本票段可核销来源",
  "stranded --at 时间 查询无法按原计划换乘的人",
  "sheet --request 排班.json 核对区间载客",
  "seal-sheet --request 排班.json --output 回执.json 签发排班核对回执",
  "verify-sheet --request 排班.json --report 回执.json 复算排班回执",
  "boardings --after 时间 --until 时间",
  "print --title 标题 --output 凭单.html",
  "plan --from 站点 --to 站点 --after 时间 --until 时限 [--size 人数] [--chairs 数量] [--limit 条数]",
  "ticket --id 票号",
  "trip --id 班次",
  "station --id 站点 --after 时间 --until 时间",
  "crowd --after 时间 --until 时间",
  "transfers [--stop 站点]",
  "accounts 查看按线路核销的现场费用",
  "pending --at 时间",
  "receipts [--after 字节] [--limit 条数] [--source 来源]",
  "locate --from 字节 --to 字节",
  "evidence --request 文件",
  "reconcile --request 现场点客文件",
  "check --request 预约名单",
  "compare --other 另一次运营资料 --id 票号",
  "manifest --title 标题 [--party 团体]",
  "publish --title 标题 [--party 团体] --output 凭单.json",
  "verify --report 凭单.json"
].join("\n");

class Options {
  private readonly args=new Map<string,string>();
  constructor(command:string,raw:string[]){
    check(Object.hasOwn(commands,command),"command",0,"未知接驳命令");
    const allowed=["--timetable","--input","--chunk",...commands[command]];
    for(let i=0;i<raw.length;i+=2){
      const key=raw[i],value=raw[i+1];
      check(allowed.includes(key)&&value&&!value.startsWith("--")&&!this.args.has(key),"option",0,"选项重复、无值或无效 "+key);
      this.args.set(key,value);
    }
  }
  get(key:string){
    const value=this.args.get(key);
    check(value,"option",0,"缺少 "+key);
    return value;
  }
  optional(key:string){
    const value=this.args.get(key);
    return value?code(value):undefined;
  }
  int(key:string,from:number,to:number,defaultValue?:number){
    if(defaultValue!==undefined&&!this.args.has(key)) return defaultValue;
    return digits(this.get(key),from,to);
  }
  id(key:string){return code(this.get(key));}
  selected(){return selection({title:name(this.get("--title")),party:this.optional("--party")??null});}
}

async function main(command:string,raw:string[]){
  const options=new Options(command,raw);
  if(command.startsWith("gate-")){
    const intake2=await gateIntake(options.get("--setup"),options.get("--events"));
    const desk=intake2.desk;
    switch(command){
      case "gate-apply":
        return {accepted:intake2.accepted,duplicates:intake2.duplicates,
          shards:desk.shards,sha256:intake2.sha256};
      case "gate-snapshot":
        return {sha256:intake2.sha256,gates:desk.snapshot(options.int("--at",0,minuteLimit))};
      case "gate-ticket":
        return desk.inspect(options.id("--id"));
      case "gate-headcount":
        return {sha256:intake2.sha256,headcount:desk.headcount()};
      case "gate-reconcile":{
        const request=headcountRequest(await readJson(options.get("--request")));
        return {name:request.name,...desk.reconcile(request.counts)};
      }
      case "gate-seal":{
        const sealed=desk.seal();
        await writeSeal(options.get("--output"),sealed);
        return {signature:sealed.signature,events:sealed.events};
      }
      case "gate-verify":
        return desk.verify(await readJson(options.get("--report"),8*1024*1024));
      default:
        throw new GateError("command",0,"未知入口命令");
    }
  }
  const schedule=new Timetable(await readJson(options.get("--timetable")));
  if(command==="catalogue") return schedule.catalogue();
  const path=options.get("--input");
  if(command==="convert"){
    const result=convert(await readJson(path,8*1024*1024),schedule);
    await durable(options.get("--output"),result.tape);
    return {sha256:result.sha256,bytes:result.bytes,bundles:result.bundles};
  }
  const size=options.int("--chunk",1,262144,8192);
  const source=await intake(path,schedule,size,!["publish","verify","compare","plan"].includes(command));
  const lookup=source.desk.tickets;
  const period=()=>[options.int("--after",0,minuteLimit),options.int("--until",1,minuteLimit)] as const;
  switch(command){
    case "disputes":return disputes(source,claims(await readJson(options.get("--request"))));
    case "seal-disputes":{
      const result=sealDisputes(source,claims(await readJson(options.get("--request"))));
      await durable(options.get("--output"),JSON.stringify(result,null,2)+"\n");
      return {signature:result.signature,claims:result.review.decision.length};
    }
    case "verify-disputes":return verifyDisputes(source,claims(await readJson(options.get("--request"))),await readJson(options.get("--report"),8388608));
    case "access":return accessible(source,options.optional("--stop"));
    case "rights":return rights(source,options.id("--id"));
    case "stranded":return stranded(source,options.int("--at",0,minuteLimit));
    case "boardings":return boardingWindow(source,...period());
    case "sheet":return reviewSheet(source,sheet(await readJson(options.get("--request"))));
    case "verify-sheet":return verifySheet(source,sheet(await readJson(options.get("--request"))),await readJson(options.get("--report"),8388608));
    case "seal-sheet":{
      const result=sealSheet(source,sheet(await readJson(options.get("--request"))));
      await durable(options.get("--output"),JSON.stringify(result,null,2)+"\n");
      return {signature:result.signature,rows:result.rows.length};
    }
    case "print":{
      const result=printable(source,options.selected());
      await durable(options.get("--output"),result.text);
      return {signature:result.proof,sha256:result.sha256,tickets:result.tickets};
    }
    case "intake":return overview(source);
    case "ticket":return lookup.get(options.id("--id"));
    case "trip":return lookup.loads.report(schedule.trip(options.id("--id")));
    case "station":return station(source,options.id("--id"),...period());
    case "crowd":return crowd(source,...period());
    case "transfers":return transfers(source,options.optional("--stop"));
    case "accounts":return accounts(source);
    case "pending":return lookup.inspect(options.int("--at",0,minuteLimit));
    case "receipts":return receipts(source,options.int("--after",0,maxFile,0),options.int("--limit",1,100,20),options.optional("--source"));
    case "locate":return scope(source,options.int("--from",0,maxFile),options.int("--to",1,maxFile));
    case "evidence":return extract(path,source,shape(await readJson(options.get("--request"),128000),["points"]).points);
    case "reconcile":return reconcile(source,observed(await readJson(options.get("--request"))));
    case "check":return compareTickets(source,expectedTickets(await readJson(options.get("--request"))));
    case "compare":return journeyCompare(source,await intake(options.get("--other"),schedule,size),options.id("--id"));
    case "manifest":return manifest(source,options.selected());
    case "verify":return verify(source,await readJson(options.get("--report"),8*1024*1024));
    case "plan":{
      const [after,by]=period();
      const places=options.int("--size",1,30,1);
      return paths(schedule,lookup.loads,{from:options.id("--from"),to:options.id("--to"),after,by,
        load:{places,chairs:options.int("--chairs",0,places,0)}},options.int("--limit",1,20,3));
    }
    case "publish":{
      const result=publish(source,options.selected());
      await durable(options.get("--output"),JSON.stringify(result,null,2)+"\n");
      return {signature:result.signature,tickets:result.counts.issued};
    }
    default:throw new ManifestError("command",0,"无法执行该命令");
  }
}

const [command,...args]=process.argv.slice(2);
if(!command||command==="--help"){
  console.log(help);
}else{
  try{
    console.log(JSON.stringify(await main(command,args),null,2));
  }catch(error){
    if(error instanceof ManifestError||error instanceof GateError){
      console.error(JSON.stringify({error:error.code,offset:error.at,message:error.message}));
      process.exitCode=2;
    }else{
      console.error(JSON.stringify({error:"io",message:error instanceof Error?error.message:String(error)}));
      process.exitCode=1;
    }
  }
}
