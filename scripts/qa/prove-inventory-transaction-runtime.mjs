#!/usr/bin/env node
// #2764 / #7320228269. QA-only proof; not an Enterprise gate validator.
// A real provider session reaches the existing unmodified Next API. Never
// launch the app with the fixture controller's admin key. No Stripe or mail.
import { randomBytes } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { createClient } from '@supabase/supabase-js';
import { createServerClient } from '@supabase/ssr';
import { createEphemeralAuthFixtures } from '../security/lib/ephemeral-auth-fixtures.mjs';
import { grantBoundedV20CommercialAuthority, cleanupV20SyntheticFixture } from '../security/supabase-v20-live-fixtures.mjs';
import { generateTotpCode } from '../security/run-step-up-mfa-runtime-validation.mjs';
import { verifyQaSignedSessionId } from '../security/lib/qa-signed-session-id-proof.mjs';
import { verifyAuditChain } from '../../src/server/security/audit-chain.ts';

const QA = 'https://zrxrrfbllsxtleyxjpsz.supabase.co';
const BASE = '7e548e72faf3df3b2127aa3b06490cfd1c8b8c29';
const SELF = 'scripts/qa/prove-inventory-transaction-runtime.mjs';
const WORKFLOW = '.github/workflows/sec01-isolated-qa-mfa-provider.yml';
const sha = process.env.QA_INVENTORY_EXPECTED_SHA;
const deadline = Date.now() + 42 * 60_000;
const checks = [];
const clients = [];
const servers = [];
let stage = 'preflight', fixture, baseline, admin, failure = null, cleaned = false;
let cancelled = false;
process.on('SIGTERM', () => { cancelled = true; });
process.on('SIGINT', () => { cancelled = true; });
const need = (condition, code) => { if (!condition) throw new Error(code); };
const pass = name => checks.push({ name, status: 'PASS' });
const gitEnv = { PATH: process.env.PATH || '/usr/bin:/bin', HOME: process.env.HOME || '/tmp' };
const git = args => execFileSync('git', args, { encoding:'utf8', env:gitEnv, stdio:['ignore','pipe','ignore'], timeout:10000 }).trim();
const safe = () => need(!cancelled && Date.now() < deadline,'execution_deadline_or_cancel');
const authOpts = { persistSession:false, autoRefreshToken:false, detectSessionInUrl:false };

function preflight() {
  need(process.env.QA_INVENTORY_EXECUTE === 'QA_ONLY_INVENTORY_TRANSACTION_PROOF','explicit_intent_required');
  need(process.env.QA_INVENTORY_BINDINGS_CONFIRMED === 'true','operator_binding_and_window_confirmation_required');
  need(process.env.GITHUB_ACTIONS === 'true' && process.env.GITHUB_REPOSITORY === 'renanescola40-afk/eurocomply_saas' && process.env.GITHUB_REF_NAME === 'main','protected_main_runner_required');
  need(/^[a-f0-9]{40}$/.test(sha || '') && git(['rev-parse','HEAD']) === sha,'source_mismatch');
  need(git(['merge-base','--is-ancestor',BASE,sha]) === '', 'reviewed_base_required');
  const diff = git(['diff','--no-ext-diff','--name-only','--no-renames',BASE,sha,'--']).split('\n').filter(Boolean).sort();
  const reviewedPaths = [SELF,WORKFLOW,"scripts/enterprise-evidence/validate-evidence.mjs","tests/enterprise-evidence/qa-inventory-runtime-proof-carry.test.mjs",".github/workflows/enterprise-evidence-tests.yml"];
  need(JSON.stringify(diff) === JSON.stringify(reviewedPaths.sort()),'application_or_fixture_source_changed');
  need(git(['status','--porcelain','--untracked-files=no']) === '','tracked_checkout_dirty');
  need(!readdirSync('.').some(n => /^\.env(?:\.(?:local|development|production|test)(?:\.local)?)?$/.test(n)),'dotenv_forbidden');
  need(process.env.NEXT_PUBLIC_SUPABASE_URL === QA && process.env.E2E_QA_MAIL_SINK_CONFIRMED === 'true','qa_origin_or_mail_sink_invalid');
  need(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY && process.env.SUPABASE_SERVICE_ROLE_KEY && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY !== process.env.SUPABASE_SERVICE_ROLE_KEY,'qa_keys_unavailable');
  for (const k of ['STRIPE_SECRET_KEY','STRIPE_WEBHOOK_SECRET','RESEND_API_KEY','SMTP_HOST','SMTP_PASSWORD','SMTP_URL','SENDGRID_API_KEY','MAILGUN_API_KEY','VERCEL_TOKEN','DATABASE_URL','DIRECT_URL','POSTGRES_URL']) need(!process.env[k],'forbidden_credential');
  need(process.env.VERCEL_ENV !== 'production' && process.env.E2E_ALLOW_SYNTHETIC_APP_WRITES !== 'true','forbidden_context');
  const url = new URL(process.env.QA_INVENTORY_DATABASE_URL);
  need(url.protocol==='postgresql:' && url.hostname==='aws-0-eu-west-1.pooler.supabase.com' && url.port==='6543' && url.username==='qa_inventory_writer.zrxrrfbllsxtleyxjpsz' && url.pathname==='/postgres' && url.password && url.searchParams.size===1 && url.searchParams.get('sslmode')==='verify-full','restricted_binding_invalid');
  need(/^[a-f0-9]{64}$/.test(process.env.QA_INVENTORY_ATTESTATION_SECRET || '') && process.env.AUDIT_CHAIN_SIGNING_SECRET?.trim() && process.env.QA_INVENTORY_ATTESTATION_SECRET !== process.env.AUDIT_CHAIN_SIGNING_SECRET,'signing_bindings_invalid');
}

const publicTables = ['organizations','organization_members','ai_systems','ai_system_history','audit_events','audit_logs','enterprise_entitlement_sources','enterprise_entitlement_snapshots','enterprise_entitlement_reconciliation_events','enterprise_contracts','enterprise_seat_operations','enterprise_seat_policies'];
async function rows(table, org, columns='*') {
  const key = table === 'enterprise_seat_policies' ? 'organization_id' : 'id';
  let query = admin.from(table).select(columns).order(key).limit(1000);
  if (org) query = query.eq('organization_id',org);
  const x = await query;
  need(!x.error && Array.isArray(x.data) && x.data.length<1000,'readback_failed_'+table);
  return x.data;
}
async function captureBaseline() {
  const snapshot = {};
  for (const table of publicTables) {
    const key = table === 'enterprise_seat_policies' ? 'organization_id' : 'id';
    snapshot[table] = (await rows(table,null,key)).map(x=>x[key]);
  }
  // Auth lookup is kept private. No user identifiers enter the retained result.
  const users = await admin.auth.admin.listUsers({ page:1, perPage:100 });
  need(!users.error && users.data.users.length<100,'auth_baseline_unavailable');
  snapshot.users = users.data.users.map(x=>x.id).sort();
  return snapshot;
}
async function scoped(org) {
  return { systems:await rows('ai_systems',org), history:await rows('ai_system_history',org), audit:await rows('audit_events',org) };
}
const same = (a,b) => JSON.stringify(a)===JSON.stringify(b);
async function startApp(port, signingKey) {
  safe();
  const origin='http://127.0.0.1:'+port;
  const env = {
    ...gitEnv, NODE_ENV:'development', NEXT_TELEMETRY_DISABLED:'1', CI:'true', TZ:'UTC',
    NEXT_PUBLIC_SUPABASE_URL:QA, NEXT_PUBLIC_SUPABASE_ANON_KEY:process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    QA_INVENTORY_DATABASE_URL:process.env.QA_INVENTORY_DATABASE_URL,
    QA_INVENTORY_ATTESTATION_SECRET:process.env.QA_INVENTORY_ATTESTATION_SECRET,
    AUDIT_CHAIN_SIGNING_SECRET:signingKey, NEXT_PUBLIC_APP_URL:origin, TRUSTED_ORIGINS:origin,
  };
  const child=spawn(process.execPath,['node_modules/next/dist/bin/next','dev','--turbopack','-H','127.0.0.1','-p',String(port)],{cwd:process.cwd(),env,detached:true,stdio:['ignore','pipe','pipe']});
  const result={child,origin,denials:0,stopped:false,spawnFailed:false};
  servers.push(result);
  let tail='';
  const inspect=chunk=>{
    // Retain only the SQLSTATE count, never raw logs or error details.
    const all=tail+String(chunk);
    const lines=all.split(/\r?\n/);tail=lines.pop().slice(-1024);
    for(const line of lines) if(/\[qa-inventory\] transaction_failed.*42501/.test(line)) result.denials++;
  };
  child.stdout.on('data',inspect);child.stderr.on('data',inspect);
  child.on('error',()=>{result.spawnFailed=true;});
  for(let i=0;i<180;i++){
    safe();need(!result.spawnFailed && child.exitCode===null,'isolated_app_exited');
    try{const x=await fetch(origin+'/api/health',{redirect:'manual',signal:AbortSignal.timeout(2000)});if(x.status===200&&(await x.json()).status==='ok')return result;}catch{}
    await delay(1000);
  }
  throw new Error('isolated_app_start_failed');
}
async function stopApp(server) {
  if(server.stopped)return;
  try { process.kill(-server.child.pid,'SIGTERM'); } catch {}
  for(let i=0;i<30 && server.child.exitCode===null && server.child.signalCode===null;i++) await delay(200);
  try { process.kill(-server.child.pid,'SIGKILL'); } catch {}
  // Ensure the exact owned process group is gone before cleanup.
  for(let i=0;i<25;i++){
    try { process.kill(-server.child.pid,0); } catch(e) { if(e.code==='ESRCH'){server.stopped=true;return;}throw e; }
    await delay(200);
  }
  throw new Error('app_process_cleanup_unverified');
}
async function sessionFor(identity) {
  const jar=new Map();
  const client=createServerClient(QA,process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,{
    cookies:{getAll:()=>[...jar].map(([name,value])=>({name,value})),setAll:values=>{for(const {name,value,options} of values){if(options?.maxAge===0||!value)jar.delete(name);else jar.set(name,value);}}}
  });
  const result={client,jar,identity};clients.push(result);
  const signed=await client.auth.signInWithPassword({email:identity.email,password:identity.password});
  need(!signed.error && await verifyQaSignedSessionId(client.auth,signed.data.session?.access_token,identity.id,'aal1') && jar.size>0,'provider_aal1_unverified');
  return result;
}
async function elevate(s) {
  const enroll=await s.client.auth.mfa.enroll({factorType:'totp'});
  need(!enroll.error && enroll.data?.id && enroll.data?.totp?.secret,'provider_mfa_enroll_failed');
  const factorId=enroll.data.id;
  const challenge=await s.client.auth.mfa.challenge({factorId});
  need(!challenge.error && challenge.data?.id,'provider_mfa_challenge_failed');
  const verified=await s.client.auth.mfa.verify({factorId,challengeId:challenge.data.id,code:generateTotpCode(enroll.data.totp.secret)});
  need(!verified.error,'provider_mfa_verify_failed');
  const session=await s.client.auth.getSession();
  need(!session.error && await verifyQaSignedSessionId(s.client.auth,session.data.session?.access_token,s.identity.id,'aal2') && s.jar.size>0,'provider_aal2_unverified');
}
async function orgContext(s,expected,role) {
  const x=await s.client.rpc('get_my_qa_organization_context');
  need(!x.error && x.data?.length===1 && x.data[0].organization_id===expected && x.data[0].role===role,'provider_org_context_mismatch');
}
async function call(server,s,method,path,body,origin=server.origin) {
  safe();need(path==='/api/ai-systems'||/^\/api\/ai-systems\/[a-f0-9-]{36}$/.test(path),'route_outside_inventory');
  const headers={Origin:origin,'Content-Type':'application/json'};
  if(s)headers.Cookie=[...s.jar].map(([k,v])=>k+'='+encodeURIComponent(v)).join('; ');
  const response=await fetch(server.origin+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body),redirect:'manual',signal:AbortSignal.timeout(35000)});
  let data;try{data=await response.json();}catch{data=null;}
  return {status:response.status,data,retryAfter:Number(response.headers.get('retry-after'))};
}
const basePayload={name:'QA inventory synthetic',useCase:'Synthetic document classification for isolated runtime proof',role:'deployer',lifecycleStatus:'planned',riskDomain:'general_productivity',usesPersonalData:false,interactsWithPeople:false,generatesContent:false,biometricIdentification:false,manipulativeOrExploitative:false};
const route='/api/ai-systems';
async function denyNoDelta(name,org,callIt,allowed) {
  const before=await scoped(org);const result=await callIt();
  need(allowed(result),'unexpected_denial_'+name);
  need(same(before,await scoped(org)),'unexpected_write_'+name);pass(name);
}
async function verifyChain(org,actor,expectedSystems,expectedEvents) {
  const state=await scoped(org);
  need(state.systems.length===expectedSystems && state.history.length===expectedEvents && state.audit.length===expectedEvents,'persistence_count_mismatch');
  const systemIds=new Set(state.systems.map(x=>x.id));
  need(state.history.every(x=>x.organization_id===org&&x.actor_user_id===actor&&systemIds.has(x.ai_system_id)),'history_binding_mismatch');
  const ordered=[...state.audit].sort((a,b)=>Date.parse(a.created_at)-Date.parse(b.created_at)||a.id.localeCompare(b.id));
  need(ordered.every(x=>x.organization_id===org&&x.actor_user_id===actor&&x.entity_type==='ai_system'&&systemIds.has(x.entity_id)&&x.hash_algorithm==='sha256'&&['ai_system_created','ai_system_reassessed'].includes(x.action)),'audit_binding_mismatch');
  const records=ordered.map(x=>({id:x.id,organizationId:x.organization_id,actorUserId:x.actor_user_id,action:x.action,entityType:x.entity_type,entityId:x.entity_id,metadata:x.metadata,createdAt:x.created_at,previousHash:x.previous_hash,eventHash:x.event_hash,signature:x.hash_signature}));
  need(verifyAuditChain(records,{requireSignatures:true}).ok,'signed_chain_mismatch');
  return state;
}
async function removeExactInventory(org) {
  for(const table of ['audit_events','ai_system_history','ai_systems']){
    const ids=(await rows(table,org,'id')).map(x=>x.id);
    for(let i=0;i<ids.length;i+=40){const x=await admin.from(table).delete().eq('organization_id',org).in('id',ids.slice(i,i+40));need(!x.error,'cleanup_delete_failed_'+table);}
    need((await rows(table,org,'id')).length===0,'cleanup_readback_failed_'+table);
  }
}

try {
  preflight();pass('protected_source_and_binding_shape');
  admin=createClient(QA,process.env.SUPABASE_SERVICE_ROLE_KEY,{auth:authOpts});
  stage='baseline';baseline=await captureBaseline();
  need(baseline.organizations.length===2 && baseline.users.length===5 && ['ai_systems','ai_system_history','audit_events','audit_logs','enterprise_entitlement_sources','enterprise_entitlement_snapshots','enterprise_entitlement_reconciliation_events'].every(t=>baseline[t].length===0),'baseline_changed');
  pass('preexecution_public_baseline');
  stage='launch_no_admin_app';let normal=await startApp(3101,process.env.AUDIT_CHAIN_SIGNING_SECRET);
  stage='anonymous';const anonymous=await call(normal,null,'POST',route,basePayload);need(anonymous.status===401&&anonymous.data?.error==='unauthorized','anonymous_denial_failed');pass('anonymous_denial');
  stage='create_disposable_fixtures';safe();fixture=await createEphemeralAuthFixtures(admin,{purpose:'qa2764-inventory'});
  const a=fixture.organizationA.id,b=fixture.organizationB.id;
  need(a!==b&&!baseline.organizations.includes(a)&&!baseline.organizations.includes(b)&&fixture.created.users.length===3&&fixture.created.users.every(id=>!baseline.users.includes(id)),'fixture_scope_invalid');
  const owner=await sessionFor(fixture.owner);
  stage='aal1_denial';const aal1=await owner.client.rpc('get_my_qa_organization_context');need(aal1.error?.code==='42501','provider_aal1_denial_unverified');
  await denyNoDelta('aal1_denial',a,()=>call(normal,owner,'POST',route,basePayload),x=>[403,500].includes(x.status)&&!!x.data?.error);
  stage='actual_aal2';await elevate(owner);await orgContext(owner,a,'owner');
  const member=await sessionFor(fixture.member);await elevate(member);await orgContext(member,a,'member');
  const outsider=await sessionFor(fixture.outsider);await elevate(outsider);await orgContext(outsider,b,'owner');pass('three_provider_aal2_sessions');
  stage='no_commercial_authority';need((await rows('enterprise_entitlement_sources',a,'id')).length===0,'unexpected_existing_fixture_authority');
  await denyNoDelta('no_authority_denial',a,()=>call(normal,owner,'POST',route,basePayload),x=>x.status===403&&x.data?.error==='subscription_required');
  stage='grant_approved_authority';safe();const authorityA=await grantBoundedV20CommercialAuthority(admin,a,'qa2764-a');const authorityB=await grantBoundedV20CommercialAuthority(admin,b,'qa2764-b');
  for(const auth of [authorityA,authorityB])need(auth.expectedPlan==='professional' && Date.parse(auth.validUntil)>Date.now() && Date.parse(auth.validUntil)-Date.now()<=3600000,'fixture_authority_window_invalid');
  pass('bounded_signed_contract_fixtures');
  stage='create';let response=await call(normal,owner,'POST',route,basePayload);const id=response.data?.system?.id;
  need(response.status===200&&id&&response.data.system.organization_id===a,'authorized_create_failed');
  let persisted=await verifyChain(a,fixture.owner.id,1,1);need(persisted.systems[0].id===id&&persisted.systems[0].name===basePayload.name&&persisted.audit[0].action==='ai_system_created','create_readback_mismatch');pass('authorized_create_atomic');
  stage='reassess';const updated={...basePayload,name:'QA inventory synthetic reassessed'};
  response=await call(normal,owner,'PATCH',route+'/'+id,updated);need(response.status===200&&response.data?.system?.id===id,'authorized_reassess_failed');
  persisted=await verifyChain(a,fixture.owner.id,1,2);need(persisted.systems[0].name===updated.name&&persisted.audit.some(x=>x.action==='ai_system_reassessed'&&x.entity_id===id),'reassessment_readback_mismatch');pass('authorized_reassessment_atomic_signed_chain');
  stage='rbac';await denyNoDelta('member_rbac_denial',a,()=>call(normal,member,'POST',route,basePayload),x=>x.status===403&&x.data?.error==='permission_denied');
  stage='cross_tenant';const bothBefore=[await scoped(a),await scoped(b)];
  for(const method of ['GET','PATCH']){const cross=await call(normal,outsider,method,route+'/'+id,method==='PATCH'?updated:undefined);need(cross.status===404&&cross.data?.error==='ai_system_not_found'&&!cross.data?.system,'cross_tenant_denial_failed');}
  need(same(bothBefore,[await scoped(a),await scoped(b)]),'cross_tenant_write');pass('cross_tenant_read_write_denial');
  stage='origin';await denyNoDelta('untrusted_origin_denial',a,()=>call(normal,owner,'POST',route,basePayload,'https://untrusted.example.invalid'),x=>x.status===403&&x.data?.error==='untrusted_origin');
  stage='inactive_membership';
  const suspended=await admin.from('organization_members').update({status:'suspended'}).eq('id',fixture.outsiderMembership.id).eq('organization_id',b).eq('user_id',fixture.outsider.id).select('status').single();
  need(!suspended.error&&suspended.data?.status==='suspended','suspend_synthetic_membership_failed');
  const inactive=await outsider.client.rpc('get_my_qa_organization_context');need(inactive.error?.code==='42501','provider_inactive_membership_denial_unverified');
  await denyNoDelta('inactive_membership_denial',b,()=>call(normal,outsider,'POST',route,basePayload),x=>[403,500].includes(x.status)&&!!x.data?.error);
  stage='audit_failure_rollback';await stopApp(normal);
  need(normal.stopped,'normal_app_stop_unverified');
  const wrong=await startApp(3102,randomBytes(32).toString('hex'));
  for(const method of ['POST','PATCH']){
    const n=wrong.denials;
    await denyNoDelta('audit_denial_observed_'+method.toLowerCase(),a,()=>call(wrong,owner,method,method==='POST'?route:route+'/'+id,{...updated,name:'QA inventory rollback sentinel'}),x=>x.status===500&&x.data?.error==='internal_server_error'&&wrong.denials>n);
  }
  await stopApp(wrong);need(wrong.stopped,'negative_app_stop_unverified');
  await verifyChain(a,fixture.owner.id,1,2);pass('audit_rollback_persisted_state_preserved');
  stage='restart_normal_app';normal=await startApp(3101,process.env.AUDIT_CHAIN_SIGNING_SECRET);
  stage='professional_quota';
  // Reuse the unchanged approved Professional fixture. Real app writes only;
  // respect the existing limiter and never insert artificial quota filler.
  for(let i=1;i<=250;i++){
    safe();need(Date.parse(authorityA.validUntil)-Date.now()>5*60_000,'fixture_expiry_imminent');
    let quota=await call(normal,owner,'POST',route,{...basePayload,name:'QA inventory quota '+i});
    if(quota.status===429&&quota.data?.error==='rate_limit_exceeded'){
      need(Number.isFinite(quota.retryAfter)&&quota.retryAfter>0&&quota.retryAfter<=65,'rate_limit_reset_invalid');
      await delay((quota.retryAfter+1)*1000);quota=await call(normal,owner,'POST',route,{...basePayload,name:'QA inventory quota '+i});
    }
    if(i<250)need(quota.status===200&&quota.data?.system?.organization_id===a,'quota_fill_failed');
    else need(quota.status===403&&quota.data?.error==='quota_exceeded','actual_quota_denial_missing');
  }
  await verifyChain(a,fixture.owner.id,250,251);need(same(await scoped(b),{systems:[],history:[],audit:[]}),'outsider_fixture_mutated');pass('actual_quota_denial_and_final_signed_chain');
} catch { failure=stage; }
finally {
  let cleanupOk=true;
  const attempt=async fn=>{try{await fn();}catch{cleanupOk=false;}};
  for(const s of servers.reverse())await attempt(()=>stopApp(s));
  for(const s of clients)await attempt(async()=>{const x=await s.client.auth.signOut({scope:'global'});need(!x.error,'session_revocation_failed');});
  if(fixture&&baseline){
    const orgs=fixture.created.organizations,users=fixture.created.users;
    const safeScope=orgs.length===2&&new Set(orgs).size===2&&orgs.every(id=>!baseline.organizations.includes(id))&&users.length===3&&users.every(id=>!baseline.users.includes(id));
    if(safeScope&&servers.every(s=>s.stopped)){
      let inventoryClean=true;
      for(const org of orgs){try{await removeExactInventory(org);}catch{inventoryClean=false;cleanupOk=false;}}
      if(inventoryClean)await attempt(()=>cleanupV20SyntheticFixture(admin,{organizations:orgs,users}));
    }else cleanupOk=false;
  }
  if(baseline)await attempt(async()=>need(same(baseline,await captureBaseline()),'baseline_not_restored'));
  cleaned=!!baseline&&cleanupOk;
  if(cleaned)pass('public_baseline_restored_and_cleanup_verified');
  // Mandatory provider-native migration/RLS/pending checks remain separate.
  // Never claim gate acceptance from this runner or from its own cleanup flag.
  console.log(JSON.stringify({schema:'risck-qa-inventory-runtime-proof-v1',source_sha:sha||null,qa_ref:'zrxrrfbllsxtleyxjpsz',execution:!failure&&cleaned?'RUNTIME_ASSERTIONS_PASS_PENDING_NATIVE_READBACK':'NOT_VERIFIED',failedStage:failure,cleanupVerified:cleaned,checks,providerCatalogReadbackRequired:true,providerAuditDenialCauseReadbackRequired:true,productionWrites:0,gate:'NOT_ACCEPTED'}));
  process.exitCode=!failure&&cleaned?0:1;
}
