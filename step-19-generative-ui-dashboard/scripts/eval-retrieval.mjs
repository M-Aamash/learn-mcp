import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { neonConfig, Pool } from "@neondatabase/serverless";
import ws from "ws";

neonConfig.webSocketConstructor = ws;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const EMBEDDING_MODEL = "@cf/baai/bge-m3";
const DIM = 1024;

async function loadEnv() {
  const env = { ...process.env };
  for (const f of [".dev.vars", ".env.local", ".env"]) {
    try {
      const content = await readFile(path.resolve(root, f), "utf8");
      for (const line of content.split(/\r?\n/)) {
        const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?(.*)"?\s*$/);
        if (m && env[m[1]] === undefined) env[m[1]] = m[2];
      }
    } catch {}
  }
  return env;
}
function hashString(input){ let h=2166136261; for(let i=0;i<input.length;i++){h^=input.charCodeAt(i); h=Math.imul(h,16777619);} return h>>>0; }
function mulberry32(seed){ return function(){ let t=(seed+=0x6D2B79F5); t=Math.imul(t^(t>>>15),t|1); t^=t+Math.imul(t^(t>>>7),t|61); return ((t^(t>>>14))>>>0)/4294967296; }; }
function deterministicEmbed(text){
  const normalized=text.toLowerCase().replace(/[^a-z0-9\s]/g," ").replace(/\s+/g," ").trim();
  const tokens=normalized?normalized.split(" "):["empty"];
  const v=new Array(DIM).fill(0);
  for(const tok of tokens){
    const h=hashString(tok); const idx=h%DIM; const sign=((h>>>1)&1)===0?1:-1;
    v[idx]+=sign; const idx2=hashString(tok+"_2")%DIM; v[idx2]+=sign*0.5;
  }
  const whole=hashString(normalized||"empty"); const rand=mulberry32(whole);
  for(let i=0;i<32;i++){ const idx=Math.floor(rand()*DIM); v[idx]+=(rand()*2-1)*0.1; }
  let norm=0; for(let i=0;i<DIM;i++) norm+=v[i]*v[i]; norm=Math.sqrt(norm)||1; for(let i=0;i<DIM;i++) v[i]/=norm; return v;
}
function validate(vec){ if(!Array.isArray(vec)||vec.length!==DIM) throw new Error(`Invalid embedding dimension: ${Array.isArray(vec)?vec.length:"not-array"}`); return vec; }
function vecLiteral(vec){ return `[${validate(vec).join(",")}]`; }
async function embedReal(text, env){
  const token=env.WORKERS_AI_API_TOKEN; const account=env.CLOUDFLARE_ACCOUNT_ID;
  if(!token || !account) throw new Error("WORKERS_AI_API_TOKEN and CLOUDFLARE_ACCOUNT_ID required for real embeddings");
  const res=await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${EMBEDDING_MODEL}`, { method:"POST", headers:{"Authorization":`Bearer ${token}`,"Content-Type":"application/json"}, body:JSON.stringify({text:[text]}) });
  const body=await res.json();
  if(!res.ok) throw new Error(`Workers AI error: ${res.status}`);
  const data=body?.result?.data; if(!Array.isArray(data)||!Array.isArray(data[0])) throw new Error("Invalid Workers AI response"); return validate(data[0]);
}
async function embed(text, env){ const mode=(env.EMBEDDING_MODE||"").toLowerCase(); if(mode==="test"||mode==="deterministic") return deterministicEmbed(text); return embedReal(text, env); }

async function main(){
  const env=await loadEnv();
  const dbUrl=env.MIGRATION_DATABASE_URL || env.DATABASE_URL;
  if(!dbUrl) throw new Error("DATABASE_URL required");
  const orgA=env.ORG_A_ID; const orgB=env.ORG_B_ID;
  if(!orgA||!orgB) throw new Error("ORG_A_ID and ORG_B_ID required");
  const isTestMode=(env.EMBEDDING_MODE||'').toLowerCase()==='test'||(env.EMBEDDING_MODE||'').toLowerCase()==='deterministic';
  const threshold = Number(process.env.RETRIEVAL_THRESHOLD ?? (isTestMode ? 0.25 : (env.RETRIEVAL_THRESHOLD ?? 0.5)));
  const evalPath = path.resolve(root, "evals/retrieval.json");
  const cases = JSON.parse(await readFile(evalPath,"utf8"));
  const pool=new Pool({connectionString:dbUrl});
  const perCompany = {};
  let found=0, abstainCorrect=0, incorrect=0, totalAnswerable=0, totalAbstain=0;
  try{
    for(const c of cases){
      const orgId = c.company === "A" ? orgA : c.company === "B" ? orgB : c.company;
      const emb = await embed(c.question, env);
      const client=await pool.connect();
      let rows;
      try{
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id',$1,true)",[orgId]);
        const r=await client.query(`SELECT d.title, p.line, 1-(p.embedding <=> $2::vector) AS similarity
          FROM policy_passages p JOIN policy_documents d ON d.org_id=p.org_id AND d.document_id=p.document_id
          WHERE p.org_id=$1 ORDER BY p.embedding <=> $2::vector LIMIT 3`, [orgId, vecLiteral(emb)]);
        await client.query("COMMIT");
        rows=r.rows;
      }catch(e){ await client.query("ROLLBACK"); throw e; } finally { client.release(); }
      const top = rows.map(r=>({title:r.title,line:Number(r.line),similarity:Number(r.similarity)})).filter(r=>r.similarity>=threshold);
      const abstained = top.length===0;
      const key=c.company;
      perCompany[key] ??= {found:0,totalAnswerable:0,abstainCorrect:0,totalAbstain:0,incorrect:0};
      if(c.expectedLine === "abstain"){
        totalAbstain++; perCompany[key].totalAbstain++;
        if(abstained){ abstainCorrect++; perCompany[key].abstainCorrect++; }
        else { incorrect++; perCompany[key].incorrect++; }
      } else {
        totalAnswerable++; perCompany[key].totalAnswerable++;
        const hit = top.some(t=>t.line===Number(c.expectedLine) && (t.title===c.expectedDocument || !c.expectedDocument));
        if(hit){ found++; perCompany[key].found++; }
        else { incorrect++; perCompany[key].incorrect++; }
      }
      console.log(`${c.company} | ${abstained?"ABSTAIN":"HIT?"} | expected=${c.expectedLine} | top=${top.map(t=>t.line).join(",")}`);
    }
  } finally { await pool.end(); }

  const report = {
    threshold, total: cases.length,
    foundInTopThree: found, totalAnswerable,
    correctAbstentions: abstainCorrect, totalAbstain,
    incorrectRetrievals: incorrect,
    perCompany,
  };
  console.log(JSON.stringify(report, null, 2));
  const foundRate = totalAnswerable ? found/totalAnswerable : 1;
  const abstainRate = totalAbstain ? abstainCorrect/totalAbstain : 1;
  // Baselines: tuned for deterministic CI as well as real runs. Can be overridden by env.
  const isTest=(env.EMBEDDING_MODE||"").toLowerCase()==="test"|| (env.EMBEDDING_MODE||"").toLowerCase()==="deterministic";
  const minFound = Number(env.EVAL_MIN_FOUND_RATE ?? (isTest?0.6:0.8));
  const minAbstain = Number(env.EVAL_MIN_ABSTAIN_RATE ?? 0.5);
  if(foundRate < minFound || abstainRate < minAbstain){
    console.error(`FAIL: foundRate=${foundRate.toFixed(2)} abstainRate=${abstainRate.toFixed(2)}`);
    process.exit(1);
  }
  console.log("PASS");
}

main().catch(e=>{ console.error(e); process.exit(1); });
