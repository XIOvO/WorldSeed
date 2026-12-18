import {mkdirSync,writeFileSync} from "node:fs";
import {randomUUID} from "node:crypto";
import {fileURLToPath} from "node:url";
import {join} from "node:path";
import {evaluateJev} from "./adapters/jev-evaluation.ts";

export function parseArgs(args:string[]){
  const flags=new Set<string>();
  let repeats=1,budgetUsd=.10;
  for(let i=0;i<args.length;i++){
    const flag=args[i];
    if(flags.has(flag))throw Error("jev_options_invalid");
    flags.add(flag);
    if(flag==="--repeat" && /^[123]$/.test(args[i+1]??""))repeats=Number(args[++i]);
    else if(flag==="--budget" && /^0\.\d{1,6}$/.test(args[i+1]??""))budgetUsd=Number(args[++i]);
    else if(!["--live","--suite","--smoke"].includes(flag))throw Error("jev_options_invalid");
  }
  const live=flags.has("--live"), suite=flags.has("--suite") || (!live && !flags.has("--smoke"));
  if((suite && flags.has("--smoke")) || (!suite && repeats!==1) || budgetUsd<=0 || budgetUsd>.10)
    throw Error("jev_options_invalid");
  return {mode:live?"live" as const:"offline" as const,suite,repeats,budgetUsd};
}

const messages:Record<string,string>={
  jev_key_required:"缺少有效的 TYPESAFE_API_KEY。可用 scripts/jev.ps1 -Live 隐藏输入。",
  jev_options_invalid:"参数有误。可选 --live、--smoke 或 --suite、--repeat 1 至 3、--budget 0.10 以内。",
  model_auth_failed:"认证失败，请检查 TypeSafe 官方密钥及权限。",
  model_quota_exhausted:"额度不足，请检查账户余额。",
  model_rate_limited:"服务限流，本次已停止。",
  model_request_invalid:"请求或模型不可用，请检查版本和输入格式。",
  typed_decision_timeout:"请求超时，请先查看控制台用量。",
  typed_decision_network_failed:"网络连接失败，请检查本机对 api.typesafe.ai 的访问。",
  typed_decision_response_invalid:"响应格式或实际模型版本不符合约定。",
  budget_exhausted:"剩余预算不足以预留下一次请求，已在发送前停止。",
};

async function main(){
  const args=parseArgs(process.argv.slice(2));
  const dir=fileURLToPath(new URL("../data/experiments/jev/",import.meta.url));
  mkdirSync(dir,{recursive:true});
  const reportFile=join(dir,args.mode+"-"+randomUUID()+".json");
  const stop=new AbortController();
  process.once("SIGINT",()=>stop.abort());
  console.log(args.mode==="live"?"真实调用 TypeSafe · 本次预算 $"+args.budgetUsd:"离线模拟 · 无网络调用，不评估模型准确率");
  const report=await evaluateJev(args,{key:args.mode==="live"?process.env.TYPESAFE_API_KEY:undefined,signal:stop.signal});
  console.log(report.model+"　完成 "+report.completed+"/"+report.planned+" 次请求，"+report.questions+" 个判断。");
  if(report.usage){
    console.log("输入 "+report.usage.inputTokens+"，输出 "+report.usage.outputTokens+"，已知用量估算 $"+report.estimatedUsd.toFixed(9));
    if(report.unresolvedReserveUsd) console.log("另有一次请求用量未确认，请核对官方账单。");
    if(report.scope==="smoke" && report.rows.length) console.log("接口与响应校验通过。样例匹配　"+(report.rows[0].correct?"是":"否"));
    if(report.metrics?.total){
      const m=report.metrics;
      console.log("整例正确 "+m.correct+"/"+m.total+"，需检查的高风险判断 "+m.flagged.length+"，P50 "+m.medianMs+" ms，P95 "+m.p95Ms+" ms");
      if(m.repeated)console.log("与首轮判断一致 "+m.agreements+"/"+m.repeated);
    }
  }
  writeFileSync(reportFile,JSON.stringify(report,null,2)+"\n",{flag:"wx",mode:0o600});
  console.log("报告　"+reportFile);
  if(report.stop){
    const {code,httpStatus}=report.stop;
    console.error("已停止　"+code+(httpStatus?" HTTP "+httpStatus:"")+"　"+(messages[code]??"请检查报告。"));
    process.exitCode=1;
  }
}
if(import.meta.main)try{await main();}catch(e){
  const code=e instanceof Error?e.message:"";
  console.error(Object.hasOwn(messages,code)?messages[code]:"评测未完成。请检查本地环境与报告目录写入权限。");
  process.exitCode=1;
}
