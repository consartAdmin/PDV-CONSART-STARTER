// ╔════════════════════════════════════════════════════════════════════╗
// ║ pdvStarterCustomers.repository.js — Busca de clientes para o caixa  ║
// ╚════════════════════════════════════════════════════════════════════╝

import pool from '../../config/db.js';
import { loadCustomerPriceTables } from './pdvStarterPrices.repository.js';

/*
 * O caixa busca clientes do ERP ao salvar uma venda para concluir depois.
 * Os ERPs dos clientes não têm todos a mesma tabela/colunas de cadastro, então
 * a tabela é descoberta no information_schema na primeira busca:
 *   PDV_CUSTOMERS_TABLE (se definida) → customers → clients → clientes …
 * e as colunas são escolhidas pelos nomes mais comuns (nome, CPF/CNPJ, telefone…).
 */
const TABLE_CANDIDATES = ['customers', 'clients', 'clientes', 'customer', 'client', 'cliente'];
const COLUMN_CANDIDATES = {
  id: ['customer_id', 'client_id', 'cliente_id', 'customer_code', 'client_code', 'code', 'codigo', 'id'],
  name: ['name', 'full_name', 'customer_name', 'client_name', 'legal_name', 'corporate_name', 'razao_social', 'company_name', 'nome'],
  tradeName: ['trade_name', 'fantasy_name', 'nome_fantasia', 'fantasia'],
  doc: ['cpf_cnpj', 'cnpj_cpf', 'document', 'document_number', 'doc', 'tax_id', 'cnpj', 'cpf'],
  phone: ['mobile_number', 'cellphone', 'mobile', 'whatsapp', 'celular'],
  landline: ['phone_number', 'phone', 'telefone', 'fone'],
  city: ['city', 'cidade', 'municipio'],
  // Endereço (preenche a entrega a domicílio do F8 no caixa)
  zip: ['postal_code', 'zip_code', 'zipcode', 'cep'],
  streetType: ['street_type', 'tipo_logradouro', 'logradouro_tipo'],
  street: ['street_name', 'street', 'logradouro', 'address', 'endereco'],
  number: ['street_number', 'address_number', 'numero'],
  complement: ['address_complement', 'complement', 'complemento'],
  district: ['neighborhood', 'district', 'bairro'],
  state: ['state', 'uf', 'estado'],
  active: ['is_active', 'active', 'ativo'],
};

let resolved; // Promise<{ table, cols } | null>

const quote = (ident) => `"${String(ident).replace(/"/g, '""')}"`;

async function resolveTable() {
  const preferred = String(process.env.PDV_CUSTOMERS_TABLE || '').trim();
  const names = [...new Set([preferred, ...TABLE_CANDIDATES].filter(Boolean))];
  const { rows } = await pool.query(
    `SELECT table_name, column_name
       FROM information_schema.columns
      WHERE table_schema = 'public' AND lower(table_name) = ANY($1::text[])`,
    [names.map((n) => n.toLowerCase())],
  );
  for (const name of names) {
    const own = rows.filter((r) => r.table_name.toLowerCase() === name.toLowerCase());
    if (!own.length) continue;
    const available = new Map(own.map((r) => [r.column_name.toLowerCase(), r.column_name]));
    const pick = (key) => COLUMN_CANDIDATES[key].map((c) => available.get(c)).find(Boolean) || null;
    const cols = Object.fromEntries(Object.keys(COLUMN_CANDIDATES).map((k) => [k, pick(k)]));
    if (!cols.name && !cols.tradeName) continue;
    return { table: `public.${quote(own[0].table_name)}`, cols };
  }
  return null;
}

function unavailable() {
  const error = new Error('Cadastro de clientes não encontrado no ERP. Defina PDV_CUSTOMERS_TABLE.');
  error.statusCode = 501;
  error.code = 'CUSTOMERS_UNAVAILABLE';
  return error;
}

/** Busca por nome, nome fantasia, CPF/CNPJ (só dígitos) ou código. Até 20 resultados. */
export async function searchCustomers({ q, limit = 20 } = {}) {
  if (!resolved) resolved = resolveTable().catch((error) => { resolved = null; throw error; });
  const meta = await resolved;
  if (!meta) { resolved = null; throw unavailable(); }

  const term = String(q || '').trim().slice(0, 80);
  if (term.length < 2) return [];
  const digits = term.replace(/\D/g, '');
  const lim = Math.min(Math.max(Number(limit) || 20, 1), 50);
  const { table, cols } = meta;
  const col = (key) => (cols[key] ? `t.${quote(cols[key])}` : 'NULL');
  const nameExpr = cols.name && cols.tradeName
    ? `COALESCE(NULLIF(TRIM(${col('name')}::text), ''), ${col('tradeName')}::text)`
    : `${col(cols.name ? 'name' : 'tradeName')}::text`;
  const docExpr = cols.doc ? `regexp_replace(COALESCE(t.${quote(cols.doc)}::text, ''), '\\D', '', 'g')` : `''`;

  const params = [`%${term}%`];
  const where = [`${nameExpr} ILIKE $1`];
  if (cols.tradeName && cols.name) where.push(`${col('tradeName')}::text ILIKE $1`);
  if (cols.doc && digits.length >= 3) { params.push(`${digits}%`); where.push(`${docExpr} LIKE $${params.length}`); }
  if (cols.id && /^\d+$/.test(term)) { params.push(term); where.push(`${col('id')}::text = $${params.length}`); }
  const active = cols.active ? `AND COALESCE(${col('active')}::text, 'true') NOT IN ('false', 'f', '0', 'N', 'n')` : '';
  params.push(lim);

  const { rows } = await pool.query(
    `SELECT ${col('id')} AS id, ${nameExpr} AS name, ${col('tradeName')} AS trade_name,
            ${docExpr} AS doc, COALESCE(NULLIF(TRIM(${col('phone')}::text), ''), ${col('landline')}::text) AS phone, ${col('city')} AS city,
            ${col('zip')} AS zip, ${col('streetType')} AS street_type, ${col('street')} AS street, ${col('number')} AS number,
            ${col('complement')} AS complement, ${col('district')} AS district, ${col('state')} AS state
       FROM ${table} t
      WHERE (${where.join(' OR ')}) ${active}
      ORDER BY ${nameExpr} ASC
      LIMIT $${params.length}`,
    params,
  );
  // Tabela de preço do cadastro do cliente (o caixa troca os preços da venda)
  const tables = await loadCustomerPriceTables(rows.map((r) => r.id));
  return rows.map((r) => ({
    id: r.id == null ? null : String(r.id),
    price_id: tables.get(String(r.id))?.price_id ?? null,
    price_table_name: tables.get(String(r.id))?.price_table_name ?? null,
    name: String(r.name || '').trim(),
    trade_name: r.trade_name ? String(r.trade_name).trim() : null,
    doc: r.doc || null,
    phone: r.phone ? String(r.phone).trim() : null,
    city: r.city ? String(r.city).trim() : null,
    zip: r.zip ? String(r.zip).replace(/\D/g, '') : null,
    street: [r.street_type, r.street].map((v) => String(v ?? '').trim()).filter(Boolean)
      // "RUA" + "RUA DAS FLORES" não repete o tipo
      .filter((v, i, a) => !(i === 0 && a[1] && a[1].toUpperCase().startsWith(v.toUpperCase())))
      .join(' ') || null,
    number: r.number ? String(r.number).trim() : null,
    complement: r.complement ? String(r.complement).trim() : null,
    district: r.district ? String(r.district).trim() : null,
    state: r.state ? String(r.state).trim().toUpperCase().slice(0, 2) : null,
  }));
}
