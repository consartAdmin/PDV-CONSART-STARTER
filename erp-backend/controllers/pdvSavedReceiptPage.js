/* ╔══════════════════════════════════════════════════════════════════════╗
   ║ pdvSavedReceiptPage.js — Página pública do comprovante de venda      ║
   ║ salva: o cliente abre pelo link, confere e toca em "Confirmo"        ║
   ╚══════════════════════════════════════════════════════════════════════╝ */

'use strict';

import { findReceipt, confirmReceipt } from '../repositories/pdvStarter/pdvStarterReceipts.repository.js';

const TZ = process.env.PDV_TIMEZONE || 'America/Sao_Paulo';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const qty = (v) => Number(v || 0).toLocaleString('pt-BR', { maximumFractionDigits: 3 });
const at = (d) => (d ? new Date(d).toLocaleString('pt-BR', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
const fmtDoc = (v) => {
  const d = String(v || '').replace(/\D/g, '');
  if (d.length === 11) return d.replace(/^(\d{3})\d{3}(\d{3})(\d{2})$/, '$1.***.$2-$3');
  if (d.length === 14) return d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
  return d;
};

const CSS = `
*{box-sizing:border-box}body{margin:0;background:#f1f5f9;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#0f172a}
.w{max-width:560px;margin:0 auto;padding:16px}
.card{background:#fff;border-radius:16px;box-shadow:0 2px 10px rgba(2,6,23,.08);padding:18px;margin-bottom:14px}
h1{font-size:18px;margin:0 0 2px}.mut{color:#64748b;font-size:13px}
.tag{display:inline-block;font-size:11px;font-weight:700;letter-spacing:.4px;color:#92400e;background:#fffbeb;border:1px solid #fde68a;border-radius:999px;padding:3px 10px;margin-top:8px}
.kv{display:flex;justify-content:space-between;gap:12px;font-size:14px;padding:5px 0;border-bottom:1px solid #f1f5f9}.kv b{text-align:right}
.grp{margin-top:14px}.gh{font-size:13px;font-weight:700;color:#166534;margin-bottom:4px}
.it{display:flex;justify-content:space-between;gap:10px;font-size:14px;padding:7px 0;border-bottom:1px dashed #e2e8f0}
.it small{display:block;color:#64748b;font-size:12px}
.tot{display:flex;justify-content:space-between;font-size:20px;font-weight:800;margin-top:12px}
.btn{display:block;width:100%;border:0;border-radius:12px;background:#16a34a;color:#fff;font-size:17px;font-weight:700;padding:16px;cursor:pointer}
.ok{background:#f0fdf4;border:1px solid #bbf7d0;color:#166534;border-radius:12px;padding:14px;font-size:15px;text-align:center}
.foot{text-align:center;color:#94a3b8;font-size:12px;margin:10px 0 30px}`;

function page(title, body) {
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>${esc(title)}</title><style>${CSS}</style></head><body><div class="w">${body}</div></body></html>`;
}

function renderReceipt(row, { justConfirmed = false } = {}) {
  const p = row.payload || {};
  const groups = new Map();
  for (const it of p.items || []) {
    const key = String(it.added_at || p.created_at || '').slice(0, 16);
    if (!groups.has(key)) groups.set(key, { when: it.added_at || p.created_at, items: [] });
    groups.get(key).items.push(it);
  }
  const blocks = [...groups.values()].sort((a, b) => String(a.when).localeCompare(String(b.when))).map((g) => `
    <div class="grp"><div class="gh">Retirado em ${esc(at(g.when))}</div>
    ${g.items.map((it) => `<div class="it"><div>${esc(it.description)}${it.grade_name ? ` · ${esc(it.grade_name)}` : ''}<small>${qty(it.quantity)} ${esc(it.unit)} × ${money(it.unit_price)}${it.discount ? ` · desc. ${money(it.discount)}` : ''}</small></div><b>${money(it.quantity * it.unit_price - (it.discount || 0))}</b></div>`).join('')}</div>`).join('');
  const c = p.customer || {};
  const confirmed = row.confirmed_at
    ? `<div class="ok">${justConfirmed ? '<b>Obrigado!</b><br>' : ''}Confirmado por você em <b>${esc(at(row.confirmed_at))}</b>.</div>`
    : `<form method="post" action="${esc(row.token)}/confirmar"><button class="btn" type="submit">Confirmo que retirei estes produtos</button></form>
       <div class="mut" style="text-align:center;margin-top:8px">Ao confirmar, registramos a data e a hora da sua confirmação.</div>`;
  return page(`Comprovante · ${p.store_name || ''}`, `
    <div class="card"><h1>${esc(p.store_name || 'Comprovante')}</h1><div class="mut">Comprovante de produtos retirados</div>
      <span class="tag">NÃO É DOCUMENTO FISCAL · A NOTA SAI NO FECHAMENTO</span></div>
    <div class="card">
      <div class="kv"><span>Identificação</span><b>${esc(p.label || '')}</b></div>
      ${c.name ? `<div class="kv"><span>Cliente</span><b>${esc(c.name)}</b></div>` : ''}
      ${c.doc ? `<div class="kv"><span>CPF/CNPJ</span><b>${esc(fmtDoc(c.doc))}</b></div>` : ''}
      <div class="kv"><span>Aberta em</span><b>${esc(at(p.created_at))}</b></div>
      <div class="kv"><span>Atualizada em</span><b>${esc(at(p.saved_at))}</b></div>
      ${p.notes ? `<div class="kv"><span>Observação</span><b>${esc(p.notes)}</b></div>` : ''}
      ${blocks}
      ${p.discount ? `<div class="kv" style="margin-top:10px"><span>Descontos</span><b>− ${money(p.discount)}</b></div>` : ''}
      <div class="tot"><span>Total</span><span>${money(p.total)}</span></div>
    </div>
    <div class="card">${confirmed}</div>
    <div class="foot">Consart Starter · Consart ERP</div>`);
}

function notFound(res) {
  return res.status(404).type('html').send(page('Comprovante não encontrado', '<div class="card"><h1>Comprovante não encontrado</h1><div class="mut">Confira o link recebido ou peça um novo à loja.</div></div>'));
}

// GET /api/pdv/r/:token — público, só com o código do link
export async function getSavedReceiptPage(req, res) {
  try {
    const row = await findReceipt(req.params.token);
    if (!row) return notFound(res);
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    return res.type('html').send(renderReceipt(row));
  } catch (error) {
    console.error('[pdvSavedReceiptPage]', error);
    return res.status(500).type('html').send(page('Erro', '<div class="card"><h1>Não foi possível abrir o comprovante</h1><div class="mut">Tente de novo em instantes.</div></div>'));
  }
}

// POST /api/pdv/r/:token/confirmar — botão "Confirmo"
export async function postSavedReceiptConfirm(req, res) {
  try {
    const ip = String(req.get('x-forwarded-for') || req.ip || '').split(',')[0].trim();
    const row = await confirmReceipt(req.params.token, { ip, userAgent: req.get('user-agent') });
    if (!row) return notFound(res);
    res.set('Cache-Control', 'no-store');
    return res.type('html').send(renderReceipt(row, { justConfirmed: true }));
  } catch (error) {
    console.error('[pdvSavedReceiptPage]', error);
    return res.status(500).type('html').send(page('Erro', '<div class="card"><h1>Não foi possível confirmar</h1><div class="mut">Tente de novo em instantes.</div></div>'));
  }
}
