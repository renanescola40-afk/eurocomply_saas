import assert from 'node:assert/strict';
import pg from 'pg';

const PROJECT = 'zrxrrfbllsxtleyxjpsz';
const ROLE = 'qa_inventory_writer';
const HOST = 'aws-0-eu-west-1.pooler.supabase.com';

function preflight() {
  assert.equal(process.env.GITHUB_ACTIONS, 'true', 'protected_github_runtime_required');
  assert.equal(process.env.GITHUB_REPOSITORY, 'renanescola40-afk/eurocomply_saas', 'repository_mismatch');
  assert.equal(process.env.GITHUB_REF, 'refs/heads/main', 'protected_main_required');
  assert.equal(process.env.QA_INVENTORY_PROOF_MODE, 'restricted_connection', 'proof_intent_missing');
  assert.ok(!process.env.SUPABASE_SERVICE_ROLE_KEY, 'admin_key_forbidden');
  assert.ok(!process.env.STRIPE_SECRET_KEY, 'stripe_key_forbidden');
  assert.ok(!process.env.RESEND_API_KEY, 'email_key_forbidden');

  const raw = process.env.QA_INVENTORY_DATABASE_URL;
  assert.ok(raw, 'restricted_url_missing');
  const url = new URL(raw);
  assert.equal(url.protocol, 'postgresql:', 'protocol_mismatch');
  assert.equal(url.hostname, HOST, 'pooler_host_mismatch');
  assert.equal(url.port, '6543', 'transaction_port_required');
  assert.equal(url.username, `${ROLE}.${PROJECT}`, 'writer_identity_mismatch');
  assert.equal(url.pathname, '/postgres', 'database_mismatch');
  assert.ok(url.password, 'writer_password_missing');
  assert.equal(url.searchParams.get('sslmode'), 'verify-full', 'tls_verification_required');
  assert.deepEqual([...url.searchParams.keys()], ['sslmode'], 'unexpected_connection_parameters');
  return raw;
}

async function prove() {
  let client;
  let connected = false;
  try {
    const connectionString = preflight();
    client = new pg.Client({ connectionString, ssl: { rejectUnauthorized: true }, connectionTimeoutMillis: 5000 });
    client.on('error', () => {
      console.error('qa_inventory_connection_error');
      process.exitCode = 1;
    });
    await client.connect();
    connected = true;
    const stream = client.connection.stream;
    assert.equal(stream.encrypted, true, 'tls_not_negotiated');
    assert.equal(stream.authorized, true, 'tls_peer_not_verified');

    await client.query('BEGIN READ ONLY');
    await client.query("SET LOCAL statement_timeout = '15s'");
    const { rows } = await client.query(`
      SELECT current_user AS actual_role, session_user AS login_role,
        current_database() AS actual_db,
        (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) AS bypass_rls,
        (SELECT rolinherit FROM pg_roles WHERE rolname = current_user) AS inherits_roles,
        has_function_privilege(current_user, 'app_private.qa_inventory_mutate(uuid,uuid,text,jsonb,text,text)', 'EXECUTE') AS can_mutate,
        has_table_privilege(current_user, 'public.ai_systems', 'INSERT') AS direct_insert,
        has_table_privilege(current_user, (SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'vault' AND c.relname = 'decrypted_secrets'), 'SELECT') AS vault_select,
        has_schema_privilege(current_user, 'vault', 'USAGE') AS vault_usage
    `);
    assert.equal(rows.length, 1, 'identity_row_invalid');
    const row = rows[0];
    assert.equal(row.actual_role, ROLE, 'restricted_role_mismatch');
    assert.equal(row.login_role, ROLE, 'restricted_login_mismatch');
    assert.equal(row.actual_db, 'postgres', 'qa_database_mismatch');
    assert.equal(row.bypass_rls, false, 'rls_bypass_forbidden');
    assert.equal(row.inherits_roles, false, 'role_inheritance_forbidden');
    assert.equal(row.can_mutate, true, 'approved_rpc_unavailable');
    assert.equal(row.direct_insert, false, 'direct_table_insert_forbidden');
    assert.equal(row.vault_select, false, 'vault_select_forbidden');
    assert.equal(row.vault_usage, false, 'vault_schema_usage_forbidden');
    await client.query('ROLLBACK');
    console.log(JSON.stringify({ status: 'RESTRICTED_CONNECTION_VALIDATED_PARTIAL',
      project: PROJECT, tlsVerified: true, role: ROLE, directInsert: false,
      vaultAccess: false, writes: 0 }));
  } catch (error) {
    if (connected) await client.query('ROLLBACK').catch(() => undefined);
    // Neither provider error objects nor connection strings may reach CI logs.
    console.error('qa_inventory_connection_proof_failed');
    process.exitCode = 1;
  } finally {
    if (connected) await client.end().catch(() => undefined);
  }
}

await prove();
