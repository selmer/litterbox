/** Database catalog and parity checks. All raw records and password verifiers
 * are sent only to the caller's private, streaming digest operation. */
export type Query = (sql: string, database?: string) => string;
export type DigestQuery = (sql: string, database?: string) => string;

export function quoteIdentifier(value: string): string {
  if (value.includes('\0')) throw new Error('Invalid SQL identifier');
  return `"${value.replaceAll('"', '""')}"`;
}

export function quoteLiteral(value: string): string {
  if (value.includes('\0')) throw new Error('Invalid SQL string');
  return `E'${value.replaceAll('\\', '\\\\').replaceAll("'", "''")}'`;
}

interface RelationName {
  schema: string;
  name: string;
}

export interface DatabaseInspection {
  major: number;
  systemIdentifier: string;
  heads: string[];
  database: string;
  owner: string;
  encoding: string;
  localeProvider: string;
  collation: string;
  ctype: string;
  locale: string | null;
  sizeBytes: number;
  databases: string[];
  roles: string[];
  extensions: string[];
  tablespaces: string[];
  unsupported: string[];
}

export interface DatabaseSnapshot {
  catalog: unknown;
  roles: unknown;
  roleVerifiersDigest: string;
  tables: Array<RelationName & { count: string; digest: string }>;
  sequences: Array<RelationName & { lastValue: string; isCalled: boolean }>;
}

// Every query uses the same server-side rendering settings. The caller must
// use tuples-only, unaligned, quiet output (psql -XAtq) for deterministic bytes.
const settings = `
SET search_path = pg_catalog;
SET timezone = 'UTC';
SET datestyle = 'ISO, YMD';
SET intervalstyle = 'postgres';
SET extra_float_digits = 3;
SET standard_conforming_strings = on;
SET bytea_output = 'hex';
`;

const userSchema = (namespace: string) =>
  `left(${namespace}.nspname, 3) <> 'pg_' AND ${namespace}.nspname <> 'information_schema'`;

const namedRelation = (relation: RelationName) =>
  `${quoteIdentifier(relation.schema)}.${quoteIdentifier(relation.name)}`;

function value<T>(query: Query, sql: string, database: string): T {
  // Do not expose malformed result text, which could contain private metadata.
  try {
    return JSON.parse(query(`${settings}\n${sql}`, database).trim()) as T;
  } catch {
    throw new Error('Database metadata query failed or returned invalid JSON');
  }
}

const databaseLocale = `coalesce(to_jsonb(d)->>'datlocale', to_jsonb(d)->>'daticulocale')`;

export function inspectDatabase(query: Query, database: string): DatabaseInspection {
  const inspection = value<Omit<DatabaseInspection, 'heads'>>(query, `
SELECT json_build_object(
  'major', current_setting('server_version_num')::integer / 10000,
  'systemIdentifier', (pg_control_system()).system_identifier::text,
  'database', d.datname,
  'owner', pg_get_userbyid(d.datdba),
  'encoding', pg_encoding_to_char(d.encoding),
  'localeProvider', d.datlocprovider,
  'collation', d.datcollate,
  'ctype', d.datctype,
  'locale', ${databaseLocale},
  'sizeBytes', pg_database_size(d.oid),
  'databases', (SELECT coalesce(json_agg(datname ORDER BY datname COLLATE "C"), '[]'::json) FROM pg_database WHERE NOT datistemplate),
  'roles', (SELECT coalesce(json_agg(rolname ORDER BY rolname COLLATE "C"), '[]'::json) FROM pg_roles WHERE left(rolname, 3) <> 'pg_'),
  'extensions', (SELECT coalesce(json_agg(extname ORDER BY extname COLLATE "C"), '[]'::json) FROM pg_extension),
  'tablespaces', (SELECT coalesce(json_agg(spcname ORDER BY spcname COLLATE "C"), '[]'::json) FROM pg_tablespace WHERE spcname NOT IN ('pg_default', 'pg_global')),
  'unsupported', ARRAY(SELECT reason FROM (VALUES
    ('additional-extensions', EXISTS (SELECT FROM pg_extension WHERE extname <> 'plpgsql')),
    ('custom-tablespaces', EXISTS (SELECT FROM pg_tablespace WHERE spcname NOT IN ('pg_default', 'pg_global'))),
    ('custom-relations', EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE ${userSchema('n')} AND c.relkind NOT IN ('r','i','S'))),
    ('inherited-tables', EXISTS (SELECT FROM pg_inherits i JOIN pg_class c ON c.oid=i.inhrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE ${userSchema('n')})),
    ('custom-routines', EXISTS (SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE ${userSchema('n')})),
    ('custom-types', EXISTS (SELECT FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace LEFT JOIN pg_class c ON c.oid=t.typrelid WHERE ${userSchema('n')} AND NOT (t.typtype='c' AND c.relkind='r') AND NOT (t.typcategory='A' AND t.typelem<>0))),
    ('custom-collations', EXISTS (SELECT FROM pg_collation c JOIN pg_namespace n ON n.oid=c.collnamespace WHERE ${userSchema('n')})),
    ('custom-triggers', EXISTS (SELECT FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE ${userSchema('n')} AND NOT t.tgisinternal)),
    ('row-security', EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE ${userSchema('n')} AND (c.relrowsecurity OR c.relforcerowsecurity)) OR EXISTS (SELECT FROM pg_policy)),
    ('custom-rules', EXISTS (SELECT FROM pg_rewrite r JOIN pg_class c ON c.oid=r.ev_class JOIN pg_namespace n ON n.oid=c.relnamespace WHERE ${userSchema('n')})),
    ('custom-foreign-data', EXISTS (SELECT FROM pg_foreign_data_wrapper) OR EXISTS (SELECT FROM pg_foreign_server)),
    ('publications-or-subscriptions', EXISTS (SELECT FROM pg_publication) OR EXISTS (SELECT FROM pg_subscription)),
    -- OID 10 identifies the initial cluster superuser. Recreating that name
    -- under a different OID can invalidate GRANTED BY in a globals restore.
    -- Built-in-to-built-in memberships are initialized by PostgreSQL itself.
    ('bootstrap-granted-role-membership', EXISTS (
      SELECT FROM pg_auth_members m JOIN pg_authid member ON member.oid=m.member
      JOIN pg_authid granted ON granted.oid=m.roleid
      WHERE m.grantor=10 AND (left(member.rolname,3)<>'pg_' OR left(granted.rolname,3)<>'pg_')
    )),
    ('large-objects', EXISTS (SELECT FROM pg_largeobject_metadata)),
    ('unlogged-tables', EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE ${userSchema('n')} AND c.relkind IN ('r','S') AND c.relpersistence <> 'p')),
    ('invalid-indexes', EXISTS (SELECT FROM pg_index i JOIN pg_class c ON c.oid=i.indrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE ${userSchema('n')} AND (NOT i.indisvalid OR NOT i.indisready)))
  ) flags(reason, present) WHERE present ORDER BY reason COLLATE "C")
)
FROM pg_database d WHERE d.datname = current_database();`, database);
  if (inspection.database !== database || !Number.isSafeInteger(inspection.sizeBytes)) {
    throw new Error('Unexpected database identity or size');
  }
  const hasAlembicVersion = value<boolean>(query,
    `SELECT to_json(to_regclass('public.alembic_version') IS NOT NULL);`, database);
  const heads = hasAlembicVersion ? value<string[]>(query,
    `SELECT coalesce(json_agg(version_num ORDER BY version_num COLLATE "C"), '[]'::json) FROM public.alembic_version;`, database) : [];
  return { ...inspection, heads };
}

// Expand ACLs to a canonical set of effective grants including default
// privileges. Catalog OIDs are intentionally replaced by names.
function acl(aclExpression: string, owner: string, type: string): string {
  return `(
    SELECT coalesce(json_agg(json_build_array(grantor, grantee, privilege_type, is_grantable)
      ORDER BY grantor COLLATE "C", grantee COLLATE "C", privilege_type COLLATE "C", is_grantable), '[]'::json)
    FROM (
      SELECT pg_get_userbyid(acl_entry.grantor)::text AS grantor,
        CASE WHEN acl_entry.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(acl_entry.grantee)::text END AS grantee,
        acl_entry.privilege_type, acl_entry.is_grantable
      FROM aclexplode(coalesce(${aclExpression}, acldefault(${type}, ${owner}))) acl_entry
      -- PostgreSQL 17 introduced the MAINTAIN privilege. Its implicit owner
      -- privilege has no equivalent on 16; any explicit non-owner grant is
      -- still included in the comparison.
      WHERE NOT (acl_entry.privilege_type='MAINTAIN' AND acl_entry.grantee=${owner} AND acl_entry.grantor=${owner})
    ) grants
  )`;
}

function orderedArray(query: string, orderedBy: string): string {
  return `(SELECT coalesce(json_agg(row_to_json(objects) ORDER BY ${orderedBy}), '[]'::json) FROM (${query}) objects)`;
}

function catalog(query: Query, database: string): unknown {
  const names = `schema COLLATE "C", name COLLATE "C"`;
  return value(query, `SELECT json_build_object(
    'database', (
      SELECT json_build_object('name', d.datname, 'owner', pg_get_userbyid(d.datdba),
        'encoding', pg_encoding_to_char(d.encoding), 'localeProvider', d.datlocprovider,
        'collation', d.datcollate, 'ctype', d.datctype, 'locale', ${databaseLocale},
        'localeRules', to_jsonb(d)->>'daticurules', 'allowConnections', d.datallowconn,
        'connectionLimit', d.datconnlimit, 'acl', ${acl('d.datacl', 'd.datdba', "'d'")},
        'comment', shobj_description(d.oid, 'pg_database'))
      FROM pg_database d WHERE d.datname=current_database()
    ),
    'schemas', ${orderedArray(`SELECT n.nspname AS name, pg_get_userbyid(n.nspowner) AS owner,
      ${acl('n.nspacl','n.nspowner',"'n'")} AS acl, obj_description(n.oid,'pg_namespace') AS comment
      FROM pg_namespace n WHERE ${userSchema('n')}`, 'name COLLATE "C"')},
    'relations', ${orderedArray(`SELECT n.nspname AS schema, c.relname AS name, c.relkind AS kind,
      pg_get_userbyid(c.relowner) AS owner, c.relpersistence AS persistence,
      a.amname AS access_method, c.relreplident AS replica_identity,
      ARRAY(SELECT option FROM unnest(c.reloptions) option ORDER BY option COLLATE "C") AS options,
      ${acl('c.relacl', 'c.relowner', "CASE WHEN c.relkind='S' THEN 's'::\"char\" ELSE 'r'::\"char\" END")} AS acl,
      obj_description(c.oid,'pg_class') AS comment
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace LEFT JOIN pg_am a ON a.oid=c.relam
      WHERE ${userSchema('n')} AND c.relkind IN ('r','S')`, names)},
    'columns', ${orderedArray(`SELECT n.nspname AS schema, c.relname AS name,
      row_number() OVER (PARTITION BY c.oid ORDER BY a.attnum) AS position, a.attname AS column_name,
      format_type(a.atttypid,a.atttypmod) AS type, a.attnotnull AS not_null,
      a.attidentity AS identity_kind, a.attgenerated AS generated_kind,
      pg_get_expr(ad.adbin,ad.adrelid) AS default_expression,
      cn.nspname AS collation_schema, co.collname AS collation_name,
      ${acl('a.attacl','c.relowner',"'c'")} AS acl, col_description(c.oid,a.attnum) AS comment
      FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace
      LEFT JOIN pg_attrdef ad ON ad.adrelid=c.oid AND ad.adnum=a.attnum
      LEFT JOIN pg_collation co ON co.oid=a.attcollation LEFT JOIN pg_namespace cn ON cn.oid=co.collnamespace
      WHERE ${userSchema('n')} AND c.relkind='r' AND a.attnum>0 AND NOT a.attisdropped`, `${names}, position`)},
    'constraints', ${orderedArray(`SELECT n.nspname AS schema, c.relname AS name, con.conname AS constraint_name,
      con.contype AS type, pg_get_constraintdef(con.oid,false) AS definition,
      con.condeferrable AS deferrable, con.condeferred AS deferred, con.convalidated AS validated,
      obj_description(con.oid,'pg_constraint') AS comment
      FROM pg_constraint con JOIN pg_class c ON c.oid=con.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE ${userSchema('n')} AND con.contype <> 'n'`, `${names}, constraint_name COLLATE "C"`)},
    'indexes', ${orderedArray(`SELECT n.nspname AS schema, i.relname AS name, c.relname AS table_name,
      pg_get_indexdef(i.oid) AS definition, ix.indisvalid AS valid, ix.indisready AS ready,
      ix.indisclustered AS clustered, ix.indisreplident AS replica_identity,
      obj_description(i.oid,'pg_class') AS comment
      FROM pg_index ix JOIN pg_class i ON i.oid=ix.indexrelid JOIN pg_class c ON c.oid=ix.indrelid JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE ${userSchema('n')}`, names)},
    'sequences', ${orderedArray(`SELECT n.nspname AS schema, c.relname AS name, format_type(s.seqtypid,NULL) AS type,
      s.seqstart::text AS start_value, s.seqincrement::text AS increment_value,
      s.seqmax::text AS max_value, s.seqmin::text AS min_value, s.seqcache::text AS cache_size, s.seqcycle AS cycle,
      tn.nspname AS owning_table_schema, tc.relname AS owning_table, a.attname AS owning_column, dep.deptype AS dependency_type
      FROM pg_sequence s JOIN pg_class c ON c.oid=s.seqrelid JOIN pg_namespace n ON n.oid=c.relnamespace
      LEFT JOIN pg_depend dep ON dep.classid='pg_class'::regclass AND dep.objid=c.oid AND dep.refclassid='pg_class'::regclass AND dep.refobjsubid>0 AND dep.deptype IN ('a','i')
      LEFT JOIN pg_class tc ON tc.oid=dep.refobjid LEFT JOIN pg_namespace tn ON tn.oid=tc.relnamespace
      LEFT JOIN pg_attribute a ON a.attrelid=tc.oid AND a.attnum=dep.refobjsubid
      WHERE ${userSchema('n')}`, names)},
    'defaultPrivileges', ${orderedArray(`SELECT pg_get_userbyid(a.defaclrole)::text AS role_name, n.nspname AS schema,
      a.defaclobjtype AS object_type, ${acl('a.defaclacl','a.defaclrole',"CASE WHEN a.defaclobjtype='S' THEN 's'::\"char\" ELSE a.defaclobjtype END")} AS acl
      FROM pg_default_acl a LEFT JOIN pg_namespace n ON n.oid=a.defaclnamespace
      WHERE a.defaclnamespace=0 OR (${userSchema('n')})`, 'role_name COLLATE "C", schema COLLATE "C" NULLS FIRST, object_type')}
  );`, database);
}

function roleCatalog(query: Query, database: string, roleFilter: string, bootstrapRole?: string): unknown {
  const membershipFilter = bootstrapRole
    ? `AND r.rolname <> ${quoteLiteral(bootstrapRole)} AND granted.rolname <> ${quoteLiteral(bootstrapRole)}`
    : '';
  return value(query, `SELECT json_build_object(
    'attributes', ${orderedArray(`SELECT r.rolname AS name, r.rolsuper AS superuser, r.rolinherit AS inherit,
      r.rolcreaterole AS create_role, r.rolcreatedb AS create_db, r.rolcanlogin AS login,
      r.rolreplication AS replication, r.rolbypassrls AS bypass_rls, r.rolconnlimit AS connection_limit,
      r.rolvaliduntil AS valid_until, shobj_description(r.oid,'pg_authid') AS comment
      FROM pg_authid r WHERE ${roleFilter}`, 'name COLLATE "C"')},
    'membership', ${orderedArray(`SELECT pg_get_userbyid(m.roleid)::text AS role_name,
      pg_get_userbyid(m.member)::text AS member_name, pg_get_userbyid(m.grantor)::text AS grantor_name,
      m.admin_option, m.inherit_option, m.set_option
      FROM pg_auth_members m JOIN pg_authid r ON r.oid=m.member
      JOIN pg_authid granted ON granted.oid=m.roleid
      WHERE (left(r.rolname,3)<>'pg_' OR left(granted.rolname,3)<>'pg_') ${membershipFilter}`,
      'role_name COLLATE "C", member_name COLLATE "C", grantor_name COLLATE "C"')},
    'settings', ${orderedArray(`SELECT d.datname AS database_name, r.rolname AS role_name,
      ARRAY(SELECT s FROM unnest(settings.setconfig) s ORDER BY s COLLATE "C") AS config
      FROM pg_db_role_setting settings LEFT JOIN pg_database d ON d.oid=settings.setdatabase
      LEFT JOIN pg_authid r ON r.oid=settings.setrole
      WHERE (d.oid IS NULL OR d.datname=current_database()) AND (r.oid IS NULL OR (${roleFilter}))`,
      'database_name COLLATE "C" NULLS FIRST, role_name COLLATE "C" NULLS FIRST')}
  );`, database);
}

export function databaseSnapshot(query: Query, digest: DigestQuery, database: string, bootstrapRole?: string): DatabaseSnapshot {
  const relations = (kind: 'r' | 'S') => value<RelationName[]>(query, `
    SELECT coalesce(json_agg(json_build_object('schema',n.nspname,'name',c.relname)
      ORDER BY n.nspname COLLATE "C",c.relname COLLATE "C"), '[]'::json)
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE ${userSchema('n')} AND c.relkind=${quoteLiteral(kind)};`, database);
  const roleFilter = `left(r.rolname,3)<>'pg_'${bootstrapRole ? ` AND r.rolname<>${quoteLiteral(bootstrapRole)}` : ''}`;
  const roles = roleCatalog(query, database, roleFilter, bootstrapRole);
  // Digest includes NULL and non-NULL verifiers and their role identities.
  // Never send the actual verifier values through Query or the status report.
  const roleVerifiersDigest = digest(`${settings}
    SELECT json_build_array(r.rolname,r.rolpassword)::text FROM pg_authid r
    WHERE ${roleFilter} ORDER BY r.rolname COLLATE "C";`, database);
  const tables = relations('r').map(relation => ({
    ...relation,
    count: value<string>(query, `SELECT to_json(count(*)::text) FROM ${namedRelation(relation)};`, database),
    digest: digest(`${settings} SELECT row_to_json(t)::text AS row_value FROM ${namedRelation(relation)} t
      ORDER BY row_to_json(t)::text COLLATE "C";`, database),
  }));
  const sequences = relations('S').map(relation => ({
    ...relation,
    ...value<{ lastValue: string; isCalled: boolean }>(query,
      `SELECT json_build_object('lastValue', last_value::text, 'isCalled', is_called) FROM ${namedRelation(relation)};`, database),
  }));
  return { catalog: catalog(query, database), roles, roleVerifiersDigest, tables, sequences };
}
