import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {Timetable} from "../src/network/timetable.js";
import {bundle} from "../src/stream/bundle.js";

export const times=()=>{
  const call=(stop:string,arrive:number,depart=arrive)=>({stop,arrive,depart});
  return {
    festival:"Winter",
    stops:[
      {id:"Gate",label:"雪灯入口",stepFree:true,minimum:0},
      {id:"Hill",label:"北坡广场",stepFree:true,minimum:2},
      {id:"Dock",label:"河岸码头",stepFree:true,minimum:1},
      {id:"Ice",label:"冰场",stepFree:true,minimum:0},
      {id:"Steps",label:"石阶平台",stepFree:false,minimum:2}
    ],
    trips:[
      {id:"Shuttle",line:"North",places:6,chairs:1,fare:250,calls:[call("Gate",10),call("Hill",20,21),call("Steps",28)]},
      {id:"Tight",line:"River",places:4,chairs:1,fare:100,calls:[call("Dock",25),call("Ice",30)]},
      {id:"River",line:"River",places:4,chairs:1,fare:170,calls:[call("Dock",27),call("Ice",34)]},
      {id:"Direct",line:"Loop",places:5,chairs:1,fare:390,calls:[call("Gate",14),call("Ice",40)]},
      {id:"Later",line:"Loop",places:8,chairs:2,fare:290,calls:[call("Gate",44),call("Ice",60)]},
      {id:"Return",line:"Loop",places:8,chairs:2,fare:290,calls:[call("Ice",65),call("Gate",83)]}
    ],
    walks:[
      {from:"Hill",to:"Dock",minutes:5,stepFree:true},
      {from:"Steps",to:"Ice",minutes:9,stepFree:false}
    ],
    sources:[
      {id:"Desk",dispatch:true,boarding:[]},
      {id:"NorthCar",dispatch:false,boarding:["Shuttle"]},
      {id:"RiverCar",dispatch:false,boarding:["Tight","River"]},
      {id:"LoopCar",dispatch:false,boarding:["Direct","Later","Return"]}
    ]
  };
};
export const model=()=>new Timetable(times());
export const filter={title:"冬节接驳核账",party:null};

export function issue(ticket="Alpha",places=2,chairs=1,at=1,until=55,from="Gate",to="Ice"){
  return ["issue",ticket,"Family",from,to,at,until,places,chairs];
}
export const board=(ticket:string,trip:string,stop:string,at:number,ready=1)=>["board",ticket,trip,stop,at,ready];
export const cancel=(ticket:string,at:number,why="行程调整")=>["cancel",ticket,at,why];
export const note=(description="候车人说“雪天慢行”")=>["note",description];
export const pack=bundle;

export function issued(){
  return pack("Desk1","Desk",1,[issue(),note('旅客说："送到冰场\t旁站"\n只核第一站')],"\r\n");
}
export function boardedNorth(){
  return pack("North1","NorthCar",1,[board("Alpha","Shuttle","Gate",10)]);
}
export function finished(){
  return Buffer.concat([issued(),boardedNorth(),pack("River1","RiverCar",1,[board("Alpha","River","Dock",26)])]);
}

export async function folder<T>(work:(dir:string)=>Promise<T>){
  const dir=await mkdtemp(join(tmpdir(),"shuttle-"));
  try{return await work(dir);}
  finally{await rm(dir,{recursive:true,force:true});}
}
export async function put(dir:string,name:string,data:Uint8Array|string){
  const path=join(dir,name);
  await writeFile(path,data);
  return path;
}
