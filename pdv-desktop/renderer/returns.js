// ╔══════════════════════════════════════════════════════════════════════╗
// ║ returns.js — Cancelar NFC-e / venda e Devolução (tela Vendas)        ║
// ║ Cancelar: até 30 min da autorização (prazo da SEFAZ), motivo ≥ 15    ║
// ║ Devolução: NF-e de devolução emitida pelo ERP, itens voltam ao       ║
// ║ estoque e o valor sai do caixa (ou vira vale-troca)                  ║
// ╚══════════════════════════════════════════════════════════════════════╝

/* global state, $, api, apiErrorText, esc, money, num, hhmm, when, icon, toast, render, openModal, closeModal, modalHead, showBusy,
   printDoc, printReceipt, retryNfce, nfceOn, fmtDoc, round2, PAYMENT_METHODS,
   buildCancelHtml, buildReturnHtml */

const cancelOn = () => Boolean(state.config.features?.cancel);
const returnsOn = () => Boolean(state.config.features?.returns);
const cancelMinutes = () => Number(state.config.cancel_minutes) || 30;
const RETURN_ROLES = ['supervisor', 'admin'];

const CANCEL_REASONS = [
  'Erro no lançamento dos produtos',
  'Cliente desistiu da compra no caixa',
  'Forma de pagamento informada errada',
  'Venda duplicada por engano',
];

const REFUND_LABEL = { DINHEIRO: 'Dinheiro', PIX: 'PIX', DEBITO: 'Cartão de débito', CREDITO: 'Cartão de crédito', OUTROS: 'Outros', VALE_TROCA: 'Vale-troca' };

const isCanceled = (h) => Boolean(h.canceled) || h.nfce?.status === 'CANCELADA';
const nfceAuthorized = (h) => !h.non_fiscal && h.nfce?.status === 'AUTORIZADA';
const synced = (h) => h.status === 'SINCRONIZADA';
const returnedTotal = (h) => round2((h.returns || []).reduce((s, r) => s + Number(r.total || 0), 0));

/** Minutos que ainda restam para cancelar a NFC-e (negativo = prazo encerrado). */
function cancelLeft(h) {
  const at = Date.parse(h.nfce?.authorized_at || h.nfce?.issued_at || h.sold_at);
  return Number.isFinite(at) ? cancelMinutes() - (Date.now() - at) / 60000 : -1;
}

/** Ações da venda na tela Vendas, na ordem em que aparecem (botões e menu do Enter). */
function saleActions(h) {
  const list = [];
  if (isCanceled(h)) {
    if (h.cancel) list.push({ key: 'cancel-print', label: 'Comprovante de cancelamento', icon: 'printer' });
    return list;
  }
  const fiscalPending = !h.non_fiscal && nfceOn() && !nfceAuthorized(h);
  if (cancelOn() && synced(h) && !returnedTotal(h)) {
    if (nfceAuthorized(h)) {
      const left = cancelLeft(h);
      list.push({ key: 'cancel', label: 'Cancelar NFC-e', icon: 'x', danger: true, disabled: left <= 0, title: left <= 0 ? `Passaram ${cancelMinutes()} minutos da autorização: use Devolução` : 'Cancelamento na SEFAZ' });
    } else if (h.non_fiscal || fiscalPending) {
      // NFC-e com processamento em aberto precisa ser consultada antes (Retransmitir)
      const processing = h.nfce?.status === 'PROCESSANDO';
      list.push({ key: 'cancel', label: 'Cancelar venda', icon: 'x', danger: true, disabled: processing, title: processing ? 'NFC-e em processamento: use Retransmitir antes' : 'Cancela no ERP (nada vai para a SEFAZ)' });
    }
  }
  if (returnsOn() && synced(h) && (nfceAuthorized(h) || h.non_fiscal) && returnedTotal(h) < Number(h.total) - 0.005) {
    list.push({ key: 'return', label: 'Devolução', icon: 'down' });
  }
  (h.returns || []).forEach((r, i) => list.push({ key: `return-print-${i}`, label: `Comprovante da devolução${(h.returns.length > 1) ? ` ${i + 1}` : ''}`, icon: 'printer', small: true }));
  list.push({ key: 'reprint', label: 'Reimprimir', icon: 'printer' });
  return list;
}

function runSaleAction(h, key) {
  if (key === 'cancel') return showCancelSale(h);
  if (key === 'return') return showReturn(h);
  if (key === 'reprint') return printReceipt(h);
  if (key === 'cancel-print') return printDoc(buildCancelHtml(h, state.config));
  if (key.startsWith('return-print-')) return printDoc(buildReturnHtml(h, h.returns[Number(key.slice(13))], state.config));
  return null;
}

/** Botões da linha (tela Vendas). */
function saleActionButtons(h) {
  return saleActions(h).filter((a) => !a.small).map((a) => `<span class="btn sm${a.danger ? ' dng' : ''}${a.disabled ? ' dis' : ''}" data-hact="${esc(a.key)}" data-huuid="${esc(h.pdv_uuid)}" title="${esc(a.title || '')}">${icon(a.icon, 14)} ${esc(a.label)}</span>`).join(' ');
}

/** Texto do prazo de cancelamento embaixo da NFC-e. */
function cancelTimer(h) {
  if (!cancelOn() || !nfceAuthorized(h) || isCanceled(h) || returnedTotal(h)) return '';
  const left = cancelLeft(h);
  return left > 0
    ? `<div class="tmr">${icon('clock', 11)} Cancelável por mais ${Math.max(1, Math.floor(left))} min</div>`
    : '<div class="tmr x">Prazo de cancelamento encerrado</div>';
}

/** Selos de cancelamento/devolução da linha. */
function saleStatusPills(h) {
  if (isCanceled(h)) return `<span class="pill gr" title="${esc(h.cancel?.reason || '')}">${h.non_fiscal || !h.nfce?.number ? 'Venda cancelada' : `NFC-e ${esc(h.nfce.number)} cancelada`}</span>`;
  const ret = returnedTotal(h);
  if (!ret) return '';
  const full = ret >= Number(h.total) - 0.005;
  return ` <span class="pill o" title="${esc((h.returns || []).map((r) => `${r.nfe?.number ? `NF-e ${r.nfe.number}` : 'Devolução'} · ${money(r.total)}`).join(' | '))}">${full ? 'Devolvida' : 'Devolução parcial'}</span>`;
}

/* ── Menu de opções (Enter na tela Vendas) ─────────────────────────── */
function showSaleOptions(h) {
  const acts = saleActions(h).filter((a) => !a.disabled);
  if (!acts.length) return null;
  openModal(`${modalHead(`Venda ${esc(h.number)}`, `${hhmm(h.sold_at)} · ${money(h.total)}${h.nfce?.number ? ` · NFC-e ${esc(h.nfce.number)}` : ''}`)}
    <div class="fm"><div class="opts">${acts.map((a, i) => `<div class="optr${a.danger ? ' dng' : ''}" data-opt="${esc(a.key)}"><kbd>${i + 1}</kbd>${icon(a.icon, 16)}<span>${esc(a.label)}</span></div>`).join('')}</div></div>
    <div class="mf"><div class="btn" data-close>Voltar <kbd>Esc</kbd></div></div>`, { width: 420 });
  const pick = (key) => { closeModal(); runSaleAction(h, key); };
  $('#modal').querySelectorAll('[data-opt]').forEach((el) => el.addEventListener('click', () => pick(el.dataset.opt)));
  $('#modal .ov').addEventListener('keydown', (e) => {
    const n = Number(e.key);
    if (n >= 1 && n <= acts.length) { e.preventDefault(); pick(acts[n - 1].key); }
  });
  $('#modal .ov').tabIndex = -1;
  $('#modal .ov').focus();
  return null;
}

/* ── Cancelar ──────────────────────────────────────────────────────── */
function saleInfoBox(h) {
  const n = h.nfce || {};
  return `<div class="kv"><span>${h.non_fiscal || !n.number ? 'Venda' : 'NFC-e'}</span><b>${h.non_fiscal || !n.number ? esc(h.number) : `Nº ${esc(String(n.number).padStart(9, '0'))} · Série ${esc(String(n.series ?? '').padStart(3, '0'))}`}</b>
    <span>${nfceAuthorized(h) ? 'Autorizada' : 'Vendida'}</span><b>${hhmm(n.authorized_at || h.sold_at)}</b>
    <span>Total</span><b>${money(h.total)}</b><span>Pagamento</span><b>${esc(h.payments.map((p) => p.label || REFUND_LABEL[p.method] || p.method).join(', '))}</b>
    ${n.key && nfceAuthorized(h) ? `<span>Chave</span><b class="key" style="grid-column:2 / 5">${esc(String(n.key).replace(/(\d{4})(?=\d)/g, '$1 '))}</b>` : ''}</div>`;
}

function showCancelSale(h, draft = {}) {
  const fiscal = nfceAuthorized(h);
  const left = cancelLeft(h);
  if (fiscal && left <= 0) return toast(`Passaram ${cancelMinutes()} minutos da autorização. Use Devolução.`, 'err');
  const reason = draft.reason ?? '';
  const restock = draft.restock ?? true;
  const deadline = fiscal ? new Date(Date.parse(h.nfce.authorized_at || h.sold_at) + cancelMinutes() * 60000) : null;
  openModal(`${modalHead(fiscal ? 'Cancelar NFC-e' : 'Cancelar venda', `Venda ${esc(h.number)} · ${esc(state.config.terminal)} · operador ${esc(state.user.full_name)}`)}
    <div class="fm">${saleInfoBox(h)}
      ${fiscal ? `<div class="warnb">${icon('clock', 16, '#b45309')}<span>A SEFAZ só aceita o cancelamento até <b>${cancelMinutes()} minutos</b> depois da autorização. Restam <b>${Math.max(1, Math.floor(left))} min</b> (até ${hhmm(deadline)}). Depois disso, use <b>Devolução</b>.</span></div>`
        : `<div class="warnb">${icon('receipt', 16, '#b45309')}<span>${h.non_fiscal ? 'Venda com cupom sem valor fiscal' : 'Venda sem NFC-e autorizada'}: o cancelamento é só no ERP, nada vai para a SEFAZ.</span></div>`}
      <label>Motivo do cancelamento${fiscal ? ' (vai para a SEFAZ)' : ''}</label>
      <textarea class="ta" id="cr" maxlength="255" placeholder="Escreva o motivo (mínimo 15 caracteres)">${esc(reason)}</textarea>
      <div class="cntr"><span>Mínimo 15 caracteres · Enter confirma</span><b id="crn"></b></div>
      <div class="qr">${CANCEL_REASONS.map((r) => `<span data-cr="${esc(r)}">${esc(r)}</span>`).join('')}</div>
      <div class="ck" id="crs"><i class="${restock ? '' : 'off'}">${restock ? '✓' : ''}</i><div><b>Devolver ${h.items.length === 1 ? 'o item' : `os ${h.items.length} itens`} ao estoque</b><small>${h.stock_status === 'HOMOLOGACAO' ? 'Venda em homologação: não baixou estoque, então nada volta.' : 'Os produtos voltam para o estoque no ERP.'}</small></div></div>
      <div class="ck static"><i>✓</i><div><b>Estornar ${money(h.total)} do caixa</b><small>A venda sai do fechamento (${esc(h.payments.map((p) => p.label || p.method).join(', '))}). Devolva o valor ao cliente.</small></div></div>
      <div class="err" id="merr">${esc(draft.error || '')}</div>
    </div>
    <div class="mf"><div class="btn" data-close>Voltar <kbd>Esc</kbd></div><div class="sp"></div><div class="btn pri big red" id="cgo">${icon('x', 18, '#fff')} ${fiscal ? 'Cancelar NFC-e na SEFAZ' : 'Cancelar venda'} <kbd>Enter</kbd></div></div>`, { width: 640 });
  const ta = $('#cr');
  let keep = restock;
  const upd = () => {
    const n = ta.value.trim().length;
    $('#crn').innerHTML = n >= 15 ? `<span class="okc">${n}/255 ✓</span>` : `${n}/255`;
    $('#modal').querySelectorAll('[data-cr]').forEach((el) => el.classList.toggle('on', el.dataset.cr === ta.value.trim()));
  };
  upd();
  ta.addEventListener('input', upd);
  $('#modal').querySelectorAll('[data-cr]').forEach((el) => el.addEventListener('click', () => { ta.value = el.dataset.cr; upd(); ta.focus(); }));
  $('#crs').addEventListener('click', () => {
    keep = !keep;
    const i = $('#crs i');
    i.className = keep ? '' : 'off';
    i.textContent = keep ? '✓' : '';
  });
  const submit = () => {
    const text = ta.value.replace(/\s+/g, ' ').trim();
    if (text.length < 15) { $('#merr').textContent = 'Escreva o motivo com pelo menos 15 caracteres.'; ta.focus(); return; }
    doCancel(h, text, keep);
  };
  $('#cgo').addEventListener('click', submit);
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
  return null;
}

async function doCancel(h, reason, restock) {
  const fiscal = nfceAuthorized(h);
  showBusy(fiscal ? 'Cancelando NFC-e…' : 'Cancelando venda…', fiscal ? 'Aguardando a SEFAZ' : 'Gravando no ERP');
  const res = await api('POST', `/api/pdv/vendas/${encodeURIComponent(h.pdv_uuid)}/cancelar`, { reason, restock }, 70000);
  closeModal();
  if (!res.ok) {
    const msg = res.offline ? 'Sem conexão com o ERP. Cancelamento precisa de internet.' : apiErrorText(res, 'Não foi possível cancelar');
    return showCancelSale(h, { reason, restock, error: msg });
  }
  const d = res.data.data;
  h.canceled = true;
  h.nfce = d.nfce || h.nfce;
  h.cancel = {
    at: d.sale?.canceled_at || new Date().toISOString(),
    reason,
    by: state.user.full_name,
    protocol: d.cancellation?.protocolNumber || d.sale?.cancel_protocol || null,
    fiscal,
    restock,
    stock_status: d.stock?.status || null,
  };
  await window.pdv.write('history', state.history.slice(0, 500));
  render();
  const printed = printDoc(buildCancelHtml(h, state.config));
  openModal(`${modalHead(fiscal ? 'NFC-e cancelada' : 'Venda cancelada', `Venda ${esc(h.number)}`)}
    <div class="fm"><div class="warnb okb" style="margin-top:0">${icon('check', 18, '#16a34a')}<span><b>${fiscal ? 'Cancelamento homologado pela SEFAZ' : 'Venda cancelada no ERP'}</b><br>
      ${h.cancel.protocol ? `Protocolo ${esc(h.cancel.protocol)} · ` : ''}${hhmm(h.cancel.at)}. ${restock && h.stock_status !== 'HOMOLOGACAO' ? 'Os itens voltaram ao estoque e ' : ''}${money(h.total)} saiu do caixa como estorno.</span></div>
    <div class="info">${icon('printer', 16, '#64748b')}<span>O comprovante de cancelamento foi para a impressora.</span></div></div>
    <div class="mf"><div class="btn" id="crp">${icon('printer', 16)} Imprimir de novo</div><div class="sp"></div><div class="btn pri big" data-close data-enter>OK <kbd>Enter</kbd></div></div>`, { width: 520 });
  $('#crp').addEventListener('click', () => printDoc(buildCancelHtml(h, state.config)));
  okOnEnter();
  const r = await printed;
  if (!r?.ok && r?.reason && r.reason !== 'cancelled') toast(`Não foi possível imprimir: ${r.reason}`, 'err');
  return null;
}

/** Tira o foco do campo da janela anterior (Enter fecha a janela de resultado pelo data-enter). */
function okOnEnter() {
  document.activeElement?.blur?.();
}

/* ── Devolução ─────────────────────────────────────────────────────── */
function mainPayment(h) {
  const p = [...(h.payments || [])].sort((a, b) => Number(b.amount) - Number(a.amount))[0];
  return p?.method || 'DINHEIRO';
}

async function showReturn(h) {
  showBusy('Carregando a venda…', 'Itens que ainda podem voltar');
  const res = await api('GET', `/api/pdv/vendas/${encodeURIComponent(h.pdv_uuid)}/devolucoes`, undefined, 20000);
  closeModal();
  if (!res.ok) return toast(res.offline ? 'Sem conexão com o ERP. Devolução precisa de internet.' : apiErrorText(res, 'Não foi possível abrir a devolução'), 'err');
  const data = res.data.data;
  const doc = String(data.sale.customer_doc || h.customer_doc || '').replace(/\D/g, '');
  const name = String(data.sale.customer_name || h.customer_name || '').trim();
  state.ret = {
    h,
    data,
    uuid: crypto.randomUUID(),
    qty: Object.fromEntries(data.items.map((it) => [it.item_number, 0])),
    name: /^CONSUMIDOR FINAL$/i.test(name) ? '' : name,
    doc,
    reason: '',
    method: 'SAME',
    restock: true,
    auth: { username: '', password: '' },
    error: '',
  };
  // Uma linha só com saldo: já sugere devolver tudo dela
  const open = data.items.filter((it) => it.left > 0);
  if (open.length === 1) state.ret.qty[open[0].item_number] = open[0].left;
  return renderReturn(true);
}

function retTotals() {
  const r = state.ret;
  let total = 0;
  let count = 0;
  for (const it of r.data.items) {
    const q = Number(r.qty[it.item_number] || 0);
    if (q > 0) { total += (it.net_total / it.quantity) * q; count += 1; }
  }
  return { total: round2(total), count };
}

function retMethod() {
  return state.ret.method === 'SAME' ? mainPayment(state.ret.h) : state.ret.method;
}

function renderReturn(first = false) {
  const r = state.ret;
  const h = r.h;
  const fiscal = !h.non_fiscal;
  const needAuth = !RETURN_ROLES.includes(String(state.user.role || '').toLowerCase());
  const { total, count } = retTotals();
  const same = mainPayment(h);
  const methods = [
    ['SAME', `Mesma forma (${REFUND_LABEL[same] || same})`, same === 'CREDITO' || same === 'DEBITO' ? 'Estorno na maquininha' : same === 'DINHEIRO' ? 'Sai do caixa agora' : 'Devolve pela mesma forma'],
    ['DINHEIRO', 'Dinheiro', 'Sai do caixa agora'],
    ['PIX', 'PIX', 'Transferência ao cliente'],
    ['VALE_TROCA', 'Vale-troca', 'Crédito para próxima compra'],
  ];
  const n = h.nfce || {};
  openModal(`${modalHead('Devolução de mercadoria', `${fiscal ? `NFC-e nº ${esc(String(n.number).padStart(9, '0'))} · ` : 'Cupom sem valor fiscal · '}venda ${esc(h.number)} · ${money(h.total)} · ${when(h.sold_at)}`)}
    <div class="fm" style="gap:2px">
      <label style="margin-top:0">1. O que o cliente está devolvendo? <span class="mut" style="font-weight:400">(+ e − mudam a quantidade)</span></label>
      <div class="its"><table class="it"><thead><tr><th>Código</th><th>Produto</th><th class="r">Vendido</th><th class="r">Já devolvido</th><th class="r">Devolver</th><th class="r">Valor</th></tr></thead><tbody>
      ${r.data.items.map((it) => {
        const q = Number(r.qty[it.item_number] || 0);
        return `<tr class="${q ? '' : 'off'}"><td>${esc(it.product_code)}</td><td>${esc(it.description || '')}${it.grade_name ? ` <em class="gtag">${esc(it.grade_name)}</em>` : ''}</td>
        <td class="r">${qtyText(it)} ${esc(it.unit || 'UN')}</td><td class="r">${num(it.returned)}</td>
        <td class="r">${it.left > 0 ? `<span class="stp"><span data-q="${it.item_number}" data-d="-1">−</span>${isFractional(it.unit) ? `<input class="kgi" data-kg="${it.item_number}" inputmode="decimal" value="${num(q).replace(/\./g, '')}">` : `<b>${num(q)}</b>`}<span data-q="${it.item_number}" data-d="1">+</span></span>` : '<span class="mut">devolvido</span>'}</td>
        <td class="r">${money((it.net_total / it.quantity) * q)}</td></tr>`;
      }).join('')}</tbody></table></div>
      <div class="three"><div class="fld"><label>2. Cliente${fiscal ? ' (vai na nota de devolução)' : ''}</label><div class="in"><input id="rn" maxlength="60" value="${esc(r.name)}" placeholder="Nome do cliente"></div></div>
        <div class="fld"><label>CPF/CNPJ${fiscal ? '' : ' (opcional)'}</label><div class="in"><input id="rd" maxlength="18" value="${esc(fmtDoc(r.doc))}" placeholder="000.000.000-00"></div></div>
        <div class="fld"><label>3. Motivo</label><div class="in"><input id="rr" maxlength="200" value="${esc(r.reason)}" placeholder="Ex.: produto com defeito"></div></div></div>
      <label>4. Como devolver o dinheiro?</label>
      <div class="seg2">${methods.map(([k, l, s]) => `<div class="${r.method === k ? 'on' : ''}" data-rm="${k}"><b>${esc(l)}</b><small>${esc(s)}</small></div>`).join('')}</div>
      ${needAuth ? `<div class="three auth"><div class="fld"><label>${icon('lock', 12)} Supervisor (autoriza a devolução)</label><div class="in"><input id="ru" value="${esc(r.auth.username)}" placeholder="Usuário" autocomplete="off"></div></div>
        <div class="fld"><label>Senha do supervisor</label><div class="in"><input id="rp" type="password" value="${esc(r.auth.password)}" autocomplete="off"></div></div><div></div></div>` : ''}
      <div class="sumr"><span class="ckin" id="rs"><i class="${r.restock ? '' : 'off'}">${r.restock ? '✓' : ''}</i> Voltar ao estoque</span><span style="flex:1"></span>
        <span>Devolver ao cliente <span class="mut">· ${count} de ${r.data.items.length} itens</span></span><b>${money(total)}</b></div>
      <div class="err" id="merr">${esc(r.error || '')}</div>
    </div>
    <div class="mf"><div class="btn" data-close>Voltar <kbd>Esc</kbd></div><div class="sp"></div><div class="btn pri big amb${count ? '' : ' dis'}" id="rgo">${icon('check', 18, '#fff')} ${fiscal ? 'Emitir nota de devolução' : 'Confirmar devolução'} <kbd>Enter</kbd></div></div>`, { width: 820 });

  const keepFields = () => {
    r.name = $('#rn').value;
    r.doc = $('#rd').value.replace(/\D/g, '');
    r.reason = $('#rr').value;
    if (needAuth) { r.auth.username = $('#ru').value; r.auth.password = $('#rp').value; }
  };
  const focusId = document.activeElement?.id;
  $('#modal').querySelectorAll('[data-q]').forEach((el) => el.addEventListener('click', () => {
    keepFields();
    const it = r.data.items.find((x) => x.item_number === Number(el.dataset.q));
    const step = Number.isInteger(it.left) && Number.isInteger(it.quantity) ? 1 : Math.min(1, it.left);
    r.qty[it.item_number] = Math.max(0, Math.min(it.left, Math.round((Number(r.qty[it.item_number] || 0) + Number(el.dataset.d) * step) * 1000) / 1000));
    renderReturn();
  }));
  // Unidade fracionada: a quantidade devolvida também pode ser digitada (0,350)
  $('#modal').querySelectorAll('[data-kg]').forEach((el) => {
    const it = r.data.items.find((x) => x.item_number === Number(el.dataset.kg));
    el.addEventListener('focus', () => el.select());
    el.addEventListener('input', () => { r.qty[it.item_number] = Math.max(0, Math.min(it.left, parseQty(el.value) || 0)); });
    el.addEventListener('change', () => { keepFields(); renderReturn(); });
  });
  $('#modal').querySelectorAll('[data-rm]').forEach((el) => el.addEventListener('click', () => { keepFields(); r.method = el.dataset.rm; renderReturn(); }));
  $('#rs').addEventListener('click', () => { keepFields(); r.restock = !r.restock; renderReturn(); });
  $('#rgo').addEventListener('click', () => { keepFields(); submitReturn(); });
  $('#modal .ov').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); keepFields(); submitReturn(); } });
  if (!first && focusId && $(`#${focusId}`)) $(`#${focusId}`).focus();
  else if (first) (r.name ? $('#rr') : $('#rn')).focus();
}

async function submitReturn() {
  const r = state.ret;
  const h = r.h;
  const fiscal = !h.non_fiscal;
  const { total, count } = retTotals();
  const fail = (msg) => { r.error = msg; renderReturn(); };
  if (!count) return fail('Escolha pelo menos um item com + na coluna Devolver.');
  if (fiscal && r.name.trim().length < 2) return fail('Informe o nome do cliente (vai na nota de devolução).');
  if (fiscal && ![11, 14].includes(r.doc.length)) return fail('Informe o CPF ou CNPJ do cliente (vai na nota de devolução).');
  if (r.reason.trim().length < 5) return fail('Informe o motivo da devolução.');
  const needAuth = !RETURN_ROLES.includes(String(state.user.role || '').toLowerCase());
  if (needAuth && (!r.auth.username || !r.auth.password)) return fail('Peça para um supervisor digitar usuário e senha.');

  const body = {
    return_uuid: r.uuid,
    items: Object.entries(r.qty).filter(([, q]) => q > 0).map(([item_number, quantity]) => ({ item_number: Number(item_number), quantity })),
    customer_name: r.name.trim(),
    customer_doc: r.doc,
    reason: r.reason.trim(),
    refund_method: retMethod(),
    restock: r.restock,
    session_id: state.session?.session_id,
    terminal: state.config.terminal,
    ...(needAuth ? { authorizer: { username: r.auth.username, password: r.auth.password } } : {}),
  };
  showBusy(fiscal ? 'Emitindo nota de devolução…' : 'Gravando devolução…', fiscal ? 'Aguardando a SEFAZ' : `${money(total)}`);
  const res = await api('POST', `/api/pdv/vendas/${encodeURIComponent(h.pdv_uuid)}/devolucoes`, body, 90000);
  closeModal();
  if (res.offline) return fail('Sem conexão com o ERP. Devolução precisa de internet.');
  if (res.status === 202) return fail(res.data?.message || 'SEFAZ processando a nota. Confirme de novo em instantes.');
  if (!res.ok || res.data?.data?.status !== 'CONCLUIDA') {
    // Erro de autorização: a senha some
    if (res.status === 403) r.auth.password = '';
    return fail(apiErrorText(res, 'Não foi possível concluir a devolução'));
  }
  const ret = res.data.data;
  h.returns = [...(h.returns || []).filter((x) => x.return_uuid !== ret.return_uuid), ret];
  await window.pdv.write('history', state.history.slice(0, 500));
  state.ret = null;
  render();
  const printed = printDoc(buildReturnHtml(h, ret, state.config));
  openModal(`${modalHead('Devolução concluída', `Venda ${esc(h.number)}`)}
    <div class="fm"><div class="warnb okb" style="margin-top:0">${icon('check', 18, '#16a34a')}<span><b>${ret.nfe ? `NF-e de devolução nº ${esc(ret.nfe.number)} autorizada` : 'Devolução gravada no ERP'}</b><br>
      ${money(ret.total)} ${ret.refund_method === 'VALE_TROCA' ? `em vale-troca <b>${esc(ret.credit_code || '')}</b>` : `devolvido em ${esc(REFUND_LABEL[ret.refund_method] || ret.refund_method)}`}. ${ret.stock_status === 'OK' ? 'Os itens voltaram ao estoque.' : ret.stock_status === 'HOMOLOGACAO' ? 'Homologação: estoque não mexe.' : ''}</span></div>
    <div class="info">${icon('printer', 16, '#64748b')}<span>O comprovante foi para a impressora. Peça a assinatura do cliente.</span></div></div>
    <div class="mf"><div class="btn" id="rrp">${icon('printer', 16)} Imprimir de novo</div><div class="sp"></div><div class="btn pri big" data-close data-enter>OK <kbd>Enter</kbd></div></div>`, { width: 540 });
  $('#rrp').addEventListener('click', () => printDoc(buildReturnHtml(h, ret, state.config)));
  okOnEnter();
  const pr = await printed;
  if (!pr?.ok && pr?.reason && pr.reason !== 'cancelled') toast(`Não foi possível imprimir: ${pr.reason}`, 'err');
  return null;
}

/* ── Eventos da tela Vendas ────────────────────────────────────────── */
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-hact]');
  if (b) {
    const h = state.history.find((x) => x.pdv_uuid === b.dataset.huuid);
    if (!h) return;
    const a = saleActions(h).find((x) => x.key === b.dataset.hact);
    if (a?.disabled) return toast(a.title || 'Indisponível.', 'err');
    runSaleAction(h, b.dataset.hact);
    return;
  }
  const row = e.target.closest('[data-hrow]');
  if (row && state.view === 'vendas') {
    state.histSel = Number(row.dataset.hrow);
    document.querySelectorAll('[data-hrow]').forEach((tr) => tr.classList.toggle('sel', Number(tr.dataset.hrow) === state.histSel));
  }
});

/** ↑/↓ escolhe a venda e Enter abre as opções (chamado pelo teclado da tela Vendas). */
function historyKey(e, list) {
  if (!list.length) return false;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    state.histSel = Math.max(0, Math.min(list.length - 1, (state.histSel ?? -1) + (e.key === 'ArrowDown' ? 1 : -1)));
    render();
    document.querySelector('tr.sel')?.scrollIntoView({ block: 'nearest' });
    return true;
  }
  if (e.key === 'Enter' && state.histSel != null && list[state.histSel]) {
    e.preventDefault();
    showSaleOptions(list[state.histSel]);
    return true;
  }
  return false;
}

// O prazo de cancelamento anda sozinho na tela Vendas
setInterval(() => {
  if (state.user && state.view === 'vendas' && !$('#modal').innerHTML) render();
}, 30000);
