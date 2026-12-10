'use strict';
const crypto=require('crypto');
const {analyze}=require('./nf-document-analyzer');
module.exports=function(app,auth,pool,ready){
 const digest=t=>crypto.createHash('sha256').update(t).digest('hex');
 const setup=Promise.resolve(ready).then(async()=>{
  await pool.query("CREATE TABLE IF NOT EXISTS senior_agent_config (id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id=1),token_hash TEXT NOT NULL,last_seen TIMESTAMPTZ)");
  await pool.query("CREATE TABLE IF NOT EXISTS senior_extraction_jobs (id BIGSERIAL PRIMARY KEY,plate TEXT NOT NULL,load_number TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','done','failed')),message TEXT,filename TEXT,document_id BIGINT,created_at TIMESTAMPTZ NOT NULL DEFAULT now(),started_at TIMESTAMPTZ,finished_at TIMESTAMPTZ)");
 });
 const plate=v=>String(v||'').toUpperCase().replace(/[^A-Z0-9]/g,'');
 const load=v=>String(v||'').trim();
 const sendError=(res,msg,status=400)=>res.status(status).json({error:msg});
 async function agentAuth(req,res,next){
  const supplied=String(req.get('Authorization')||'').replace(/^Bearer /i,'').trim();
  if(!/^[0-9a-f]{64}$/.test(supplied))return sendError(res,'Agente não autorizado',401);
  try{
   await setup;const q=await pool.query('SELECT token_hash FROM senior_agent_config WHERE id=1');
   if(!q.rowCount||!crypto.timingSafeEqual(Buffer.from(digest(supplied)),Buffer.from(q.rows[0].token_hash)))return sendError(res,'Agente não autorizado',401);
   await pool.query('UPDATE senior_agent_config SET last_seen=now() WHERE id=1');next();
  }catch(e){console.error('Senior agent authorization',e.message);sendError(res,'Serviço indisponível',503)}
 }
 app.post('/api/senior/pair',auth,async(req,res)=>{
  try{await setup;const token=crypto.randomBytes(32).toString('hex');
   await pool.query("INSERT INTO senior_agent_config(id,token_hash) VALUES(1,$1) ON CONFLICT(id) DO UPDATE SET token_hash=$1,last_seen=NULL",[digest(token)]);
   res.json({ok:true,token,notice:'Guarde a chave somente no computador autorizado. Gerar outra invalida a anterior.'});
  }catch(e){console.error('Senior pairing',e.message);sendError(res,'Falha ao configurar integração',503)}
 });
 app.get('/api/senior/status',auth,async(req,res)=>{
  try{await setup;
   const [cfg,jobs]=await Promise.all([pool.query('SELECT last_seen FROM senior_agent_config WHERE id=1'),pool.query('SELECT id,plate,load_number,status,message,filename,document_id,created_at,started_at,finished_at FROM senior_extraction_jobs ORDER BY id DESC LIMIT 30')]);
   res.json({paired:cfg.rowCount>0,last_seen:cfg.rows[0]?.last_seen||null,jobs:jobs.rows});
  }catch(e){console.error('Senior status',e.message);sendError(res,'Falha ao consultar extrações',503)}
 });
 app.post('/api/senior/jobs',auth,async(req,res)=>{
  const p=plate(req.body?.plate),l=load(req.body?.load_number);
  if(!p||!l||p.length>10||l.length>30)return sendError(res,'Selecione uma carga cadastrada');
  try{await setup;
   const q=await pool.query('SELECT dados FROM app_state WHERE id=1');
   const s=q.rows[0]?.dados||{},loads=[...(s.cargas||[]),...(s.cargasArquivadas||[])];
   if(!loads.some(c=>plate(c.placa)===p&&load(c.carga)===l))return sendError(res,'Carga não encontrada no sistema',404);
   const exists=await pool.query("SELECT id FROM senior_extraction_jobs WHERE plate=$1 AND load_number=$2 AND status IN ('queued','running') LIMIT 1",[p,l]);
   if(exists.rowCount)return sendError(res,'Já existe extração pendente para esta carga',409);
   const job=await pool.query("INSERT INTO senior_extraction_jobs(plate,load_number) VALUES($1,$2) RETURNING id",[p,l]);
   res.status(201).json({ok:true,id:job.rows[0].id,status:'queued'});
  }catch(e){console.error('Senior create job',e.message);sendError(res,'Falha ao solicitar extração',503)}
 });
 app.get('/api/senior/agent/ping',agentAuth,(req,res)=>res.json({ok:true,connected:true}));
 app.get('/api/senior/agent/next',agentAuth,async(req,res)=>{
  let client;
  try{client=await pool.connect();await client.query('BEGIN');
   const q=await client.query("SELECT id,plate,load_number FROM senior_extraction_jobs WHERE status='queued' ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1");
   if(!q.rowCount){await client.query('COMMIT');return res.json({job:null})}
   const job=q.rows[0];await client.query("UPDATE senior_extraction_jobs SET status='running',started_at=now(),message='Processando no Senior' WHERE id=$1",[job.id]);
   await client.query('COMMIT');res.json({job});
  }catch(e){if(client)await client.query('ROLLBACK').catch(()=>{});console.error('Senior claim',e.message);sendError(res,'Falha ao obter tarefa',503)}
  finally{if(client)client.release()}
 });
 app.post('/api/senior/agent/jobs/:id/result',agentAuth,async(req,res)=>{
  const id=Number(req.params.id),status=String(req.body?.status||'');
  if(!Number.isSafeInteger(id)||id<1||!['done','failed'].includes(status))return sendError(res,'Resultado inválido');
  const message=String(req.body?.message||'').slice(0,400);
  if(status==='failed'){
   try{const q=await pool.query("UPDATE senior_extraction_jobs SET status='failed',message=$1,finished_at=now() WHERE id=$2 AND status='running' RETURNING id",[message||'Falha na extração',id]);
    return q.rowCount?res.json({ok:true}):sendError(res,'Tarefa não está em execução',409);
   }catch(e){return sendError(res,'Falha ao registrar resultado',503)}
  }
  const b64=String(req.body?.file_base64||''),filename=String(req.body?.filename||'');
  if(b64.length<8||b64.length>11184812||!/^[A-Za-z0-9+/]+={0,2}$/.test(b64))return sendError(res,'PDF inválido ou superior a 8 MB');
  const bytes=Buffer.from(b64,'base64');
  if(bytes.length<8||bytes.length>8*1024*1024||bytes.subarray(0,5).toString()!=='%PDF-')return sendError(res,'PDF inválido');
  const safeFilename=filename.replace(/[^a-zA-Z0-9._-]/g,'_').slice(0,150);
  if(!safeFilename.toLowerCase().endsWith('.pdf'))return sendError(res,'Nome do PDF inválido');
  let client;
  try{
   await setup;client=await pool.connect();await client.query('BEGIN');
   const j=await client.query('SELECT plate,load_number FROM senior_extraction_jobs WHERE id=$1 AND status=$2 FOR UPDATE',[id,'running']);
   if(!j.rowCount){await client.query('ROLLBACK');return sendError(res,'Tarefa não está em execução',409)}
   const job=j.rows[0];
   const d=await client.query("INSERT INTO load_documents(kind,format,plate,load_number,filename,mime,file_bytes) VALUES('nfe','pdf',$1,$2,$3,'application/pdf',$4) RETURNING id",[job.plate,job.load_number,safeFilename,bytes]);
   const documentId=Number(d.rows[0].id);
   await client.query("UPDATE senior_extraction_jobs SET status='done',filename=$1,document_id=$2,message='PDF recebido',finished_at=now() WHERE id=$3",[safeFilename,documentId,id]);
   await client.query('COMMIT');
   // Analysis is best-effort. The original PDF remains stored even if parsing fails.
   try{
    const parsed=await analyze(bytes,'pdf',safeFilename,job.plate,job.load_number);
    if(parsed.items?.length){
     const key='NF_DOC_'+documentId+'_'+safeFilename;
     await pool.query("UPDATE nf_analysis_state SET items=COALESCE(items,'[]'::jsonb)||$1::jsonb,files=COALESCE(files,'[]'::jsonb)||$2::jsonb,updated_at=now() WHERE id=1",[JSON.stringify(parsed.items.map(x=>({...x,file:key}))),JSON.stringify([key])]);
    }
   }catch(e){console.warn('Senior PDF received; analysis pending',e.message)}
   res.json({ok:true,document_id:documentId});
  }catch(e){if(client)await client.query('ROLLBACK').catch(()=>{});console.error('Senior PDF result',e.message);sendError(res,'Falha ao salvar o PDF',503)}
  finally{if(client)client.release()}
 });
};
