(function(){
'use strict';
const $=id=>document.getElementById(id);
const picker=$('seniorExtractLoad'),info=$('seniorExtractState');
if(!picker||!info)return;
const safe=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const headers={'Content-Type':'application/json'};
async function json(url,opts={}){
 const r=await fetch(url,{credentials:'same-origin',cache:'no-store',...opts});
 const data=await r.json().catch(()=>({}));
 if(!r.ok)throw Error(data.error||'HTTP '+r.status);
 return data;
}
async function loads(){
 const data=await json('/api/state');
 const old=picker.value;
 const list=[...(data.cargas||[]),...(data.cargasArquivadas||[])];
 picker.innerHTML='<option value="">Selecione a carga...</option>';
 for(const c of list){
  if(!c.carga||!c.placa)continue;
  const opt=document.createElement('option');opt.value=String(c.id);opt.dataset.plate=String(c.placa);opt.dataset.load=String(c.carga);
  opt.textContent='Carga '+c.carga+' | '+c.placa+' | '+(c.cliente||'');
  picker.appendChild(opt);
 }
 if([...picker.options].some(o=>o.value===old))picker.value=old;
}
async function status(){
 const s=await json('/api/senior/status');
 const date=s.last_seen?new Date(s.last_seen).getTime():0;
 const online=date&&Date.now()-date<90000;
 info.textContent=!s.paired?'AGENTE NÃO CONFIGURADO. Instale o programa no Windows e gere a chave de pareamento.':online?'AGENTE CONECTADO — aguardando solicitações.':'AGENTE DESCONECTADO — abra o programa no computador com o Senior.';
 const jobs=s.jobs||[];
 $('seniorExtractionJobs').innerHTML='<h3>Últimas extrações</h3>'+(jobs.length?'<div class="tablewrap"><table><thead><tr><th>Carga</th><th>Placa</th><th>Estado</th><th>Resultado</th></tr></thead><tbody>'+jobs.map(j=>'<tr><td>'+safe(j.load_number)+'</td><td>'+safe(j.plate)+'</td><td>'+safe({queued:'AGUARDANDO AGENTE',running:'PROCESSANDO',done:'PDF RECEBIDO',failed:'FALHOU'}[j.status]||j.status)+'</td><td>'+safe(j.filename||j.message||'—')+'</td></tr>').join('')+'</tbody></table></div>':'<p class="hint">Nenhuma extração solicitada.</p>');
}
$('seniorExtractRequest').addEventListener('click',async()=>{
 const selected=picker.selectedOptions[0],plate=selected?.dataset.plate,load_number=selected?.dataset.load;
 if(!plate||!load_number)return info.textContent='SELECIONE UMA CARGA ANTES DE EXTRAIR.';
 if(!confirm('SOLICITAR EXTRAÇÃO DAS NF-e DA CARGA '+load_number+' / '+plate+' NO SENIOR INSTALADO?'))return;
 const button=$('seniorExtractRequest');button.disabled=true;
 try{
  const r=await json('/api/senior/jobs',{method:'POST',headers,body:JSON.stringify({plate,load_number})});
  info.textContent='EXTRAÇÃO '+r.id+' SOLICITADA. O AGENTE EXECUTARÁ O PROCESSO NO SENIOR QUANDO ESTIVER CONECTADO.';
  await status();
 }catch(e){info.textContent='FALHA: '+e.message}
 finally{button.disabled=false}
});
$('seniorExtractRefresh').addEventListener('click',()=>Promise.all([loads(),status()]).catch(e=>info.textContent=e.message));
$('seniorPairCreate').addEventListener('click',async()=>{
 if(!confirm('GERAR UMA NOVA CHAVE? A CHAVE ANTERIOR DEIXARÁ DE FUNCIONAR E TERÁ DE SER ATUALIZADA NO AGENTE WINDOWS.'))return;
 try{
  const r=await json('/api/senior/pair',{method:'POST',headers,body:'{}'});
  $('seniorPairValue').value=r.token;
  $('seniorPairArea').hidden=false;info.textContent='NOVA CHAVE GERADA. COLE-A NA CONFIGURAÇÃO LOCAL DO AGENTE.';
 }catch(e){info.textContent='Falha ao gerar chave: '+e.message}
});
$('seniorPairCopy').addEventListener('click',async()=>{
 try{await navigator.clipboard.writeText($('seniorPairValue').value);info.textContent='CHAVE COPIADA. NÃO A COMPARTILHE.'}
 catch(e){$('seniorPairValue').select();document.execCommand('copy')}
});
document.querySelector('main>nav button[data-tab="documentos"]')?.addEventListener('click',()=>Promise.all([loads(),status()]).catch(e=>info.textContent=e.message));
Promise.all([loads(),status()]).catch(e=>info.textContent='Não foi possível carregar a integração: '+e.message);
})();