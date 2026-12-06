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

function hashString(input) { let h = 2166136261; for (let i=0;i<input.length;i++){ h ^= input.charCodeAt(i); h=Math.imul(h,16777619);} return h>>>0; }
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
function validate(vec){
  if(!Array.isArray(vec) || vec.length!==DIM) throw new Error(`Invalid embedding dimension: ${Array.isArray(vec)?vec.length:"not-array"}`);
  return vec;
}
function vecLiteral(vec){ return `[${validate(vec).join(",")}]`; }

async function embedReal(text, env){
  const token=env.WORKERS_AI_API_TOKEN; const account=env.CLOUDFLARE_ACCOUNT_ID;
  if(!token || !account) throw new Error("WORKERS_AI_API_TOKEN and CLOUDFLARE_ACCOUNT_ID required for real embeddings");
  const res=await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${EMBEDDING_MODEL}`, {
    method:"POST", headers:{"Authorization":`Bearer ${token}`,"Content-Type":"application/json"}, body:JSON.stringify({text:[text]})
  });
  const body=await res.json();
  if(!res.ok) throw new Error(`Workers AI error: ${res.status} ${JSON.stringify(body).slice(0,200)}`);
  const data=body?.result?.data;
  if(!Array.isArray(data)||!Array.isArray(data[0])) throw new Error("Invalid Workers AI response");
  return validate(data[0]);
}
async function embed(text, env){
  const mode=(env.EMBEDDING_MODE||"").toLowerCase();
  if(mode==="test"||mode==="deterministic") return deterministicEmbed(text);
  return embedReal(text, env);
}

function splitIntoRulePassages(text){
  const lines=text.replace(/\r\n/g,"\n").split("\n");
  const passages=[]; let current=null;
  const flush=()=>{ if(!current) return; const content=current.parts.join(" ").replace(/\s+/g," ").trim(); if(content) passages.push({line:current.line, content}); current=null; };
  for(let i=0;i<lines.length;i++){
    const trimmed=lines[i].trim(); if(!trimmed){ flush(); continue; }
    const lineNo=i+1; const isNumbered=/^(\d+[\.)]|[-*])\s+/.test(trimmed);
    if(isNumbered){ flush(); current={line:lineNo, parts:[trimmed]}; }
    else if(current){ current.parts.push(trimmed); }
    else { current={line:lineNo, parts:[trimmed]}; }
  }
  flush(); return passages;
}

async function loadDoc(pool, orgId, docId, title, filePath, env){
  const content=await readFile(filePath,"utf8");
  const passages=splitIntoRulePassages(content);
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id',$1,true)",[orgId]);
    await client.query(`INSERT INTO policy_documents (org_id,document_id,title,updated_at) VALUES ($1,$2,$3,now())
      ON CONFLICT (org_id,document_id) DO UPDATE SET title=EXCLUDED.title, updated_at=now()`, [orgId,docId,title]);
    await client.query(`DELETE FROM policy_passages WHERE org_id=$1 AND document_id=$2`, [orgId,docId]);
    for(const p of passages){
      const emb=await embed(p.content, env);
      validate(emb);
      await client.query(`INSERT INTO policy_passages (org_id,document_id,line,content,embedding) VALUES ($1,$2,$3,$4,$5::vector)`,
        [orgId,docId,p.line,p.content,vecLiteral(emb)]);
    }
    await client.query("COMMIT");
    console.log(`[${orgId}] loaded ${docId} (${passages.length} passages)`);
  }catch(e){ await client.query("ROLLBACK"); throw e; } finally { client.release(); }
}

async function embedProducts(pool, orgId, env){
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id',$1,true)",[orgId]);
    const r=await client.query(`SELECT product_id, name, COALESCE(description,'') AS description FROM products WHERE org_id=$1`,[orgId]);
    for(const row of r.rows){
      const text = row.description?.trim() || `${row.name} product`;
      const emb=await embed(text, env);
      await client.query(`UPDATE products SET description = COALESCE(NULLIF(description,''), $3), description_embedding=$4::vector WHERE org_id=$1 AND product_id=$2`,
        [orgId,row.product_id,text,vecLiteral(emb)]);
    }
    await client.query("COMMIT");
    console.log(`[${orgId}] embedded ${r.rows.length} products`);
  }catch(e){ await client.query("ROLLBACK"); throw e; } finally { client.release(); }
}

async function main(){
  const env=await loadEnv();
  const dbUrl=env.MIGRATION_DATABASE_URL || env.DATABASE_URL;
  if(!dbUrl) throw new Error("DATABASE_URL/MIGRATION_DATABASE_URL required");
  const orgA=env.ORG_A_ID; const orgB=env.ORG_B_ID;
  if(!orgA || !orgB) throw new Error("ORG_A_ID and ORG_B_ID required");
  const pool=new Pool({connectionString:dbUrl});
  try{
    await loadDoc(pool, orgA, "company-a-policies", "Company A Sales Policies", path.resolve(root,"data/policies/company-a.md"), env);
    await loadDoc(pool, orgB, "company-b-policies", "Company B Sales Policies", path.resolve(root,"data/policies/company-b.md"), env);
    await embedProducts(pool, orgA, env);
    await embedProducts(pool, orgB, env);
  } finally { await pool.end(); }
}

main().catch(e=>{ console.error(e); process.exit(1); });
