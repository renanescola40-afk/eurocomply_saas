import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync,mkdtempSync,writeFileSync,readFileSync,rmSync } from 'node:fs';
import { dirname,join } from 'node:path';
import { tmpdir } from 'node:os';
import * as validator from '../../scripts/enterprise-evidence/validate-evidence.mjs';

const INDEX='docs/enterprise/evidence/ENTERPRISE_EVIDENCE_MASTER_INDEX.json';
const PROOFS=[
 'docs/enterprise/gate-closure-v33/A18_A09_COMBINED_ACCEPTANCE_PROOF.json',
 'docs/enterprise/gate-closure-v34/A15_QAT01_FORMAL_ACCEPTANCE_PROOF.json',
 'docs/enterprise/gate-closure-v35/A19_OPS02_ACCEPTANCE_PROOF.json',
];
const PATCH=[
 ".github/workflows/qa-inventory-restricted-connection.yml",
 "scripts/qa/prove-restricted-inventory-connection.mjs",
 "scripts/enterprise-evidence/validate-evidence.mjs",
 "tests/enterprise-evidence/qa-inventory-restricted-connection-carry.test.mjs",
 ".github/workflows/enterprise-evidence-tests.yml",
];

test('SEC-01 QA restricted inventory connection proof workflow carry is scoped and preserves immutable accepted evidence',()=>{
 const root=mkdtempSync(join(tmpdir(),'risck-qa-inventory-restricted-connection-carry-'));
 const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
 const put=(p,bytes)=>{const file=join(root,p);mkdirSync(dirname(file),{recursive:true});writeFileSync(file,bytes);};
 const commit=message=>{git('add','.');git('commit','-qm',message);return git('rev-parse','HEAD');};
 const index=JSON.parse(readFileSync(INDEX,'utf8'));
 try{
  git('init','-q');git('config','user.email','fixture@example.invalid');git('config','user.name','CI');
  const files=new Set(PROOFS);
  for(const gate of index.gates||[])if(gate.accepted===true)files.add(gate.acceptance_evidence_ref);
  for(const record of index.evidence_records||[])if(record.status==='PASS')files.add(record.artifact_path);
  put(INDEX,JSON.stringify(index));
  for(const file of files)put(file,readFileSync(file));
  const base=commit('main with frozen accepted gates');
  for(const file of PATCH)put(file,'QA restricted inventory connection proof patch: '+file+'\n');
  const head=commit('QA restricted inventory connection proof candidate');
  const options={root,checkpoint:base,expectedSha:head};
  assert.equal(validator.qaInventoryRestrictedConnectionCarryIntegrity(index,options),true);
  assert.equal(validator.qaInventoryRestrictedConnectionCarryIntegrity(index,{...options,expectedSha:base}),false);
  assert.equal(validator.qaInventoryRestrictedConnectionCarryIntegrity({...index,extra:true},options),false);
  git('reset','--hard',base);
  for(const file of PATCH.slice(0,-1))put(file,'incomplete patch\n');
  const missing=commit('missing required test or workflow');
  assert.equal(validator.qaInventoryRestrictedConnectionCarryIntegrity(index,{...options,expectedSha:missing}),false);
  for(const [file,bytes] of [
    ['src/app/api/billing/webhook/route.ts','unreviewed billing'],
    ['netlify.toml','disabled QA guard'],
    ['supabase/migrations/20261122000000_unsafe.sql','unreviewed SQL'],
    [INDEX,'{}'],
    [PROOFS[0],'altered accepted evidence'],
    ['.github/workflows/full-security-suite.yml','bypass CI'],
  ]){
    git('reset','--hard',head);put(file,bytes);
    const altered=commit('forbidden modification');
    assert.equal(validator.qaInventoryRestrictedConnectionCarryIntegrity(index,{...options,expectedSha:altered}),false,file);
  }
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('SEC-01 QA restricted inventory connection proof native exact-head security review must be substantive, valid and not withdrawn',()=>{
 const sha='a'.repeat(40),pull={number:2797,sha,mergedAt:null};
 const reviewLabel='QA INVENTORY RESTRICTED CONNECTION FOUR-GATE SOURCE CARRY SECURITY REVIEW: APPROVED';
 const body=[
  'A-09/BIL-01 FORMAL GATE ACCEPTANCE: APPROVED',
  'A-15/QAT-01 FORMAL GATE ACCEPTANCE: APPROVED',
  'A-18/OPS-01 FORMAL GATE ACCEPTANCE: APPROVED',
  'A-19/OPS-02 FORMAL GATE ACCEPTANCE: APPROVED',
  'A-15 CUMULATIVE ACCEPTANCE SECURITY REVIEW: APPROVED',
  reviewLabel,
 ].join('\n');
 const good={id:101,state:'APPROVED',user:{login:'renanescola40-afk'},commit_id:sha,
  body,submitted_at:'2026-11-22T12:00:00Z',
  html_url:'https://github.com/renanescola40-afk/eurocomply_saas/pull/2797#pullrequestreview-101'};
 const accepts=(rows,p=pull)=>Boolean(validator.qaInventoryRestrictedConnectionCarryApprovedReview(rows,p));
 assert.equal(accepts([good]),true);
 assert.equal(accepts([good],{...pull,number:2771}),false);
 assert.equal(accepts([{...good,body:''}]),false);
 assert.equal(accepts([{...good,body:body.replace(reviewLabel,'')}]),false);
 assert.equal(accepts([{...good,commit_id:'b'.repeat(40)}]),false);
 assert.equal(accepts([{...good,user:{login:'renansilva2002-tech'}}]),false);
 assert.equal(accepts([{...good,state:'COMMENTED'}]),false);
 assert.equal(accepts([{...good,html_url:'https://example.invalid'}]),false);
 assert.equal(accepts([{...good,submitted_at:'not-a-date'}]),false);
 assert.equal(accepts([{...good,body:body+'\nA-15/QAT-01 NOT APPROVED'}]),false);
 assert.equal(accepts([{...good,body:body+'\nQA INVENTORY RESTRICTED CONNECTION FOUR-GATE SOURCE CARRY SECURITY REVIEW: NOT APPROVED'}]),false);
 assert.equal(accepts([good,{...good,id:102,state:'DISMISSED',submitted_at:'2026-11-22T12:01:00Z'}]),false);
 assert.equal(accepts([good,{...good,id:103,state:'CHANGES_REQUESTED',submitted_at:'2026-11-22T12:01:00Z'}]),false);
});

test('source carry is bound to actual historical main provider evidence and current-head checks',()=>{
 const s=readFileSync('scripts/enterprise-evidence/validate-evidence.mjs','utf8');
 for(const str of [
  'QA_INVENTORY_RESTRICTED_CONNECTION_CARRY_PR=2797',
  "QA_INVENTORY_RESTRICTED_CONNECTION_REVIEWER='renanescola40-afk'",
  "QA_INVENTORY_RESTRICTED_CONNECTION_CARRY_BASE='8aa66569cbf37241ee16d15f7a58c9d1ef5db1d8'",
  "QA_INVENTORY_RESTRICTED_CONNECTION_ORIGIN_BASE='26f171972543c4366a775fe55e970c14e0ef920e'",
  'QA_INVENTORY_RESTRICTED_CONNECTION_CARRY_RUN=45024564260',
  'QA_INVENTORY_RESTRICTED_CONNECTION_CARRY_ARTIFACT=14755102859',
  "QA_INVENTORY_RESTRICTED_CONNECTION_CARRY_DIGEST='00b7771a05d68ee5444538b614bb175895e62367f7116c64fc32af57d2d91ff0'",
  'verifyQat01AfterProviderSettles({sha:pull.sha,token,request})',
  'qaInventoryRestrictedConnectionCarryApprovedReview(reviews,pull)',
  'checks.total_count!==checks.check_runs.length',
  'artifact?.expired','qaInventoryRestrictedConnectionCarry:true',
  "const qaInventoryRestrictedConnectionCarry=Boolean(cumulative&&cumulativeReview?.qaInventoryRestrictedConnectionCarry===true",
  'return verifyQaInventoryRestrictedConnectionCarry(index,{expectedSha,prNumber,token,request,root})',
 ])assert.ok(s.includes(str),str);
 for(const check of [
  'Run security gates, typecheck and tests','Core CI, build and npm audit',
  'CI / quality','Validate P0 runtime evidence register',
 ])assert.ok(s.includes("'"+check+"'"),check);
});

test('PR 2797 source carry admits only the pre-existing four gates with a hypothetical approved review',()=>{
 if(process.env.EVIDENCE_PR_NUMBER!=='2797')return;
 const sha=process.env.EVIDENCE_EXACT_SHA;
 assert.match(sha||'',/^[a-f0-9]{40}$/);
 assert.equal(execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),sha);
 const index=JSON.parse(readFileSync(INDEX,'utf8'));
 assert.equal(validator.qaInventoryRestrictedConnectionCarryIntegrity(index,{expectedSha:sha}),true);
 const scope=JSON.parse(readFileSync('config/g1-enterprise-scope-v1.json','utf8'));
 const gates=JSON.parse(readFileSync('config/g1-product-ready-24-gates.json','utf8'));
 const hypothetical={qaInventoryRestrictedConnectionCarry:true,approvalUrl:
  'https://github.com/renanescola40-afk/eurocomply_saas/pull/2797#pullrequestreview-999999',
  acceptedAt:new Date().toISOString()};
 const result=validator.reconcile({scope,gates,index,expectedSha:sha,cumulativeReview:hypothetical});
 assert.deepEqual(result.errors,[]);
 assert.equal(result.valid,true);
 assert.equal(result.summary.gates_accepted,4);
 assert.equal(result.summary.controls_pass,4);
 assert.equal(result.gates.find(g=>g.gate_id==='A-01')?.accepted,false);
 assert.equal(result.gates.find(g=>g.gate_id==='A-12')?.accepted,false);
});


import { copyFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

// Synthetic driver only: exercises the runner's diagnostic behavior, never a provider login.
const source = 'scripts/qa/prove-restricted-inventory-connection.mjs';
const sentinel = 'synthetic_secret_never_log';
const url = 'postgresql://qa_inventory_writer.zrxrrfbllsxtleyxjpsz:' + sentinel + '@aws-0-eu-west-1.pooler.supabase.com:6543/postgres?sslmode=verify-full';
const stub = "module.exports = { Client: class {"
 + " constructor(config) { if (config.connectionString || config.ssl?.rejectUnauthorized !== true || !config.ssl?.ca || config.ssl?.servername !== config.host) throw new Error('insecure_test_config'); this.connection = {stream: {encrypted: true, authorized: process.env.SCENARIO !== 'tls'}}; }"
 + " on() {}"
 + " async connect() { if (['auth','unknown'].includes(process.env.SCENARIO)) { const e = new Error(process.env.QA_INVENTORY_DATABASE_URL); e.code = process.env.SCENARIO === 'auth' ? '28P01' : process.env.QA_INVENTORY_DATABASE_URL; throw e; } }"
 + " async query(sql) { if (!sql.trim().startsWith('SELECT')) return {}; if (process.env.SCENARIO === 'query') { const e = new Error(process.env.QA_INVENTORY_DATABASE_URL); e.code = '42501'; throw e; } return {rows:[{actual_role:process.env.SCENARIO === 'identity' ? 'wrong' : 'qa_inventory_writer',login_role:'qa_inventory_writer',actual_db:'postgres',bypass_rls:false,inherits_roles:false,can_mutate:true,direct_insert:false,vault_select:false,vault_usage:false}]}; }"
 + " async end() {} }};";
function execute(scenario, connectionUrl = url) {
 const root = mkdtempSync(join(tmpdir(), 'risck-qa-proof-diagnostics-'));
 try {
  mkdirSync(join(root, 'scripts', 'qa'), {recursive:true});
  mkdirSync(join(root, 'src', 'server', 'security'), {recursive:true});
  copyFileSync(source, join(root, 'scripts', 'qa', 'proof.mjs'));
  copyFileSync('src/server/security/qa-inventory-tls.mjs', join(root, 'src', 'server', 'security', 'qa-inventory-tls.mjs'));
  mkdirSync(join(root, 'node_modules', 'pg'), {recursive:true});
  writeFileSync(join(root, 'node_modules', 'pg', 'index.js'), stub);
  const r = spawnSync(process.execPath, [join(root, 'scripts', 'qa', 'proof.mjs')], {encoding:'utf8', env:{GITHUB_ACTIONS:'true',GITHUB_REPOSITORY:'renanescola40-afk/eurocomply_saas',GITHUB_REF:'refs/heads/main',QA_INVENTORY_PROOF_MODE:'restricted_connection',QA_INVENTORY_DATABASE_URL:connectionUrl,SCENARIO:scenario}});
  assert.equal(r.error, undefined);
  assert.ok(!(r.stdout+r.stderr).includes(sentinel), 'synthetic credential leaked');
  return r;
 } finally { rmSync(root,{recursive:true,force:true}); }
}
for (const [scenario,connectionUrl,stage,reason] of [
 ['bad_url',sentinel,'preflight','invalid_connection_url'],
 ['host',url.replace('aws-0-eu-west-1','unexpected'),'preflight','pooler_host_mismatch'],
 ['auth',url,'connect','28P01'],
 ['unknown',url,'connect','unexpected_error'],
 ['tls',url,'verify_tls','tls_peer_not_verified'],
 ['query',url,'read_only_probe','42501'],
 ['identity',url,'verify_identity','restricted_role_mismatch'],
]) test('sanitized failure: '+scenario, () => {
 const r=execute(scenario,connectionUrl);
 assert.equal(r.status,1);
 assert.deepEqual(JSON.parse(r.stderr.trim()),{status:'qa_inventory_connection_proof_failed',stage,reason});
 assert.equal(r.stdout,'');
});
test('synthetic successful path retains partial proof disposition',()=>{
 const r=execute('success'); assert.equal(r.status,0); assert.equal(r.stderr,'');
 assert.deepEqual(JSON.parse(r.stdout),{status:'RESTRICTED_CONNECTION_VALIDATED_PARTIAL',project:'zrxrrfbllsxtleyxjpsz',tlsVerified:true,role:'qa_inventory_writer',directInsert:false,vaultAccess:false,writes:0});
});

import { qaInventoryPgConfig, validatedQaInventoryCa } from '../../src/server/security/qa-inventory-tls.mjs';
import { X509Certificate } from 'node:crypto';
import { checkServerIdentity, rootCertificates } from 'node:tls';
import pg from 'pg';

test('MC-007 retains explicit CA, hostname and strict TLS in actual pg connection parameters', () => {
 const config = qaInventoryPgConfig(new URL(url.replace(sentinel, 'synthetic%40%3A%25')));
 const client = new pg.Client(config);
 assert.equal(config.password, 'synthetic@:%');
 assert.equal(config.connectionString, undefined);
 assert.equal(client.connectionParameters.host, 'aws-0-eu-west-1.pooler.supabase.com');
 assert.equal(client.connectionParameters.ssl.rejectUnauthorized, true);
 assert.equal(client.connectionParameters.ssl.servername, config.host);
 assert.equal(client.connectionParameters.ssl.checkServerIdentity, checkServerIdentity);
 assert.equal(new X509Certificate(client.connectionParameters.ssl.ca).fingerprint256,
  '80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA');
});
test('MC-007 fails closed for missing, invalid or unrelated trust anchors', () => {
 for (const value of [undefined, '', 'not a certificate', rootCertificates[0]]) {
  assert.throws(() => validatedQaInventoryCa(value), /qa_inventory_ca_unavailable/);
 }
});
test('MC-007 retains Node hostname verification and rejects a mismatching SAN', () => {
 const { ssl, host } = qaInventoryPgConfig(new URL(url));
 assert.equal(ssl.checkServerIdentity(host, {subjectaltname: 'DNS:*.pooler.supabase.com'}), undefined);
 assert.equal(ssl.checkServerIdentity(host, {subjectaltname: 'DNS:unrelated.example.invalid'}).code,
  'ERR_TLS_CERT_ALTNAME_INVALID');
});
