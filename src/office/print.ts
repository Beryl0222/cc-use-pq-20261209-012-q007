import {digest} from "../stream/table.js";
import {type Intake} from "./intake.js";
import {publish,selection} from "./certificates.js";

function html(value:unknown){
  return String(value).replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;")
    .replaceAll('"',"&quot;").replaceAll("'","&#39;");
}

const states={open:"等待上车",complete:"已完成",missed:"错过班次",cancelled:"已撤销"};

export function printable(data:Intake,filter:ReturnType<typeof selection>){
  const receipt=publish(data,filter);
  const title=html(filter.title);
  const lines=["<!doctype html>",'<html lang="zh"><head><meta charset="utf-8"><title>'+title,
    "</title></head><body><h1>"+title+"</h1>",
    "<p>资料摘要 "+html(receipt.signature)+"</p>",
    "<table><thead><tr><th>票号</th><th>起点</th><th>终点</th><th>人数</th><th>状态</th></tr></thead><tbody>"];
  for(const ticket of receipt.tickets){
    lines.push("<tr><td>"+html(ticket.id)+"</td><td>"+html(ticket.from)+"</td><td>"+html(ticket.to)+
      "</td><td>"+html(ticket.passengers)+"</td><td>"+html(states[ticket.status])+"</td></tr>");
  }
  lines.push("</tbody></table>","<p>已核销费用 "+html(receipt.travelFare)+"</p>","</body></html>");
  const text=lines.join("\n")+"\n";
  return {text,proof:receipt.signature,sha256:digest(text),tickets:receipt.counts.issued};
}
