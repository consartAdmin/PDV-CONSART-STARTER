/* ╔══════════════════════════════════════════════════════════════════════╗
   ║ pdvSavedReceiptPage.js — Página pública do comprovante de venda      ║
   ║ salva: o cliente abre pelo link, confere e toca em "Confirmo"        ║
   ╚══════════════════════════════════════════════════════════════════════╝ */

'use strict';

import { findReceipt, confirmReceipt, checkConfirmation } from '../repositories/pdvStarter/pdvStarterReceipts.repository.js';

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
.foot{text-align:center;color:#94a3b8;font-size:12px;margin:10px 0 30px}
label{display:block;font-size:13px;font-weight:600;margin:12px 0 4px}
input[type=text]{width:100%;font-size:16px;padding:12px;border:1px solid #cbd5e1;border-radius:10px}
.pad{position:relative;border:1.5px dashed #94a3b8;border-radius:12px;background:#fff;touch-action:none}
.pad canvas{display:block;width:100%;height:180px;border-radius:12px}
.pad span{position:absolute;left:12px;bottom:8px;color:#cbd5e1;font-size:12px;pointer-events:none}
.lnk{background:none;border:0;color:#16a34a;font-weight:600;font-size:13px;padding:6px 0;cursor:pointer}
.err{background:#fef2f2;border:1px solid #fecaca;color:#b91c1c;border-radius:10px;padding:10px;font-size:14px;margin-bottom:10px}
.sig{display:block;max-width:100%;height:110px;margin:8px auto 0;border-bottom:1px solid #cbd5e1}`;

function page(title, body) {
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>${esc(title)}</title><style>${CSS}</style></head><body><div class="w">${body}</div></body></html>`;
}

const PAD_JS = `(function(){var c=document.getElementById('pad'),f=document.getElementById('cf'),h=document.getElementById('sig'),x=c.getContext('2d'),d=false,n=0;
function fit(){var r=c.getBoundingClientRect(),k=window.devicePixelRatio||1;c.width=r.width*k;c.height=r.height*k;x.setTransform(k,0,0,k,0,0);x.lineWidth=2.4;x.lineCap='round';x.lineJoin='round';x.strokeStyle='#0f172a';n=0;h.value=''}
function p(e){var r=c.getBoundingClientRect();return[e.clientX-r.left,e.clientY-r.top]}
c.addEventListener('pointerdown',function(e){d=true;c.setPointerCapture(e.pointerId);var q=p(e);x.beginPath();x.moveTo(q[0],q[1]);e.preventDefault()});
c.addEventListener('pointermove',function(e){if(!d)return;var q=p(e);x.lineTo(q[0],q[1]);x.stroke();n++;e.preventDefault()});
c.addEventListener('pointerup',function(){d=false});c.addEventListener('pointercancel',function(){d=false});
document.getElementById('clr').addEventListener('click',fit);
var doc=document.getElementById('doc');doc.addEventListener('input',function(){var v=doc.value.replace(/\\D/g,'').slice(0,14);
doc.value=v.length<=11?v.replace(/(\\d{3})(\\d)/,'$1.$2').replace(/(\\d{3})(\\d)/,'$1.$2').replace(/(\\d{3})(\\d{1,2})$/,'$1-$2'):v.replace(/^(\\d{2})(\\d{3})(\\d{3})(\\d{4})(\\d{0,2}).*/,'$1.$2.$3/$4-$5')});
f.addEventListener('submit',function(e){if(n<8){e.preventDefault();alert('Assine no quadro antes de confirmar.');return}h.value=c.toDataURL('image/png')});
window.addEventListener('load',fit);fit();})();`;

/* Endereço do POST montado a partir da URL original (com o prefixo da empresa, ex.: /sodiminas).
   Um caminho relativo dobrava o código depois de um erro (…/r/<código>/<código>/confirmar). */
function confirmAction(req) {
  const path = String(req.originalUrl || req.url || '').split('?')[0].replace(/\/+$/, '').replace(/\/confirmar$/, '');
  return `${path}/confirmar`;
}

function confirmForm(row, error, values = {}, action = `${row.token}/confirmar`) {
  return `${error ? `<div class="err">${esc(error)}</div>` : ''}
    <form method="post" action="${esc(action)}" id="cf">
      <div class="b" style="font-weight:700">Para confirmar, preencha e assine</div>
      <label for="nm">Nome completo</label><input type="text" id="nm" name="name" required minlength="5" autocomplete="name" value="${esc(values.name || '')}">
      <label for="doc">CPF ou CNPJ</label><input type="text" id="doc" name="doc" required inputmode="numeric" autocomplete="off" value="${esc(values.doc || '')}" placeholder="000.000.000-00">
      <label>Assinatura</label><div class="pad"><canvas id="pad"></canvas><span>Assine aqui com o dedo</span></div>
      <button type="button" class="lnk" id="clr">Limpar assinatura</button>
      <input type="hidden" name="signature" id="sig">
      <button class="btn" type="submit" style="margin-top:8px">Confirmo que retirei estes produtos</button>
    </form>
    <div class="mut" style="text-align:center;margin-top:8px">Ao confirmar, registramos seu nome, CPF/CNPJ, assinatura, a data e a hora.</div>
    <script>${PAD_JS}</script>`;
}

function renderReceipt(row, { justConfirmed = false, error = null, values, action } = {}) {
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
    ? `<div class="ok">${justConfirmed ? '<b>Obrigado!</b><br>' : ''}Confirmado${row.confirmed_name ? ` por <b>${esc(row.confirmed_name)}</b>` : ''}${row.confirmed_doc ? ` (${esc(fmtDoc(row.confirmed_doc))})` : ''} em <b>${esc(at(row.confirmed_at))}</b>.
        ${row.signature ? `<img class="sig" alt="Assinatura" src="${esc(row.signature)}">` : ''}</div>`
    : confirmForm(row, error, values, action);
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
    return res.type('html').send(renderReceipt(row, { action: confirmAction(req) }));
  } catch (error) {
    console.error('[pdvSavedReceiptPage]', error);
    return res.status(500).type('html').send(page('Erro', '<div class="card"><h1>Não foi possível abrir o comprovante</h1><div class="mut">Tente de novo em instantes.</div></div>'));
  }
}

// POST /api/pdv/r/:token/confirmar — botão "Confirmo"
export async function postSavedReceiptConfirm(req, res) {
  try {
    const ip = String(req.get('x-forwarded-for') || req.ip || '').split(',')[0].trim();
    const body = req.body || {};
    const values = { name: String(body.name || '').trim().slice(0, 200), doc: String(body.doc || '').trim().slice(0, 20), signature: String(body.signature || '') };
    const current = await findReceipt(req.params.token);
    if (!current) return notFound(res);
    if (!current.confirmed_at) {
      const error = checkConfirmation(values);
      if (error) {
        res.set('Cache-Control', 'no-store');
        return res.status(422).type('html').send(renderReceipt(current, { error, values: { name: values.name, doc: values.doc }, action: confirmAction(req) }));
      }
    }
    const row = await confirmReceipt(req.params.token, { ip, userAgent: req.get('user-agent'), ...values });
    if (!row) return notFound(res);
    res.set('Cache-Control', 'no-store');
    return res.type('html').send(renderReceipt(row, { justConfirmed: true }));
  } catch (error) {
    console.error('[pdvSavedReceiptPage]', error);
    return res.status(500).type('html').send(page('Erro', '<div class="card"><h1>Não foi possível confirmar</h1><div class="mut">Tente de novo em instantes.</div></div>'));
  }
}
