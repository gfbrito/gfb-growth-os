/** Medição local: DATABASE_URL=... JWT_ACCESS_SECRET=... JWT_REFRESH_SECRET=... COOKIE_SECRET=... nice -n 10 node --import tsx scripts/medir-trafego-v4.mjs [N]
 * Requer banco _test local com schema aplicado (prisma db push); cria somente registros v4 sintéticos.
 * O servidor Express é iniciado neste processo em porta local efêmera, sem agendadores.
 */
import { performance } from 'node:perf_hooks';

function localUrl(raw, protocols, db = false) {
  let u;
  try { u = new URL(raw); } catch { throw new Error('URL inválida'); }
  if (!protocols.includes(u.protocol) || !['localhost', '127.0.0.1'].includes(u.hostname)) throw new Error('Somente URLs locais são permitidas');
  if (db && (!/^\/[A-Za-z0-9_]+_test$/.test(u.pathname) || u.searchParams.has('host'))) throw new Error('Banco deve terminar em _test e não pode sobrescrever host');
  return u;
}
localUrl(process.env.DATABASE_URL, ['postgres:', 'postgresql:'], true);
const n = Number(process.argv[2] ?? 100);
if (!Number.isInteger(n) || n < 1 || n > 10000) throw new Error('N deve ser inteiro entre 1 e 10000');
const { PrismaClient } = await import('@prisma/client');
const { default: jwt } = await import('jsonwebtoken');
const prisma = new PrismaClient();
const org = 'v4_bench_org', user = 'v4_bench_user';
let server;
try {
  await prisma.organization.upsert({where:{id:org},create:{id:org,name:'Benchmark V4',slug:'v4-benchmark'},update:{}});
  await prisma.user.upsert({where:{id:user},create:{id:user,name:'Benchmark',email:'v4-bench@example.invalid',passwordHash:'disabled'},update:{}});
  await prisma.organizationMember.upsert({where:{organizationId_userId:{organizationId:org,userId:user}},create:{organizationId:org,userId:user,role:'OWNER'},update:{}});
  const now = new Date();
  for (let c=0;c<20;c++) {
    const clientId=`v4_client_${c}`, adAccountId=`act_${100000+c}`;
    await prisma.client.upsert({where:{id:clientId},create:{id:clientId,organizationId:org,name:`Cliente ${c}`,slug:`v4-client-${c}`,createdAt:now,updatedAt:now,selectedAdAccountIds:[adAccountId]},update:{selectedAdAccountIds:[adAccountId]}});
    await prisma.adsAccount.createMany({data:[{clientId,adAccountId,name:'Conta sintética',lastFullSyncAt:now}],skipDuplicates:true});
    const campaigns=[], adsets=[], ads=[], insights=[], leads=[];
    for (let a=0;a<50;a++) {
      const id=String(1000000+c*100+a), adset=String(2000000+c*100+a), ad=String(3000000+c*100+a);
      campaigns.push({clientId,id,adAccountId,name:`Campanha ${a}`,effectiveStatus:'ACTIVE'});
      adsets.push({clientId,id:adset,adAccountId,campaignId:id,name:`Conjunto ${a}`,effectiveStatus:'ACTIVE'});
      ads.push({clientId,id:ad,adAccountId,campaignId:id,adsetId:adset,name:`Anúncio ${a}`,effectiveStatus:'ACTIVE'});
      for(let d=0;d<365;d+=3) insights.push({clientId,adAccountId,campaignId:id,adsetId:adset,adId:ad,date:new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate()-d-1)),spend:30,impressions:500,clicks:20,leads:2});
    }
    for(let i=0;i<1000;i++) leads.push({clientId,id:String(10000000+c*1000+i),adAccountId,formId:'100',campaignId:String(1000000+c*100+i%50),createdTime:new Date(now.getTime()-(i%365)*86400000),name:`Lead ${i}`,notifyStatus:'SKIPPED'});
    await prisma.adsCampaign.createMany({data:campaigns,skipDuplicates:true});
    await prisma.adsAdset.createMany({data:adsets,skipDuplicates:true});
    await prisma.adsAd.createMany({data:ads,skipDuplicates:true});
    await prisma.adsInsightDaily.createMany({data:insights,skipDuplicates:true});
    await prisma.adsLead.createMany({data:leads,skipDuplicates:true});
  }
  const { logger } = await import('../src/utils/logger.ts');
  logger.level = 'silent';
  const { buildApp } = await import('../src/app.ts');
  server = buildApp().listen(0,'127.0.0.1');
  await new Promise((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});
  const base=`http://127.0.0.1:${server.address().port}`;
  const token=jwt.sign({sub:user,sv:0},process.env.JWT_ACCESS_SECRET,{algorithm:'HS256',expiresIn:'1h'});
  const routes=['visao-geral','campanhas','criativos','leads'];
  console.log(`Dados: 20 clientes, 1000 campanhas, 20000 leads, 122000 insights, 12 meses; N=${n}; chamadas sequenciais, cliente 0, período 30d.`);
  for(const route of routes) {
    const url=new URL(`/api/traffic/v4_client_0/${route}?conta=act_100000&periodo=30d`,base);
    const values=[];
    for(let i=0;i<n+1;i++) {
      const start=performance.now();
      const response=await fetch(url,{headers:{authorization:`Bearer ${token}`},redirect:'error'});
      await response.arrayBuffer();
      if(!response.ok) throw new Error(`${route}: HTTP ${response.status}`);
      if(i) values.push(performance.now()-start);
    }
    values.sort((a,b)=>a-b);
    const p=q=>values[Math.ceil(q*values.length)-1].toFixed(2);
    console.log(`${route}: p50=${p(.5)} ms p95=${p(.95)} ms (n=${n})`);
  }
} finally {
  if(server) await new Promise(resolve=>server.close(resolve));
  await prisma.$disconnect();
}
