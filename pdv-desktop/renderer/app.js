// ╔══════════════════════════════════════════════════════════════════════╗
// ║ Consart Starter — Frente de Caixa (tela)                            ║
// ║ Login → abertura de caixa → venda → pagamento → fechamento          ║
// ║ Vende sem internet: catálogo em cache e fila de vendas no PC.       ║
// ╚══════════════════════════════════════════════════════════════════════╝

'use strict';

const PAYMENT_METHODS = [
  { code: 'DINHEIRO', short: 'Dinheiro', label: 'Dinheiro', sub: 'Troco automático', icon: 'cash' },
  { code: 'PIX', short: 'PIX', label: 'PIX', sub: 'Na maquininha ou QR da loja', icon: 'qr' },
  { code: 'DEBITO', short: 'Débito', label: 'Cartão de débito', sub: 'Maquininha', icon: 'card' },
  { code: 'CREDITO', short: 'Crédito', label: 'Cartão de crédito', sub: 'À vista ou parcelado', icon: 'card' },
  { code: 'OUTROS', short: 'Outros', label: 'Crediário / Outros', sub: 'Vale, boleto, convênio', icon: 'receipt' },
];
const SYNC_INTERVAL_MS = 15000;
const CATALOG_PAGE = 2000;

const state = {
  config: {},
  token: null,
  user: null,
  online: false,
  session: null,
  lastClosed: null,
  catalog: [],
  byCode: new Map(),
  byBarcode: new Map(),
  catalogAt: null,
  defaultPriceId: 1, // tabela do sale_price (preço padrão)
  priceTables: [], // tabelas de preço ativas no ERP [{ price_id, name }]
  queue: [],
  history: [],
  favorites: {},
  parked: [],
  parkedOutbox: [],
  parkedMeta: null, // venda salva que está aberta na tela (id, criada em, inclusões…)
  parkedOpen: null,
  cart: [],
  selected: -1,
  customer: { doc: '', name: '' },
  saleDiscount: 0,
  discountAuth: null, // supervisor que autorizou o total de descontos { by, amount, pct }
  priceKey: false, // item acabou de ser selecionado (clique ou setas): a tecla M altera o preço
  saleRef: null, // liga os registros de Ajustes → Registro ao número da venda
  freight: null, // { value, delivery: { doc, name, zip, street, number, complement, district, city, state, phone } }
  view: 'venda',
  results: [],
  resultIndex: 0,
  lastSync: null,
  syncing: false,
  pay: null,
};

/* ── Utilidades ────────────────────────────────────────────────────── */
const $ = (sel) => document.querySelector(sel);
const money = (v) => `R$ ${Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const num = (v) => Number(v || 0).toLocaleString('pt-BR', { maximumFractionDigits: 3 });
/* Quantidade na tela: unidade fracionada com 3 casas (0,350) */
const qtyText = (it) => (isFractional(it.unit) ? Number(it.quantity || 0).toLocaleString('pt-BR', { minimumFractionDigits: 3, maximumFractionDigits: 3 }) : num(it.quantity));
const round2 = (v) => Math.round(Number(v || 0) * 100) / 100;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const when = (d) => (d ? new Date(d).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');
const fmtDoc = (v) => {
  const d = String(v || '').replace(/\D/g, '');
  if (d.length === 11) return d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');
  if (d.length === 14) return d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
  return String(v || '');
};
const hhmm = (d) => (d ? new Date(d).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '--:--');
const initials = (name) => String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]).join('').toUpperCase();
const parseMoney = (s) => Number(String(s ?? '').replace(/[^\d,.-]/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.')) || 0;

function logo(size) {
  return `<img src="../assets/logo.svg" width="${size}" height="${size}" alt="">`;
}

let toastTimer;
function toast(message, kind = '') {
  const el = $('#toast');
  const text = String(message || '').trim() || (kind === 'err' ? 'Erro sem descrição. Abra Vendas para ver o detalhe ou avise o suporte Consart.' : '');
  if (!text) return;
  const mark = kind === 'ok' ? icon('check', 18) : kind === 'err' ? '<span class="tbang">!</span>' : '';
  el.innerHTML = `<div class="toast ${kind}" title="Clique para fechar">${mark}<span>${esc(text)}</span></div>`;
  el.firstElementChild.addEventListener('click', () => { el.innerHTML = ''; });
  clearTimeout(toastTimer);
  // Erro fica mais tempo na tela (e mais ainda quando o texto é longo): dá tempo de ler
  const ms = kind === 'err' ? Math.min(20000, 7000 + text.length * 60) : 3500;
  toastTimer = setTimeout(() => { el.innerHTML = ''; }, ms);
}

/**
 * Texto claro para uma resposta do ERP que deu errado: nunca uma barra vazia ou um "erro" genérico.
 * Usa a mensagem do ERP quando ela existe e explica o código HTTP quando não existe.
 */
function apiErrorText(res, what = 'O ERP não aceitou a operação') {
  if (!res) return `${what}: o ERP não respondeu.`;
  const msg = String(res.data?.message || '').trim();
  if (res.offline) return msg || 'Sem conexão com o ERP. Confira a internet e tente de novo.';
  if (res.ok) return msg;
  if (res.status === 401) return 'Sessão expirada no ERP. Saia (Sair) e entre de novo no caixa.';
  if (res.status === 403) return msg || 'Este usuário não tem permissão para esta operação no ERP.';
  if (res.status === 404 && !msg) return `${what}: o ERP desta loja não tem este recurso (HTTP 404). Atualize o ERP ou avise o suporte Consart.`;
  if (res.status >= 500) {
    const extra = msg && !/^erro interno no servidor\.?$/i.test(msg) ? `: ${msg.replace(/^erro interno no servidor[.:]?\s*/i, '')}` : '';
    return `${what}: o ERP teve um erro interno (HTTP ${res.status})${extra}. Tente de novo; se continuar, avise o suporte Consart.`;
  }
  return msg || `${what} (HTTP ${res.status}, sem descrição do ERP).`;
}

/** Linha "Detalhe técnico" das janelas de erro (código HTTP e código do erro do ERP). */
function apiErrorTech(res) {
  if (!res) return '';
  if (res.offline) return 'Sem resposta do servidor';
  return [res.status ? `HTTP ${res.status}` : '', res.data?.error && res.data.error !== 'INTERNAL_ERROR' ? res.data.error : ''].filter(Boolean).join(' · ');
}

/**
 * Janela de erro: fica na tela até o operador apertar OK (Enter). Mostra o que aconteceu,
 * o motivo exato (vindo do ERP ou da SEFAZ) e o que fazer.
 *   title    o que deu errado, curto
 *   message  motivo (pode ter várias linhas; linhas com "• " viram lista)
 *   help     o que fazer
 *   tech     detalhe técnico (HTTP, código)
 *   banner   destaque no topo (ex.: TROCO R$ 10,00)
 *   retry    { label, run } botão para tentar de novo
 */
function showError({ title, message, help, tech, banner, retry } = {}) {
  const lines = String(message || '').trim() || 'O sistema não informou o motivo.';
  const body = lines.split('\n').map((l) => l.trim()).filter(Boolean);
  const bullets = body.filter((l) => l.startsWith('• '));
  const text = body.filter((l) => !l.startsWith('• '));
  openModal(`<div class="eh"><span class="ebang">!</span><div><b>${esc(title || 'Não foi possível concluir')}</b>${tech ? `<span>Detalhe técnico: ${esc(tech)}</span>` : ''}</div><span class="cls" data-close>${icon('x', 20)}</span></div>
    ${banner ? `<div class="ebanner">${esc(banner)}</div>` : ''}
    <div class="eb">${text.map((l) => `<p>${esc(l)}</p>`).join('')}
      ${bullets.length ? `<ul class="elist">${bullets.map((l) => `<li>${esc(l.slice(2))}</li>`).join('')}</ul>` : ''}
      ${help ? `<div class="ehelp"><b>O que fazer</b>${esc(help)}</div>` : ''}</div>
    <div class="mf">${retry ? `<div class="btn" id="eretry">${esc(retry.label || 'Tentar de novo')}</div>` : ''}<div class="sp"></div><div class="btn pri big" data-close data-enter>OK <kbd>Enter</kbd></div></div>`, { width: 640 });
  if (retry) $('#eretry').addEventListener('click', () => { closeModal(); retry.run(); });
}

/** Título, motivo e o que fazer para uma NFC-e que não foi autorizada. */
function nfceProblem(nfce) {
  const st = nfce?.status || 'PENDENTE';
  const msg = String(nfce?.message || '').trim();
  if (/sem dados fiscais/i.test(msg)) {
    return {
      title: 'NFC-e não emitida: produto sem dados fiscais',
      message: msg,
      help: 'No ERP, abra cada produto da lista (Produtos → Fiscal) e vincule uma Classificação Fiscal com NCM, CFOP de saída, CSTs e IBS/CBS. Depois, aqui no caixa, abra Vendas e clique em Retransmitir nesta venda.',
    };
  }
  if (st === 'REJEITADA') {
    return {
      title: 'NFC-e rejeitada pela SEFAZ',
      message: msg ? `Motivo informado pela SEFAZ: ${msg}` : 'A SEFAZ rejeitou a nota, mas não informou o motivo.',
      help: 'Corrija no ERP o cadastro indicado no motivo (produto, cliente ou dados da empresa) e clique em Retransmitir nesta venda, na tela Vendas. Se não souber o que corrigir, envie este motivo ao suporte Consart ou ao contador.',
    };
  }
  if (st === 'DENEGADA') {
    return {
      title: 'NFC-e denegada pela SEFAZ',
      message: msg ? `Motivo informado pela SEFAZ: ${msg}` : 'A SEFAZ denegou o uso da nota.',
      help: 'Denegação indica problema no cadastro do emitente ou do cliente na SEFAZ e não pode ser corrigida no caixa. Fale com o contador.',
    };
  }
  if (st === 'PENDENTE' || st === 'PROCESSANDO') {
    return {
      title: 'NFC-e ainda sem resposta da SEFAZ',
      message: msg || 'A SEFAZ ou a API fiscal ainda não respondeu sobre esta nota.',
      help: 'A venda está gravada no ERP. Em alguns instantes, abra Vendas e clique em Retransmitir nesta venda para consultar a nota.',
    };
  }
  return {
    title: 'NFC-e não emitida',
    message: msg || `A nota ficou com a situação "${st}" e o ERP não informou o motivo.`,
    help: 'Corrija o que o motivo indica e clique em Retransmitir nesta venda, na tela Vendas. Se o motivo não estiver claro, envie esta tela ao suporte Consart.',
  };
}

async function api(method, url, body, timeoutMs) {
  const res = await window.pdv.api({ method, url, body, token: state.token, ...(timeoutMs ? { timeoutMs } : {}) });
  state.online = !res.offline;
  if (res.status === 401 && state.token) {
    state.token = null;
    toast('Sessão expirada no ERP. Entre novamente para sincronizar.', 'err');
  }
  return res;
}

function imageUrl(url) {
  if (!url) return null;
  if (/^https?:|^data:/.test(url)) return url;
  return `${String(state.config.apiUrl || '').replace(/\/+$/, '')}/${String(url).replace(/^\/+/, '')}`;
}

function thumb(product, cls = 'th') {
  const src = imageUrl(product?.image_url);
  return `<div class="${cls}">${src ? `<img src="${esc(src)}" onerror="this.remove()">` : `<span class="ph">${icon('package', 20)}</span>`}</div>`;
}

/* ── Catálogo ──────────────────────────────────────────────────────── */
function indexCatalog(items) {
  state.catalog = items;
  state.byCode = new Map();
  state.byBarcode = new Map();
  for (const p of items) {
    state.byCode.set(String(p.product_code), p);
    for (const b of p.barcodes || []) state.byBarcode.set(String(b.barcode), { product: p, unit: b.unit, factor: Number(b.factor) || 1, priceId: Number(b.price_id) || null });
  }
}

async function refreshCatalog() {
  const all = [];
  let priceTables = [];
  let fractions = null;
  for (let offset = 0; ; offset += CATALOG_PAGE) {
    const res = await api('GET', `/api/pdv/catalogo?limit=${CATALOG_PAGE}&offset=${offset}`);
    if (!res.ok) { state.catalogError = apiErrorText(res, 'Não foi possível baixar o catálogo'); return false; }
    if (!offset) {
      priceTables = Array.isArray(res.data.price_tables) ? res.data.price_tables : [];
      state.defaultPriceId = Number(res.data.default_price_id) || 1;
      fractions = res.data.unit_fractions || null;
    }
    all.push(...res.data.items);
    if (res.data.items.length < CATALOG_PAGE || all.length >= res.data.total) break;
  }
  indexCatalog(all);
  setUnitFractions(fractions);
  state.priceTables = priceTables;
  state.catalogAt = new Date().toISOString();
  await window.pdv.write('catalog', { at: state.catalogAt, items: all, price_tables: priceTables, default_price_id: state.defaultPriceId, unit_fractions: fractions });
  return true;
}

/* ── Tabela de preço do cliente ─────────────────────────────────────── */
// O catálogo traz o preço de cada produto em todas as tabelas (product.prices).
// Com cliente do ERP vinculado a uma tabela, a venda usa os preços dela; produto que não
// está na tabela do cliente fica com o preço padrão (sale_price).
// Unidade com tabela vinculada no ERP (Produtos > Unidades, barcodes[].price_id) usa sempre
// o preço dessa tabela, seja qual for o cliente; sem preço nela, segue a regra acima.
const priceTablesOn = () => Boolean(state.config.features?.price_tables) && state.priceTables.length > 0;
const customerPriceId = () => (priceTablesOn() && Number(state.customer?.price_id)) || null;

function tablePrice(product, priceId) {
  if (!priceId) return 0;
  if (Number(priceId) === Number(state.defaultPriceId)) return Number(product?.sale_price || 0);
  return Number(product?.prices?.[priceId]) || 0;
}

function priceFor(product, priceId = customerPriceId(), unitPriceId = null) {
  const byUnit = priceTablesOn() ? tablePrice(product, unitPriceId) : 0;
  if (byUnit > 0) return { price: byUnit, price_id: Number(unitPriceId), special: true, unit: true };
  const special = priceId ? Number(product?.prices?.[priceId]) : 0;
  if (special > 0) return { price: special, price_id: priceId, special: true };
  return { price: Number(product?.sale_price || 0), price_id: null, special: false };
}

/*
 * Troca os preços da venda na tela para a tabela do cliente atual (ou volta ao padrão).
 * Itens de uma venda salva incluídos antes de reabrir mantêm o preço da época.
 * Devolve quantos itens mudaram de preço.
 */
function applyCustomerPrices() {
  const before = state.parkedMeta?.reopened_at;
  let changed = 0;
  for (const it of state.cart) {
    if (before && it.added_at && it.added_at < before) continue;
    if (it.price_from != null) continue; // preço alterado no caixa: fica como foi autorizado
    const product = state.byCode.get(String(it.product_code));
    if (!product) continue;
    const p = priceFor(product, customerPriceId(), it.unit_price_id);
    const price = round2(p.price * (Number(it.unit_factor) || 1));
    if (price === it.unit_price && (p.price_id || null) === (it.price_id || null)) continue;
    it.unit_price = price;
    it.price_id = p.price_id;
    it.discount = Math.min(it.discount || 0, lineGross({ quantity: it.quantity, unit_price: price }));
    changed++;
  }
  return changed;
}

function priceTableName(priceId) {
  return state.priceTables.find((t) => Number(t.price_id) === Number(priceId))?.name || state.customer?.price_table_name || `Tabela ${priceId}`;
}

/* Depois de trocar o cliente: reprecifica e avisa o operador. */
function customerPricesChanged(prevPriceId) {
  const now = customerPriceId();
  if ((prevPriceId || null) === (now || null)) return;
  const n = applyCustomerPrices();
  const name = now ? `tabela ${priceTableName(now)}` : 'preço padrão';
  toast(n ? `Preços da ${name} aplicados em ${n} item(ns).` : `Venda usando ${name}.`, 'ok');
}

function searchCatalog(term) {
  const t = term.trim().toUpperCase();
  if (!t) return [];
  const words = t.split(/\s+/);
  const out = [];
  for (const p of state.catalog) {
    const hay = `${p.product_code} ${p.description}`.toUpperCase();
    if (words.every((w) => hay.includes(w))) out.push(p);
    if (out.length >= 30) break;
  }
  return out;
}

/* ── Venda (carrinho) ──────────────────────────────────────────────── */
function cartTotals() {
  const subtotal = round2(state.cart.reduce((s, it) => s + lineGross(it), 0));
  const itemDiscounts = round2(state.cart.reduce((s, it) => s + (it.discount || 0), 0));
  const discountTotal = round2(itemDiscounts + state.saleDiscount);
  const units = countUnits(state.cart);
  const freight = round2(state.freight?.value || 0);
  return { subtotal, itemDiscounts, discountTotal, freight, total: round2(subtotal - discountTotal + freight), units };
}

function addToCart(product, { quantity = 1, qtyGiven = false, unit, factor = 1, barcode = null, grade, unitChosen = false, unitPriceId } = {}) {
  if (!product) return;
  // Produto escolhido: fecha a lista da busca antes de abrir qualquer janela (unidade, grade, peso)
  if (state.results.length) {
    state.results = [];
    render();
  }
  // Digitou o código (sem código de barras): com mais de uma unidade em productsBarCode, o operador escolhe.
  // Pelo código de barras a unidade já vem dele.
  const units = productUnits(product);
  if (!barcode && !unit && !unitChosen && units.length > 1) return showUnitPicker(product, { quantity, qtyGiven, grade });
  // Produto com grade (cor, tamanho…): o operador escolhe a grade antes de entrar no carrinho
  const grades = Array.isArray(product.grades) ? product.grades : [];
  // Só a grade "Padrão": entra direto, sem perguntar (a grade segue na venda para baixar o estoque dela)
  if (grades.length && !grade && grades.every(isDefaultGrade)) grade = grades[0];
  if (grades.length && !grade) return showGradePicker(product, { quantity, qtyGiven, unit, factor, barcode, unitChosen: true });

  const u = unit || product.unit || 'UN';
  // Tabela vinculada à unidade (pelo código de barras bipado ou pela unidade + fator)
  if (unitPriceId === undefined) {
    unitPriceId = units.find((x) => x.unit === String(u).toUpperCase() && x.factor === (Number(factor) || 1))?.price_id || null;
  }
  const chosen = priceFor(product, customerPriceId(), unitPriceId);
  const price = round2(chosen.price * factor);
  if (wholeOnly(u) && !Number.isInteger(quantity)) return toast(wholeOnlyMessage(u), 'err');
  // Unidade fracionada: pergunta o peso/quantidade (0,350), menos quando já veio na busca (0,350*código)
  if (isFractional(u) && !qtyGiven) {
    return showWeight({
      product, unit: u, price,
      onOk: (kg) => addToCart(product, { quantity: kg, qtyGiven: true, unit: u, factor, barcode, grade, unitChosen: true, unitPriceId }),
    });
  }
  const gradeId = grade?.product_grade_id || null;
  const existing = state.cart.findIndex((it) => it.product_code === product.product_code && it.unit === u
    && Number(it.unit_factor || 1) === Number(factor || 1) && (it.product_grade_id || null) === gradeId && !it.discount
    && it.unit_price === price && it.price_from == null
    // Venda salva reaberta: o que já estava salvo fica na linha dele, com a data em que foi incluído
    && !(state.parkedMeta && it.added_at && it.added_at < state.parkedMeta.reopened_at));
  if (existing >= 0) {
    state.cart[existing].quantity = Math.round((state.cart[existing].quantity + quantity) * 1000) / 1000;
    state.selected = existing;
  } else {
    state.cart.push({
      product_code: product.product_code,
      description: product.description,
      barcode,
      unit: u,
      unit_factor: factor,
      quantity,
      unit_price: price,
      price_id: chosen.price_id,
      unit_price_id: unitPriceId || null,
      discount: 0,
      image_url: product.image_url,
      added_at: new Date().toISOString(),
      ...(grade ? { product_grade_id: grade.product_grade_id, grade_id: grade.grade_id, grade_name: gradeLabel(grade) } : {}),
    });
    state.selected = state.cart.length - 1;
  }
  if (!price) toast('Produto sem preço de venda cadastrado no ERP.', 'err');
  state.results = [];
  render();
}

const wholeOnlyMessage = (unit) => `A unidade ${String(unit).toUpperCase()} só aceita quantidade inteira.`;

const gradeLabel = (g) => String(g?.grade || g?.description || '').trim();
const isDefaultGrade = (g) => gradeLabel(g).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase() === 'PADRAO';

/* Unidades do produto em productsBarCode (uma por unidade + fator), padrão primeiro. */
function productUnits(product) {
  const seen = new Map();
  for (const b of product?.barcodes || []) {
    const unit = String(b.unit || 'UN').toUpperCase();
    const factor = Number(b.factor) > 0 ? Number(b.factor) : 1;
    const key = `${unit}|${factor}`;
    const priceId = Number(b.price_id) || null;
    if (!seen.has(key)) seen.set(key, { unit, factor, barcode: b.barcode, standard: Boolean(b.standard), price_id: priceId });
    else {
      if (b.standard) seen.get(key).standard = true;
      if (!seen.get(key).price_id && priceId) seen.get(key).price_id = priceId;
    }
  }
  return [...seen.values()].sort((x, y) => (y.standard - x.standard) || (x.factor - y.factor));
}

/*
 * Modal de escolha (unidade ou grade): clique, número 1–9 ou setas + Enter.
 * options: [{ title, sub, right, rightCls }]
 */
function choiceModal({ title, sub, options, footer = '', okLabel = 'Adicionar', start = 0, onPick }) {
  let index = Math.max(0, Math.min(options.length - 1, start));
  openModal(`${modalHead(title, sub)}
    <div class="grades" id="choices">${options.map((o, i) => `<div class="gr ${i === index ? 'on' : ''}" data-choice="${i}">${i < 9 ? `<kbd>${i + 1}</kbd>` : '<kbd></kbd>'}
        <div class="gn"><b>${esc(o.title)}</b>${o.sub ? `<span>${esc(o.sub)}</span>` : ''}</div>${o.right ? `<span class="gs ${o.rightCls || ''}">${esc(o.right)}</span>` : ''}</div>`).join('')}</div>
    <div class="mf"><div class="btn" data-close>Cancelar <kbd>Esc</kbd></div><div class="sp"></div>
      ${footer ? `<span class="mut">${footer}</span>` : ''}
      <div class="btn pri big" id="chok">${okLabel} <kbd>Enter</kbd></div></div>`, { width: 560 });

  const box = $('#choices');
  const pick = (i) => {
    if (!options[i]) return;
    document.removeEventListener('keydown', onKey, true);
    $('#modal').innerHTML = '';
    onPick(i);
    if (!$('#modal').innerHTML) focusSearch();
  };
  const mark = (i) => {
    index = (i + options.length) % options.length;
    box.querySelectorAll('.gr').forEach((el, k) => el.classList.toggle('on', k === index));
    box.querySelector('.gr.on')?.scrollIntoView({ block: 'nearest' });
  };
  box.querySelectorAll('[data-choice]').forEach((el) => el.addEventListener('click', () => pick(Number(el.dataset.choice))));
  $('#chok').addEventListener('click', () => pick(index));
  function onKey(e) {
    if (!box.isConnected) return document.removeEventListener('keydown', onKey, true);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); mark(index + (e.key === 'ArrowDown' ? 1 : -1)); }
    else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); pick(index); }
    else if (/^[1-9]$/.test(e.key) && options[Number(e.key) - 1]) { e.preventDefault(); e.stopPropagation(); pick(Number(e.key) - 1); }
  }
  document.addEventListener('keydown', onKey, true);
}

function showUnitPicker(product, opts) {
  const units = productUnits(product);
  const priceOf = (u) => priceFor(product, customerPriceId(), u.price_id);
  choiceModal({
    title: 'Escolha a unidade',
    sub: `${esc(product.description)} · Cód. ${esc(product.product_code)}${opts.quantity !== 1 ? ` · Qtd ${num(opts.quantity)}` : ''}`,
    options: units.map((u) => ({
      title: u.factor > 1 ? `${u.unit} c/ ${num(u.factor)}` : u.unit,
      sub: [u.standard ? 'Unidade padrão' : '', u.barcode ? `EAN ${u.barcode}` : '', priceOf(u).unit ? `Tabela ${priceTableName(u.price_id)}` : ''].filter(Boolean).join(' · '),
      right: money(priceOf(u).price * u.factor),
    })),
    footer: 'Unidades do cadastro de códigos de barras',
    onPick: (i) => addToCart(product, { ...opts, unit: units[i].unit, factor: units[i].factor, barcode: units[i].barcode || null, unitChosen: true, unitPriceId: units[i].price_id || null }),
  });
}

function showGradePicker(product, opts) {
  const grades = product.grades;
  const hasStock = grades.some((g) => g.stock_qty != null);
  const unitInfo = (opts.factor || 1) > 1 ? ` · ${esc(opts.unit)} c/ ${num(opts.factor)}` : '';
  choiceModal({
    title: 'Escolha a grade',
    sub: `${esc(product.description)} · Cód. ${esc(product.product_code)}${unitInfo}${opts.quantity !== 1 ? ` · Qtd ${num(opts.quantity)}` : ''}`,
    options: grades.map((g) => ({
      title: g.grade || g.description,
      sub: g.description && g.description !== g.grade ? g.description : '',
      right: g.stock_qty == null ? '' : `Estoque ${num(g.stock_qty)}`,
      rightCls: g.stock_qty != null && !(Number(g.stock_qty) > 0) ? 'zero' : '',
    })),
    footer: `${hasStock ? 'Estoque livre nos lotes da grade · ' : ''}${money(priceFor(product).price * (opts.factor || 1))}`,
    onPick: (i) => addToCart(product, { ...opts, grade: grades[i] }),
  });
}

function handleScan(raw) {
  let term = String(raw || '').trim();
  if (!term) return;
  let quantity = 1;
  const mult = term.match(/^(\d+(?:[.,]\d+)?)\s*\*\s*(.+)$/);
  if (mult) {
    quantity = Math.round((Number(mult[1].replace(',', '.')) || 1) * 1000) / 1000 || 1;
    term = mult[2].trim();
  }

  const hit = state.byBarcode.get(term);
  if (hit) return addToCart(hit.product, { quantity, qtyGiven: Boolean(mult), unit: hit.unit, factor: hit.factor, barcode: term, unitPriceId: hit.priceId || undefined });
  const byCode = state.byCode.get(term) || state.byCode.get(term.padStart(8, '0'));
  if (byCode) return addToCart(byCode, { quantity, qtyGiven: Boolean(mult) });

  state.results = searchCatalog(term);
  state.resultIndex = 0;
  state.pendingQty = quantity;
  state.pendingQtyGiven = Boolean(mult);
  if (!state.results.length) toast(`Nenhum produto encontrado para "${term}".`, 'err');
  render();
}

function clearSale() {
  state.cart = [];
  state.selected = -1;
  state.customer = { doc: '', name: '' };
  state.saleDiscount = 0;
  state.discountAuth = null;
  state.saleRef = null;
  state.freight = null;
  state.results = [];
  state.parkedMeta = null;
}

/* ── Fila offline e sincronização ──────────────────────────────────── */
async function persistQueue() {
  await window.pdv.write('queue', state.queue);
}

async function syncQueue() {
  if (!state.token) return;
  flushParkedSync();
  // Já sincronizando: espera terminar e roda de novo (a venda recém-feita pode ter entrado depois)
  if (state.syncing) { await state.syncing; return syncQueue(); }
  let done;
  state.syncing = new Promise((r) => { done = r; });
  try {
    while (state.queue.length) {
      const sale = state.queue[0];
      const res = await api('POST', '/api/pdv/vendas', sale.payload, 70000);
      // Guarda o motivo da última falha: a tela mostra o motivo real, não "sem conexão" para tudo
      state.lastSyncError = res.ok ? null : { status: res.status, offline: Boolean(res.offline), message: apiErrorText(res, 'O ERP não gravou a venda'), tech: apiErrorTech(res) };
      if (res.offline || res.status === 401) break;
      if (!res.ok && res.status >= 500) break;
      const hist = state.history.find((h) => h.pdv_uuid === sale.payload.pdv_uuid);
      if (hist) {
        hist.status = res.ok ? 'SINCRONIZADA' : 'ERRO';
        hist.sale_id = res.data?.sale?.sale_id ?? null;
        hist.error = res.ok ? null : apiErrorText(res, 'O ERP não gravou a venda');
        hist.error_tech = res.ok ? null : apiErrorTech(res);
        hist.stock_status = res.data?.sale?.stock_status ?? null;
        if (res.data?.nfce) hist.nfce = res.data.nfce;
      }
      state.queue.shift();
      await persistQueue();
    }
    if (!state.queue.length) state.lastSync = new Date().toISOString();
    await window.pdv.write('history', state.history.slice(0, 500));
  } finally {
    state.syncing = null;
    done();
    renderHeaderOnly();
  }
}

/* ── Fluxo principal ───────────────────────────────────────────────── */
async function boot() {
  state.config = (await window.pdv.read('config', {})) || {};
  const cached = await window.pdv.read('catalog', null);
  if (cached?.items) { indexCatalog(cached.items); setUnitFractions(cached.unit_fractions); state.catalogAt = cached.at; state.priceTables = cached.price_tables || []; state.defaultPriceId = Number(cached.default_price_id) || 1; }
  state.queue = (await window.pdv.read('queue', [])) || [];
  state.history = (await window.pdv.read('history', [])) || [];
  state.favorites = (await window.pdv.read('favorites', {})) || {};
  state.parked = (await window.pdv.read('parked', [])) || [];
  state.parkedOutbox = (await window.pdv.read('parked-outbox', [])) || [];
  if (!state.config.apiUrl) return showSetup(true);
  renderLogin();
  if (state.config.activationKey) recheckActivation();
}

/* ── Ativação por chave do PDV ─────────────────────────────────────── */
const fmtCnpj = (v) => String(v || '').replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');

/** Dados da empresa e do ERP vindos da ativação, no formato da config do caixa. */
function configFromActivation(data) {
  const c = data.company || {};
  const a = c.address || {};
  const address = [a.street && `${a.street}, ${a.number || 's/n'}`, a.district, a.city && `${a.city}/${a.state}`].filter(Boolean).join(' - ');
  return {
    apiUrl: String(data.pdv?.erpUrl || '').replace(/\/+$/, ''),
    storeName: c.tradeName || c.name || '',
    storeDoc: [`CNPJ ${fmtCnpj(c.cnpj)}`, address].filter(Boolean).join(' · '),
    companyCnpj: c.cnpj || '',
    keyLabel: data.key?.label || '',
    activatedAt: new Date().toISOString(),
  };
}

/** A cada abertura: confere se a chave segue válida e se o ERP mudou. Sem internet, segue como está. */
async function recheckActivation() {
  const r = await window.pdv.activate({ key: state.config.activationKey, fiscalUrl: state.config.fiscalUrl });
  if (r.offline) return;
  if (r.status === 401 || r.status === 403) {
    state.config = { ...state.config, apiUrl: '', activationKey: '' };
    await window.pdv.write('config', state.config);
    toast('A chave deste caixa foi revogada. Informe uma nova chave.', 'err');
    if (!state.user) showSetup(true);
    return;
  }
  if (!r.ok) return;
  const fresh = configFromActivation(r.data);
  if (!fresh.apiUrl) return;
  const { activatedAt, ...changes } = fresh;
  if (Object.entries(changes).some(([k, v]) => state.config[k] !== v)) {
    state.config = { ...state.config, ...changes };
    await window.pdv.write('config', state.config);
  }
}

async function afterLogin() {
  const cachedSession = await window.pdv.read('session', null);
  if (state.token) {
    refreshCatalog().then((ok) => { if (ok) render(); });
    loadServerConfig();
    const res = await api('GET', `/api/pdv/caixa/atual?terminal=${encodeURIComponent(state.config.terminal)}`);
    if (res.ok) {
      state.session = res.data.data.session;
      state.lastClosed = res.data.data.last_closed;
      await window.pdv.write('session', state.session);
    } else {
      state.session = cachedSession;
    }
  } else {
    state.session = cachedSession;
  }
  state.view = 'venda';
  render();
  if (!state.session) showOpenCash();
  syncQueue();
}

// NFC-e ligada no ERP e dados do emitente (guardados para imprimir sem internet)
async function loadServerConfig() {
  const res = await api('GET', '/api/pdv/config');
  if (!res.ok || !res.data?.data) return;
  const nfce = res.data.data.nfce || { enabled: false };
  const features = res.data.data.features || {};
  const cancelMinutes = Number(res.data.data.cancel_minutes) || 30;
  state.config = { ...state.config, nfce, features, cancel_minutes: cancelMinutes };
  await window.pdv.write('config', state.config);
}

const nfceOn = () => Boolean(state.config.nfce?.enabled);
// "Cupom sem valor fiscal": só quando o ERP sabe gravar a venda sem emitir NFC-e
const nonFiscalOn = () => Boolean(state.config.features?.non_fiscal);

/* ── Telas ─────────────────────────────────────────────────────────── */
function render() {
  if (!state.user) return renderLogin();
  const views = { venda: viewSale, produtos: viewProducts, salvas: viewParked, caixa: viewClosing, vendas: viewHistory };
  // A tela é refeita a cada mudança: a tabela de itens fica na posição em que o operador deixou
  const listTop = $('.cartc .rows')?.scrollTop || 0;
  $('#root').innerHTML = shell((views[state.view] || viewSale)());
  if (listTop && $('.cartc .rows')) $('.cartc .rows').scrollTop = listTop;
  bindShell();
  if (state.view === 'venda') bindSale();
  if (state.view === 'produtos') bindProducts();
  if (state.view === 'caixa') bindClosing();
  if (state.view === 'salvas') bindParked();
  focusSearch();
}

function focusSearch() {
  if ($('#modal').innerHTML) return;
  const input = $('#scan');
  if (input) input.focus();
}

function shell(inner) {
  const nav = [
    ['venda', 'cart', 'Venda'],
    ['produtos', 'package', 'Produtos'],
    ['salvas', 'save', 'Salvas'],
    ['caixa', 'wallet', 'Caixa'],
    ['vendas', 'receipt', 'Vendas'],
  ];
  const titles = {
    venda: ['Frente de Caixa', `${esc(state.config.storeName || 'Loja')} · ${esc(state.config.terminal)}`],
    produtos: ['Produtos', `${num(state.catalog.length)} no catálogo · atualizado ${hhmm(state.catalogAt)}`],
    caixa: ['Fechamento de caixa', state.session ? `${esc(state.session.terminal)} · aberto às ${hhmm(state.session.opened_at)} por ${esc(state.session.operator_name)}` : 'Nenhum caixa aberto'],
    salvas: ['Vendas salvas', `${state.parked.length} venda(s) aguardando para concluir e emitir a NFC-e`],
    vendas: ['Vendas deste caixa', `${state.history.filter((h) => h.session_id === state.session?.session_id).length} vendas`],
  };
  const [title, sub] = titles[state.view] || titles.venda;
  return `<div class="app">
    <aside class="sb"><div class="sb-logo">${logo(40)}</div><nav>
      ${nav.map(([k, i, l]) => `<div class="nv ${state.view === k ? 'on' : ''}" data-nav="${k}">${icon(i, 20)}<span>${l}</span>${k === 'salvas' && state.parked.length ? `<em class="nb">${state.parked.length}</em>` : ''}</div>`).join('')}
    </nav><div class="sb-bot">
      <div class="nv" data-act="settings">${icon('settings', 20)}<span>Ajustes</span></div>
      <div class="nv" data-act="logout">${icon('logout', 20)}<span>Sair</span></div>
    </div></aside>
    <div class="cnt">
      <header class="hd"><div class="ttl"><b>${title}</b><span>${sub}</span></div>
        ${state.view === 'venda' ? searchBox() : '<div style="flex:1"></div>'}
        <div class="st" id="status">${statusChips()}</div>
        <div class="op"><div class="av">${esc(initials(state.user.full_name))}</div><div><b>${esc(state.user.full_name)}</b><span>${esc(state.user.role || 'operador')} · ${esc(state.config.terminal)}</span></div></div>
      </header>
      ${inner}
      ${keysBar()}
    </div></div>`;
}

function statusChips() {
  const pending = state.queue.length;
  return `<span class="chip ${state.online ? 'ok' : 'off'}"><i></i>${state.online ? 'ERP online' : 'Sem internet'}</span>
    <span class="chip ${state.config.printer ? 'ok' : 'warn'}" data-act="print-settings" style="cursor:pointer" title="Ajustes de impressão">${icon('printer', 14)}${state.config.printer ? 'Impressora' : 'Sem impressora'}</span>
    <span class="chip ${nfceOn() ? 'ok' : 'warn'}" title="${nfceOn() ? 'As vendas saem com NFC-e (modelo 65)' : 'O ERP não está com a emissão de NFC-e ligada: as vendas saem com cupom não fiscal'}">${icon('cloud', 14)}${nfceOn() ? `NFC-e ativa${state.config.nfce?.issuer?.environment ? ` · ${state.config.nfce.issuer.environment === 'producao' ? 'Produção' : 'Homologação'}` : ''}` : 'NFC-e desligada'}</span>
    <span class="chip ${pending ? 'warn' : 'ok'}">${icon('cloud', 14)}${pending ? `${pending} venda(s) na fila` : `Sincronizado ${hhmm(state.lastSync)}`}</span>`;
}

function renderHeaderOnly() {
  const el = $('#status');
  if (el) {
    el.innerHTML = statusChips();
    el.querySelectorAll('[data-act]').forEach((c) => c.addEventListener('click', () => action(c.dataset.act)));
  }
  const fila = $('#fila');
  if (fila) fila.textContent = String(state.queue.length);
}

function keysBar() {
  const k = [['F2', 'Buscar'], ['F3', 'Quantidade'], ['F4', 'Desconto'], ...(priceChangeOn() ? [['M', 'Preço']] : []), ['F5', 'Cliente/CPF'], ['F6', 'Sangria'], ['F7', 'Suprimento'], ['F8', 'Frete'], ['F9', 'Salvar venda'], ['Del', 'Remover item'], ['F10', 'Finalizar'], ['Esc', 'Cancelar']];
  return `<footer class="kb${priceChangeOn() ? ' tight' : ''}">${k.map(([a, b]) => `<span><kbd>${a}</kbd>${b}</span>`).join('')}<span class="sp"></span>
    <span class="ver">Consart Starter v${esc(state.version || '1.0')} · Fila: <b id="fila">${state.queue.length}</b></span></footer>`;
}

function searchBox() {
  const results = state.results.length ? `<div class="results">${state.results.map((p, i) => `
      <div class="res ${i === state.resultIndex ? 'on' : ''}" data-res="${i}">${thumb(p)}
        <div class="pd"><b>${esc(p.description)}</b><span>Cód. ${esc(p.product_code)}${p.barcodes?.[0] ? ` · EAN ${esc(p.barcodes[0].barcode)}` : ''}</span></div>
        <span class="stk">${p.grades?.length ? `${p.grades.length} grade${p.grades.length > 1 ? 's' : ''}<br>` : ''}Estoque ${num(p.stock_qty)}</span><span class="pr">${money(priceFor(p).price)}</span></div>`).join('')}</div>` : '';
  return `<div class="srch">${icon('scan', 22, '#16a34a')}<input id="scan" autocomplete="off" placeholder="Bipe o código de barras ou busque por nome, código ou EAN (3*código = quantidade 3; 0,350*código = 350 g)"><span class="kc">F2</span>${results}</div>`;
}

function viewSale() {
  const t = cartTotals();
  const favCodes = Object.entries(state.favorites).sort((a, b) => b[1] - a[1]).map(([c]) => c).filter((c) => state.byCode.has(c));
  const fallback = state.catalog.filter((p) => p.image_url && Number(p.sale_price) > 0).slice(0, 6).map((p) => p.product_code);
  const favs = [...new Set([...favCodes, ...fallback])].slice(0, 6).map((c) => state.byCode.get(c));

  const canPrice = priceChangeOn();
  const rows = state.cart.map((it, i) => `
    <div class="row ${i === state.selected ? 'sel' : ''}" data-row="${i}"><span class="n">${i + 1}</span>${thumb(it)}
      <div class="pd"><b>${esc(it.description)}${it.grade_name ? ` <em class="gtag">${esc(it.grade_name)}</em>` : ''}</b><span>Cód. ${esc(it.product_code)}${it.barcode ? ` · EAN ${esc(it.barcode)}` : ''}${it.unit_factor > 1 ? ` · ${esc(it.unit)} c/ ${num(it.unit_factor)}` : ''}${it.price_id ? ` · <em class="ptag">${icon('tag', 11)} ${esc(priceTableName(it.price_id))}${it.unit_price_id && Number(it.unit_price_id) === Number(it.price_id) ? ' (da unidade)' : ''}</em>` : (customerPriceId() && !(state.parkedMeta && it.added_at < state.parkedMeta.reopened_at) ? ' · <em class="ptag off">Preço padrão (fora da tabela)</em>' : '')}${it.price_from != null ? ` · <em class="ptag">${icon('tag', 11)} Preço alterado · ${esc(it.price_by || '')}</em>` : ''}${state.parkedMeta && it.added_at ? ` · <em class="addt ${it.added_at < state.parkedMeta.reopened_at ? '' : 'new'}">${icon('clock', 11)} ${it.added_at < state.parkedMeta.reopened_at ? `Incluído ${when(it.added_at)}` : `Novo · ${hhmm(it.added_at)}`}</em>` : ''}</span></div>
      <div class="qty"><i data-dec="${i}">${icon('minus', 14)}</i><b>${qtyText(it)}</b><i data-inc="${i}">${icon('plus', 14)}</i></div>
      <span class="un${canPrice ? ' ed' : ''}" ${canPrice ? `data-price="${i}" title="Alterar preço (duplo clique, ou selecione o item e aperte M)"` : ''}><u>${money(it.unit_price)}</u>${it.price_from != null ? `<s>${money(it.price_from)}</s>` : ''}</span>
      ${it.discount ? `<span class="dsc">− ${money(it.discount)}</span>` : '<span class="mut">—</span>'}
      <b class="tt">${money(lineGross(it) - it.discount)}</b>
      <span class="rm" data-rm="${i}">${icon('trash', 16)}</span></div>`).join('');

  return `<main class="mn"><div class="lc">
    ${favs.length ? `<div class="sec"><div class="sh"><b>Atalhos rápidos</b><span class="mut">Mais vendidos neste caixa</span></div>
      <div class="favs">${favs.map((p) => `<div class="fav" data-fav="${esc(p.product_code)}">${thumb(p, 'fi')}<div class="fn">${esc(p.description)}</div><div class="fp">${money(priceFor(p).price)}</div></div>`).join('')}</div></div>` : ''}
    <div class="sec cartc"><div class="sh"><b>Itens da venda</b><span class="badge">${state.cart.length} produtos · ${num(t.units)} un.</span>${state.parkedMeta ? `<span class="pkm">${icon('save', 13)} Venda salva <b>${esc(state.parkedMeta.label)}</b> · criada em ${when(state.parkedMeta.created_at)}</span>` : ''}<span class="sp"></span>
      <span class="mut">${state.session ? `Caixa nº ${state.session.session_id} · aberto ${hhmm(state.session.opened_at)}` : 'Caixa fechado'}</span></div>
      <div class="thd"><span class="n">#</span><span style="width:48px"></span><span style="flex:1">Produto</span><span style="width:112px;text-align:center">Qtd</span><span class="un">Unitário</span><span style="width:90px;text-align:right">Desconto</span><span class="tt">Total</span><span class="rm"></span></div>
      <div class="rows">${rows || `<div class="empty">${icon('scan', 40, '#cbd5e1', 1.5)}<b>Pronto para vender</b>Bipe um produto ou digite o nome na busca.</div>`}</div></div>
  </div>
  <div class="rc">
    <div class="cust" data-act="customer">${icon('user', 18, '#16a34a')}<div><b>${esc(state.customer.name || 'Consumidor final')}</b><span>${state.customer.doc ? `CPF/CNPJ na nota: ${esc(state.customer.doc)}` : 'Sem CPF na nota'}</span>${customerPriceId() ? `<span class="ctab">${icon('tag', 12, '#15803d')} Tabela de preço: <b>${esc(priceTableName(customerPriceId()))}</b></span>` : ''}</div><span class="kc">F5</span></div>
    <div class="sum"><div><span>Subtotal (${num(t.units)} itens)</span><b>${money(t.subtotal)}</b></div><div><span>Descontos</span><b class="${t.discountTotal ? 'dsc' : ''}">${t.discountTotal ? '− ' : ''}${money(t.discountTotal)}</b></div>${t.freight ? `<div class="frt" data-act="freight" title="Alterar frete (F8)"><span>${icon('truck', 14)} Frete · entrega a domicílio</span><b>+ ${money(t.freight)}</b></div>` : ''}</div>
    ${state.freight ? `<div class="dlv" data-act="freight">${icon('pin', 15, '#2563eb')}<div><b>Entregar em</b><span>${esc(deliveryLine(state.freight.delivery))}</span></div><span class="kc">F8</span></div>` : ''}
    <div class="total"><span>TOTAL A PAGAR</span><b>${money(t.total)}</b><small>${state.cart.length ? `${state.cart.length} produto(s)` : 'Nenhum item'}</small></div>
    <div class="pays">${PAYMENT_METHODS.slice(0, 4).map((m, i) => `<div class="pay" data-pay="${m.code}">${icon(m.icon, 22)}<b>${m.short}</b><kbd>${i + 1}</kbd></div>`).join('')}</div>
    <div class="fin ${state.cart.length ? '' : 'disabled'}" data-act="finish">Finalizar venda <kbd>F10</kbd></div>
    <div class="park ${state.cart.length ? '' : 'disabled'}" data-act="park">${icon('save', 16)}Salvar venda para concluir depois<kbd>F9</kbd></div>
    <div class="acts"><span data-act="discount">${icon('tag', 15)}Desconto</span><span data-act="freight">${icon('truck', 15)}Frete</span><span data-act="remove">${icon('del', 15)}Remover item</span><span class="red" data-act="cancel">${icon('x', 15)}Cancelar venda</span></div>
  </div></main>`;
}

function viewProducts() {
  const term = state.productTerm || '';
  const list = term ? searchCatalog(term) : state.catalog.slice(0, 30);
  return `<main class="fx"><div class="sec fill"><div class="sh"><div class="in" style="flex:1;height:38px">${icon('search', 18, '#64748b')}<input id="ptxt" value="${esc(term)}" placeholder="Buscar produto por nome ou código"></div>
    <div class="btn" data-act="reload-catalog">${icon('cloud', 16)} Atualizar catálogo</div></div>
    <div class="scroll"><table class="tbl"><thead><tr><th></th><th>Código</th><th>Produto</th><th>Códigos de barras</th><th class="r">Estoque</th><th class="r">Preço</th><th></th></tr></thead><tbody>
    ${list.map((p) => `<tr><td style="width:56px">${thumb(p)}</td><td>${esc(p.product_code)}</td><td><b>${esc(p.description)}</b></td>
      <td class="mut">${(p.barcodes || []).map((b) => `${esc(b.barcode)}${Number(b.factor) > 1 ? ` (${esc(b.unit)} ${num(b.factor)})` : ''}`).join('<br>')}</td>
      <td class="r">${num(p.stock_qty)}</td><td class="r"><b>${money(p.sale_price)}</b></td>
      <td class="r"><span class="btn" data-addp="${esc(p.product_code)}">${icon('plus', 14)} Vender</span></td></tr>`).join('')}
    </tbody></table></div></div></main>`;
}

/* Motivo curto embaixo da etiqueta vermelha: a 1ª frase (o motivo completo abre no clique) */
const shortReason = (m) => {
  const t = String(m || '').split('\n')[0].trim();
  return t.length > 90 ? `${t.slice(0, 88)}…` : t;
};

const historyList = () => state.history.filter((h) => !state.session || h.session_id === state.session.session_id);

function viewHistory() {
  const list = historyList();
  if (state.histSel != null && state.histSel >= list.length) state.histSel = list.length ? list.length - 1 : null;
  const pill = (h) => (h.status === 'SINCRONIZADA' ? '<span class="pill g">No ERP</span>' : h.status === 'ERRO' ? `<span class="pill r pclk" data-errinfo="${esc(h.pdv_uuid)}" data-kind="erp" title="Clique para ver o motivo">Erro&nbsp;ⓘ</span>` : '<span class="pill y">Na fila</span>');
  const nfcePill = (h) => {
    if (h.non_fiscal) return `${isCanceled(h) ? saleStatusPills(h) : `<span class="pill y" title="Concluída com cupom sem valor fiscal: não emite NFC-e">Sem valor fiscal</span>${saleStatusPills(h)}`}`;
    if (isCanceled(h)) return saleStatusPills(h);
    if (!nfceOn()) return '';
    const st = h.nfce?.status;
    if (st === 'AUTORIZADA') return `<span class="pill g" title="Chave ${esc(h.nfce.key)}">NFC-e ${esc(h.nfce.number)}</span>${saleStatusPills(h)}`;
    if (st === 'REJEITADA' || st === 'ERRO' || st === 'DENEGADA') return `<span class="pill r pclk" data-errinfo="${esc(h.pdv_uuid)}" data-kind="nfce" title="Clique para ver o motivo">NFC-e ${st === 'ERRO' ? 'com erro' : st.toLowerCase()} ⓘ</span><div class="emot">${esc(shortReason(h.nfce.message))}</div>`;
    if (h.status !== 'SINCRONIZADA') return '<span class="pill y">NFC-e após sincronizar</span>';
    return h.nfce?.message
      ? `<span class="pill y pclk" data-errinfo="${esc(h.pdv_uuid)}" data-kind="nfce" title="Clique para ver o motivo">NFC-e pendente ⓘ</span>`
      : '<span class="pill y">NFC-e pendente</span>';
  };
  // Série, número e ambiente da NFC-e (o ambiente vem da nota ou, antes da 1ª tentativa, do emitente)
  const nfceInfo = (h) => {
    if (!nfceOn() || h.non_fiscal) return '';
    const n = h.nfce || {};
    const env = n.environment || state.config.nfce?.issuer?.environment;
    const parts = [];
    if (n.series != null) parts.push(`Série ${esc(String(n.series).padStart(3, '0'))}`);
    if (n.number != null) parts.push(`Nº ${esc(String(n.number).padStart(9, '0'))}`);
    if (env) parts.push(env === 'producao' ? '<b class="envp">Produção</b>' : '<b class="envh">Homologação</b>');
    return parts.length ? `<div class="nfi">${parts.join(' · ')}</div>` : '';
  };
  const RETRANSMIT = ['REJEITADA', 'ERRO', 'DENEGADA', 'PROCESSANDO'];
  const nfceBtn = (h) => {
    if (!nfceOn() || h.non_fiscal || isCanceled(h) || h.status !== 'SINCRONIZADA' || h.nfce?.status === 'AUTORIZADA' || h.nfce?.status === 'CANCELADA') return '';
    const again = RETRANSMIT.includes(h.nfce?.status) || h.nfce?.number != null;
    return `<span class="btn${again ? ' warn' : ''}" data-nfce="${esc(h.pdv_uuid)}">${icon('cloud', 14)} ${again ? 'Retransmitir' : 'Emitir NFC-e'}</span> `;
  };
  return `<main class="fx"><div class="sec fill"><div class="sh"><b>Vendas</b>${cancelOn() || returnsOn() ? '<span class="mut">↑ ↓ escolhe a venda · Enter abre as opções</span>' : ''}<span class="sp"></span><div class="btn" data-act="sync">${icon('cloud', 16)} Sincronizar agora</div></div>
    <div class="scroll"><table class="tbl"><thead><tr><th>Nº</th><th>Hora</th><th>Cliente</th><th>Itens</th><th>Pagamento</th><th class="r">Total</th><th>ERP</th><th>${nfceOn() ? 'NFC-e' : ''}</th><th></th></tr></thead><tbody>
    ${list.map((h, i) => `<tr data-hrow="${i}" class="${state.histSel === i ? 'sel' : ''}"><td>${esc(h.number)}${h.sale_id ? ` <span class="mut">(#${esc(h.sale_id)})</span>` : ''}</td><td>${hhmm(h.sold_at)}</td><td>${esc(h.customer_doc || 'Consumidor final')}</td><td>${h.items.length}</td>
      <td>${h.payments.map((p) => esc(p.label)).join(', ')}</td><td class="r"><b>${isCanceled(h) ? `<s class="mut">${money(h.total)}</s>` : money(h.total)}</b></td><td>${pill(h)}${h.stock_status === 'PARCIAL' ? ' <span class="pill y" title="Parte dos itens sem lote com saldo">Estoque parcial</span>' : ''}${h.stock_status === 'HOMOLOGACAO' ? ' <span class="pill y" title="NFC-e em homologação: a venda não baixou estoque">Sem baixa de estoque</span>' : ''}</td>
      <td>${nfcePill(h)}${nfceInfo(h)}${cancelTimer(h)}</td>
      <td class="r" style="white-space:nowrap">${nfceBtn(h)}${cancelOn() || returnsOn() ? saleActionButtons(h) : `<span class="btn" data-reprint="${esc(h.pdv_uuid)}">${icon('printer', 14)} Reimprimir</span>`}</td></tr>`).join('') || '<tr><td colspan="9" class="mut">Nenhuma venda neste caixa.</td></tr>'}
    </tbody></table></div></div></main>`;
}

// Vendas salvas: itens guardados neste PC para concluir (pagamento + NFC-e) depois.
// A mesma venda pode ser aberta e salva de novo várias vezes no mês: cada item guarda
// a data/hora em que entrou (added_at) e a venda guarda quando foi criada e cada vez que foi salva.
const parkedTotal = (p) => round2(p.cart.reduce((s, it) => s + lineGross(it) - (it.discount || 0), 0) - (p.saleDiscount || 0) + (Number(p.freight) || 0));

/* Itens agrupados pelo momento em que foram incluídos (mesmo minuto = mesma inclusão), mais antigos primeiro. */
function parkedBatches(p) {
  const groups = new Map();
  for (const it of p.cart) {
    const at = it.added_at || p.created_at || p.saved_at;
    const key = String(at || '').slice(0, 16);
    if (!groups.has(key)) groups.set(key, { at, items: [] });
    groups.get(key).items.push(it);
  }
  return [...groups.values()].sort((a, b) => String(a.at).localeCompare(String(b.at)));
}

function parkedDetail(p) {
  return parkedBatches(p).map((g) => `<div class="pkb"><div class="pkh">${icon('clock', 13)} <b>${when(g.at)}</b><span class="mut">${g.items.length} produto(s) · ${money(g.items.reduce((s, it) => s + lineGross(it) - (it.discount || 0), 0))}</span></div>
    ${g.items.map((it) => `<div class="pki"><span>${qtyText(it)} ${esc(it.unit)}</span><span class="pkd">${esc(it.description)}${it.grade_name ? ` <em class="gtag">${esc(it.grade_name)}</em>` : ''}</span><span class="mut">Cód. ${esc(it.product_code)}</span><b>${money(lineGross(it) - (it.discount || 0))}</b></div>`).join('')}</div>`).join('');
}

function viewParked() {
  const list = state.parked;
  return `<main class="fx"><div class="sec fill"><div class="sh"><b>Vendas salvas</b><span class="mut">Abra a venda, receba o pagamento e a NFC-e é emitida ao concluir</span><span class="sp"></span>
      <div class="btn" data-nav="venda">${icon('cart', 16)} Voltar à venda</div></div>
    <div class="scroll"><table class="tbl"><thead><tr><th>Criada em</th><th>Última atualização</th><th>Identificação</th><th>Cliente</th><th>Itens</th><th>Cliente confirmou</th><th>Operador</th><th class="r">Total</th><th></th></tr></thead><tbody>
    ${list.map((p) => {
      const saves = (p.saves || []).length || 1;
      const open = state.parkedOpen === p.id;
      return `<tr><td style="white-space:nowrap">${when(p.created_at || p.saved_at)}</td>
      <td style="white-space:nowrap">${when(p.saved_at)}${saves > 1 ? `<div class="mut" style="font-size:11px">Salva ${saves} vezes</div>` : ''}</td>
      <td><b>${esc(p.label || '—')}</b>${p.notes ? `<div class="mut" style="font-size:11px">${esc(p.notes)}</div>` : ''}</td>
      <td>${esc(p.customer?.name || '')}${p.customer?.doc ? `<div class="mut" style="font-size:11px">CPF/CNPJ ${esc(fmtDoc(p.customer.doc))}</div>` : (p.customer?.name ? '' : 'Consumidor final')}</td>
      <td>${p.cart.length} produto(s) · ${num(countUnits(p.cart))} un.<div><span class="lnk" data-pkopen="${esc(p.id)}">${open ? 'Ocultar itens' : 'Ver itens e datas'}</span></div></td>
      <td style="white-space:nowrap">${linkCell(p)}</td>
      <td>${esc(p.operator_name || '')}</td>
      <td class="r"><b>${money(parkedTotal(p))}</b></td>
      <td class="r" style="white-space:nowrap"><span class="btn pri" data-resume="${esc(p.id)}" title="Abrir a venda para incluir produtos ou concluir">${icon('cart', 14, '#fff')} Abrir</span> <span class="btn" data-pkshare="${esc(p.id)}" title="Enviar link para o cliente confirmar">${icon('qr', 14)} Link</span> <span class="btn" data-pkprint="${esc(p.id)}" title="Reimprimir comprovante">${icon('printer', 14)}</span> <span class="btn" data-drop="${esc(p.id)}" title="Excluir venda salva">${icon('trash', 14)}</span></td></tr>
      ${open ? `<tr class="pkx"><td colspan="9">${parkedDetail(p)}</td></tr>` : ''}`;
    }).join('')
      || `<tr><td colspan="9"><div class="empty">${icon('save', 40, '#cbd5e1', 1.5)}<b>Nenhuma venda salva</b>Na tela de venda, use <kbd>F9</kbd> ou "Salvar venda para concluir depois".</div></td></tr>`}
    </tbody></table></div></div></main>`;
}

async function persistParked() {
  await window.pdv.write('parked', state.parked);
}

/* ── Salvar venda: identificação livre ou cliente do ERP ───────────── */
const customersOn = () => state.config.features?.customers !== false;

function customerLine(c) {
  return [c.trade_name && c.trade_name !== c.name ? c.trade_name : '', c.doc ? `CPF/CNPJ ${fmtDoc(c.doc)}` : '', c.phone, c.city, c.id ? `Cód. ${c.id}` : '',
    priceTablesOn() && c.price_id ? `Tabela ${c.price_table_name || priceTableName(c.price_id)}` : '']
    .filter(Boolean).map(esc).join(' · ');
}

function showParkSale() {
  if (!state.cart.length) return toast('Adicione itens antes de salvar a venda.');
  const t = cartTotals();
  const meta = state.parkedMeta;
  let picked = state.customer.id ? { ...state.customer } : null;
  let found = [];
  let hi = -1;
  let seq = 0;
  let timer;

  const label0 = meta?.label || state.customer.name || '';
  simpleForm({
    title: meta ? 'Atualizar venda salva' : 'Salvar venda',
    sub: meta
      ? `${esc(meta.label)} · criada em ${when(meta.created_at)} · ${state.cart.length} produto(s) · ${money(t.total)}`
      : `${state.cart.length} produto(s) · ${money(t.total)} · fica salva neste caixa para concluir e emitir a NFC-e depois`,
    fields: `<label>Identificação ou cliente</label>
      <div class="csr"><div class="in">${icon('search', 16, '#64748b')}<input name="label" id="plabel" autocomplete="off" spellcheck="false" value="${esc(label0)}" placeholder="Busque o cliente (nome, CPF/CNPJ, código) ou digite placa, nº do pedido"></div>
      <div class="results" id="cres" hidden></div></div>
      <div id="cpick"></div><div class="hint" id="chint"></div>
      <label>Observação (opcional)</label><div class="in"><input name="notes" value="${esc(meta?.notes || '')}" placeholder="Ex.: volta para pagar às 15h"></div>`,
    okLabel: meta ? 'Salvar alterações' : 'Salvar venda',
    onOk: async ({ label, notes }) => {
      const text = String(label || '').trim().toUpperCase();
      const saved = await parkCurrentSale(text, String(notes || '').trim(), picked);
      closeModal();
      render();
      toast(meta ? 'Venda salva atualizada. Imprimindo o comprovante…' : 'Venda salva. Imprimindo o comprovante…', 'ok');
      printParked(saved);
      // Link para o cliente conferir e confirmar os produtos retirados
      const r = await createParkedLink(saved);
      if (r.error) toast(`Venda salva. ${r.error}`, 'err');
      else showShareModal(r.rec, r.link);
      return null;
    },
  });

  const input = $('#plabel');
  const box = $('#cres');
  const hint = (msg) => { $('#chint').innerHTML = msg || ''; };
  const drawPick = () => {
    $('#cpick').innerHTML = picked
      ? `<div class="cpk">${icon('user', 16, '#16a34a')}<div><b>${esc(picked.name)}</b><span>${customerLine(picked) || 'Cliente do ERP'}</span></div><span class="cls" id="cunpick" title="Desvincular cliente">${icon('x', 16)}</span></div>`
      : '';
    $('#cunpick')?.addEventListener('click', () => { picked = null; drawPick(); input.focus(); });
  };
  const close = () => { box.hidden = true; box.innerHTML = ''; found = []; hi = -1; };
  const drawList = () => {
    box.hidden = !found.length;
    box.innerHTML = found.map((c, i) => `<div class="res ${i === hi ? 'on' : ''}" data-ci="${i}">${icon('user', 18, '#64748b')}<div class="pd" style="flex:1"><b>${esc(c.name)}</b><div class="mut" style="font-size:11.5px">${customerLine(c)}</div></div></div>`).join('');
    box.querySelectorAll('[data-ci]').forEach((el) => el.addEventListener('mousedown', (e) => { e.preventDefault(); choose(Number(el.dataset.ci)); }));
  };
  const choose = (i) => {
    const c = found[i];
    if (!c) return;
    const doc = String(c.doc || '').replace(/\D/g, '');
    picked = {
      id: c.id, name: String(c.name || '').toUpperCase(), doc: doc.length === 11 || doc.length === 14 ? doc : '', trade_name: c.trade_name, phone: c.phone, city: c.city,
      // Endereço do cadastro: preenche a entrega a domicílio (F8 Frete)
      zip: c.zip || '', street: c.street || '', number: c.number || '', complement: c.complement || '', district: c.district || '', state: c.state || '',
      // Tabela de preço do cadastro do cliente
      price_id: c.price_id || null, price_table_name: c.price_table_name || null,
    };
    input.value = picked.name;
    close();
    drawPick();
    hint('');
  };
  const search = async () => {
    const term = input.value.trim();
    if (term.length < 2 || !customersOn()) { close(); return; }
    const mine = ++seq;
    hint('Buscando clientes no ERP…');
    const res = await api('GET', `/api/pdv/clientes?q=${encodeURIComponent(term)}&limit=15`, undefined, 8000);
    if (mine !== seq || !document.body.contains(input)) return;
    if (res.offline) { close(); return hint('Sem conexão com o ERP: a busca de clientes não está disponível. O texto digitado fica como identificação.'); }
    if (!res.ok) {
      close();
      return hint(res.status === 404 || res.status === 501
        ? 'O ERP desta loja ainda não tem a busca de clientes. O texto digitado fica como identificação.'
        : esc(apiErrorText(res, 'Não foi possível buscar clientes')));
    }
    found = Array.isArray(res.data?.data) ? res.data.data : [];
    hi = found.length ? 0 : -1;
    drawList();
    hint(found.length ? '↑ ↓ para escolher, Enter para vincular o cliente' : 'Nenhum cliente encontrado. O texto digitado fica como identificação.');
  };

  drawPick();
  if (!customersOn()) hint('O ERP desta loja ainda não tem a busca de clientes. Digite a identificação.');
  input.addEventListener('input', () => {
    if (picked && input.value.trim().toUpperCase() !== picked.name) { picked = null; drawPick(); }
    clearTimeout(timer);
    timer = setTimeout(search, 300);
  });
  input.addEventListener('keydown', (e) => {
    if (box.hidden) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      hi = (hi + (e.key === 'ArrowDown' ? 1 : -1) + found.length) % found.length;
      drawList();
    } else if (e.key === 'Enter' && hi >= 0) {
      e.preventDefault();
      choose(hi);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  });
  input.addEventListener('blur', () => setTimeout(close, 150));
  return null;
}

async function parkCurrentSale(label, notes, customer) {
  const now = new Date().toISOString();
  const meta = state.parkedMeta;
  const before = meta?.reopened_at;
  const added = state.cart.filter((it) => !before || !it.added_at || it.added_at >= before).length;
  const cust = customer
    ? { ...customer, doc: customer.doc || '', phone: customer.phone || null, trade_name: customer.trade_name || null, city: customer.city || null }
    : { ...state.customer };
  // Cliente escolhido ao salvar: a venda passa a usar a tabela de preço dele
  if (customer) {
    const prevPriceId = customerPriceId();
    state.customer = { ...state.customer, ...cust };
    customerPricesChanged(prevPriceId);
  }
  const record = {
    id: meta?.id || crypto.randomUUID(),
    created_at: meta?.created_at || now,
    saved_at: now,
    saves: [...(meta?.saves || []), { at: now, items_added: added, operator_name: state.user?.full_name || '' }],
    operator_name: meta?.operator_name || state.user?.full_name || '',
    terminal: state.config.terminal,
    label: label || meta?.label || (customer?.name) || `VENDA ${hhmm(new Date())}`,
    notes,
    customer: cust,
    saleDiscount: state.saleDiscount,
    ...(state.discountAuth ? { discountAuth: state.discountAuth } : {}),
    ...(state.saleRef ? { saleRef: state.saleRef } : {}),
    ...(state.freight ? { freight: state.freight.value, delivery: state.freight.delivery } : {}),
    cart: state.cart.map((it) => ({ ...it, added_at: it.added_at || now })),
    links: meta?.links || [],
  };
  state.parked.unshift(record);
  await persistParked();
  clearSale();
  queueParkedSync(record.id, 'ABERTA', record);
  return record;
}

/* ── Vendas salvas no ERP (tela "Controle do PDV") ─────────────────── */
// Cada vez que a venda é salva, concluída ou excluída, a versão atual vai para o ERP.
// Sem internet fica numa fila no PC (parked-outbox) e segue na próxima sincronização.
function queueParkedSync(id, status, parked = null, saleUuid = null) {
  state.parkedOutbox = [...(state.parkedOutbox || []).filter((o) => o.id !== id), { id, status, parked, sale_uuid: saleUuid, at: new Date().toISOString() }];
  window.pdv.write('parked-outbox', state.parkedOutbox);
  flushParkedSync();
}

async function flushParkedSync() {
  if (!state.token || state.flushingParked) return;
  state.flushingParked = true;
  try {
    while ((state.parkedOutbox || []).length) {
      const op = state.parkedOutbox[0];
      const res = await api('PUT', `/api/pdv/vendas-salvas/${encodeURIComponent(op.id)}`, { parked: op.parked, status: op.status, sale_uuid: op.sale_uuid }, 15000);
      // Sem conexão, ERP fora ou ERP antigo (404): tenta de novo na próxima sincronização
      if (res.offline || res.status === 401 || res.status === 404 || res.status >= 500) break;
      state.parkedOutbox.shift();
      await window.pdv.write('parked-outbox', state.parkedOutbox);
      const local = op.status === 'ABERTA' && state.parked.find((x) => x.id === op.id);
      if (local && local.saved_at === op.parked?.saved_at) { local.erp_synced = local.saved_at; await persistParked(); }
    }
    // Vendas salvas antes desta versão (nunca enviadas): manda uma vez
    if (!(state.parkedOutbox || []).length) {
      const missing = state.parked.filter((p) => p.erp_synced !== p.saved_at);
      for (const p of missing) {
        const res = await api('PUT', `/api/pdv/vendas-salvas/${encodeURIComponent(p.id)}`, { parked: p, status: 'ABERTA' }, 15000);
        if (!res.ok) break;
        p.erp_synced = p.saved_at;
      }
      if (missing.some((p) => p.erp_synced === p.saved_at)) await persistParked();
    }
  } finally {
    state.flushingParked = false;
  }
}

/* Comprovante de venda salva: sai sempre que a venda é salva (e pelo botão Reimprimir em Salvas) */
async function printParked(p) {
  if (!p) return;
  const res = await printDoc(buildParkedReceiptHtml(p, state.config));
  if (!res?.ok && res?.reason && res.reason !== 'cancelled') toast(`Não foi possível imprimir o comprovante: ${res.reason}`, 'err');
}

async function resumeParked(id) {
  const idx = state.parked.findIndex((p) => p.id === id);
  if (idx < 0) return;
  const p = state.parked[idx];
  let msg = `Venda "${p.label}" aberta. Finalize (F10) para emitir a NFC-e ou salve de novo (F9).`;
  // Havia itens na tela: guarda a venda atual em vez de perder
  if (state.cart.length) {
    await parkCurrentSale('', state.parkedMeta?.notes || 'Salva automaticamente ao abrir outra venda');
    msg = `Venda "${p.label}" aberta. A venda que estava na tela foi salva.`;
  }
  state.parked = state.parked.filter((x) => x.id !== id);
  await persistParked();
  const createdAt = p.created_at || p.saved_at;
  // Vendas salvas antes desta versão não têm data por item: usa a data em que foram salvas
  state.cart = p.cart.map((it) => ({ ...it, added_at: it.added_at || p.saved_at || createdAt }));
  state.customer = { doc: '', name: '', ...p.customer };
  state.saleDiscount = Number(p.saleDiscount) || 0;
  state.discountAuth = p.discountAuth || null;
  state.saleRef = p.saleRef || null;
  state.freight = Number(p.freight) > 0 && p.delivery ? { value: Number(p.freight), delivery: p.delivery } : null;
  state.parkedMeta = {
    id: p.id,
    created_at: createdAt,
    label: p.label,
    notes: p.notes || '',
    operator_name: p.operator_name,
    saves: p.saves || [{ at: p.saved_at, items_added: p.cart.length, operator_name: p.operator_name || '' }],
    links: p.links || [],
    reopened_at: new Date().toISOString(),
  };
  state.selected = state.cart.length - 1;
  state.view = 'venda';
  render();
  toast(msg, 'ok');
}

/* ── Link do comprovante: o cliente confere e confirma pelo celular ── */
// Venda salva = produtos retirados na conta; a NFC-e sai só no fechamento do mês.
// O comprovante fica no ERP da loja (GET /api/pdv/r/:código) e o caixa guarda os links em p.links.
const linkOf = (p) => (p?.links || []).filter((l) => l.saved_at === p.saved_at).pop() || null;
const lastConfirmed = (p) => (p?.links || []).filter((l) => l.confirmed_at).pop() || null;

function waPhone(phone) {
  let d = String(phone || '').replace(/\D/g, '');
  if (d.length === 10 || d.length === 11) d = `55${d}`;
  return d.length >= 12 ? d : '';
}

async function createParkedLink(p) {
  if (!state.token) return { error: 'Entre no ERP (online) para gerar o link.' };
  const res = await api('POST', '/api/pdv/vendas-salvas/comprovantes', { parked: p, store_name: state.config.storeName || '' }, 15000);
  if (res.offline) return { error: 'Sem conexão com o ERP. Gere o link depois, em Salvas.' };
  if (!res.ok) return { error: res.status === 404 ? 'O ERP desta loja ainda não tem o comprovante por link. Atualize o ERP.' : apiErrorText(res, 'Não foi possível gerar o link') };
  const link = { token: res.data.data.token, url: res.data.data.url, at: res.data.data.created_at, saved_at: p.saved_at, confirmed_at: null };
  const rec = state.parked.find((x) => x.id === p.id) || p;
  rec.links = [...(rec.links || []), link];
  await persistParked();
  return { link, rec };
}

async function shareParked(id) {
  const p = state.parked.find((x) => x.id === id);
  if (!p) return;
  let link = linkOf(p);
  if (!link) {
    toast('Gerando o link do comprovante…');
    const r = await createParkedLink(p);
    if (r.error) return toast(r.error, 'err');
    link = r.link;
    if (state.view === 'salvas') render();
  }
  showShareModal(p, link);
}

function showShareModal(p, link) {
  const phone = p.customer?.phone || '';
  const text = () => `Olá${p.customer?.name ? `, ${p.customer.name}` : ''}! Segue o comprovante dos produtos retirados${state.config.storeName ? ` na ${state.config.storeName}` : ''} (${p.label}), total ${money(parkedTotal(p))}, atualizado em ${when(p.saved_at)}. Confira e confirme pelo link: ${link.url}`;
  openModal(`${modalHead('Enviar comprovante ao cliente', `${esc(p.label)} · ${money(parkedTotal(p))} · o cliente confere os produtos e toca em "Confirmo"`)}
    <div class="fm">
      <label>Link do comprovante</label><div class="in"><input id="slink" value="${esc(link.url)}" readonly></div>
      <label>WhatsApp do cliente</label><div class="in"><input id="sphone" value="${esc(phone)}" placeholder="(31) 99999-9999"></div>
      <div class="hint">${link.confirmed_at ? `Confirmado pelo cliente em ${when(link.confirmed_at)}.` : 'O cliente preenche nome, CPF e assina pelo celular. Quando confirmar, aparece em Salvas como "Confirmado".'}</div>
      <div class="err" id="merr"></div></div>
    <div class="mf"><div class="btn" data-close>Fechar <kbd>Esc</kbd></div><div class="sp"></div>
      <div class="btn" id="scopy">${icon('receipt', 16)} Copiar link</div>
      <div class="btn pri big" id="swa">Enviar no WhatsApp</div></div>`, { width: 600 });
  $('#sphone').focus();
  $('#scopy').addEventListener('click', async () => { await window.pdv.copy(link.url); toast('Link copiado.', 'ok'); });
  $('#swa').addEventListener('click', async () => {
    const num = waPhone($('#sphone').value);
    if (!num) { $('#merr').textContent = 'Informe o celular com DDD.'; return; }
    await window.pdv.openWhatsApp(`https://wa.me/${num}?text=${encodeURIComponent(text())}`);
    closeModal();
  });
}

/* Atualiza "Confirmado pelo cliente" dos links pendentes (ao abrir a tela Salvas). */
async function refreshLinkStatus() {
  if (!state.token || state.checkingLinks) return;
  const pending = state.parked.flatMap((p) => (p.links || []).filter((l) => !l.confirmed_at).map((l) => l.token));
  if (!pending.length) return;
  state.checkingLinks = true;
  try {
    const res = await api('GET', `/api/pdv/vendas-salvas/comprovantes/status?tokens=${encodeURIComponent(pending.slice(-150).join(','))}`, undefined, 8000);
    if (!res.ok || !Array.isArray(res.data?.data)) return;
    const byToken = new Map(res.data.data.map((r) => [r.token, r]));
    let changed = false;
    for (const p of state.parked) {
      for (const l of p.links || []) {
        const r = byToken.get(l.token);
        if (r?.confirmed_at && !l.confirmed_at) { l.confirmed_at = r.confirmed_at; l.confirmed_name = r.confirmed_name || ''; l.confirmed_doc = r.confirmed_doc || ''; changed = true; }
      }
    }
    if (changed) {
      await persistParked();
      if (state.view === 'salvas') render();
    }
  } finally {
    state.checkingLinks = false;
  }
}

function linkCell(p) {
  const cur = linkOf(p);
  const conf = lastConfirmed(p);
  if (cur?.confirmed_at) return `<span class="lk ok">${icon('check', 12)} Confirmado</span><div class="mut" style="font-size:11px">${when(cur.confirmed_at)}</div>${cur.confirmed_name ? `<div class="mut" style="font-size:11px">${esc(cur.confirmed_name)}${cur.confirmed_doc ? ` · ${esc(fmtDoc(cur.confirmed_doc))}` : ''}</div>` : ''}`;
  if (cur) return `<span class="lk wait">${icon('clock', 12)} Aguardando</span>${conf ? `<div class="mut" style="font-size:11px">Anterior confirmado ${when(conf.confirmed_at)}</div>` : ''}`;
  return `<span class="mut">—</span>${conf ? `<div class="mut" style="font-size:11px">Anterior confirmado ${when(conf.confirmed_at)}</div>` : ''}`;
}

function confirmDropParked(id) {
  const p = state.parked.find((x) => x.id === id);
  if (!p) return;
  openModal(`${modalHead('Excluir venda salva?', `${esc(p.label)} · ${p.cart.length} produto(s)`)}
    <div class="fm"><span>A venda salva será apagada deste caixa. Nada foi enviado ao ERP.</span></div>
    <div class="mf"><div class="btn" data-close>Voltar <kbd>Esc</kbd></div><div class="sp"></div><div class="btn pri big" id="dp" style="background:#dc2626;border-color:#dc2626">Excluir</div></div>`, { width: 460 });
  $('#dp').addEventListener('click', async () => {
    state.parked = state.parked.filter((x) => x.id !== id);
    await persistParked();
    queueParkedSync(id, 'EXCLUIDA');
    closeModal();
    render();
    toast('Venda salva excluída.');
  });
}

function viewClosing() {
  if (!state.session) {
    return `<main class="fx"><div class="sec fill"><div class="empty">${icon('lock', 40, '#cbd5e1', 1.5)}<b>Nenhum caixa aberto</b><div class="btn pri" data-act="open-cash">Abrir caixa</div></div></div></main>`;
  }
  const s = state.summary;
  if (!s) return `<main class="fx"><div class="sec fill"><div class="empty"><b>Carregando resumo do caixa…</b>${state.online ? '' : 'É preciso estar conectado ao ERP para fechar o caixa.'}</div></div></main>`;
  const ind = s.indicators;
  const counted = state.counted || {};
  const rows = PAYMENT_METHODS.map((m) => {
    const exp = s.expected[m.code] || 0;
    const cv = counted[m.code] ?? exp;
    const diff = round2(cv - exp);
    return `<div class="cr">${icon(m.icon, 18, '#16a34a')}<span>${m.label}</span><b>${money(exp)}</b>
      <div class="in sm"><input data-count="${m.code}" value="${esc(Number(cv).toFixed(2).replace('.', ','))}" style="text-align:right;font-weight:600"></div>
      <span class="df ${Math.abs(diff) < 0.005 ? 'okk' : 'neg'}">${Math.abs(diff) < 0.005 ? 'OK' : `${diff > 0 ? '+' : '−'} ${money(Math.abs(diff))}`}</span></div>`;
  }).join('');
  const totExp = round2(Object.values(s.expected).reduce((a, b) => a + b, 0));
  const totCnt = round2(PAYMENT_METHODS.reduce((a, m) => a + Number(counted[m.code] ?? s.expected[m.code] ?? 0), 0));
  const movIcon = { SANGRIA: ['r', 'down'], SUPRIMENTO: ['g', 'up'], ESTORNO: ['r', 'down'], DEVOLUCAO: ['r', 'down'] };
  const movLabel = { SANGRIA: 'Sangria', SUPRIMENTO: 'Suprimento', ESTORNO: 'Estorno de venda cancelada', DEVOLUCAO: 'Devolução ao cliente' };
  const payLabel = Object.fromEntries(PAYMENT_METHODS.map((m) => [m.code, m.short]));
  return `<main class="fx">
    <div class="kpis"><div class="kp"><span>Vendas</span><b>${ind.sales}</b><small>${ind.canceled} cancelada(s)</small></div>
      <div class="kp"><span>Faturamento</span><b>${money(ind.total)}</b><small>${state.queue.length ? `<span style="color:#d97706">${state.queue.length} venda(s) ainda na fila</span>` : 'Tudo sincronizado'}</small></div>
      <div class="kp"><span>Ticket médio</span><b>${money(ind.ticket)}</b><small>${ind.cash_sales} venda(s) em dinheiro</small></div>
      <div class="kp"><span>NFC-e</span><b>${ind.nfce_authorized} / ${ind.sales - (ind.non_fiscal || 0)}</b>${nfceOn() ? (ind.nfce_authorized < ind.sales - (ind.non_fiscal || 0) ? `<small class="warn">${ind.sales - (ind.non_fiscal || 0) - ind.nfce_authorized} sem NFC-e: emita pela tela Vendas</small>` : '<small>Todas as vendas fiscais com NFC-e</small>') : '<small class="warn">NFC-e desligada no ERP</small>'}${ind.non_fiscal ? `<small>${ind.non_fiscal} com cupom sem valor fiscal</small>` : ''}</div></div>
    <div class="fxg"><div class="sec"><div class="sh"><b>Conferência por forma de pagamento</b><span class="sp"></span><span class="mut">Digite o valor contado</span></div>
      <div class="ct"><div class="ch"><span>Forma</span><span>Sistema</span><span>Contado</span><span>Diferença</span></div>${rows}
      <div class="cr tot"><span></span><span>Total</span><b>${money(totExp)}</b><b style="padding-left:12px">${money(totCnt)}</b><span class="df ${Math.abs(totCnt - totExp) < 0.005 ? 'okk' : 'neg'}">${money(totCnt - totExp)}</span></div></div></div>
    <div class="sec"><div class="sh"><b>Movimentos do caixa</b></div><div class="tlm">
      <div><i class="g">${icon('up', 14)}</i><span><b>Abertura</b> · fundo de troco</span><em>${hhmm(s.session.opened_at)}</em><b>${money(s.session.opening_amount)}</b></div>
      ${s.movements.map((m) => { const mi = movIcon[m.movement_type] || ['r', 'down']; return `<div><i class="${mi[0]}">${icon(mi[1], 14)}</i><span><b>${movLabel[m.movement_type] || esc(m.movement_type)}</b>${m.payment_method && m.movement_type !== 'SANGRIA' && m.movement_type !== 'SUPRIMENTO' ? ` (${esc(payLabel[m.payment_method] || m.payment_method)})` : ''}${m.reason ? ` · ${esc(m.reason)}` : ''}</span><em>${hhmm(m.created_at)}</em><b>${m.movement_type === 'SUPRIMENTO' ? '' : '− '}${money(m.amount)}</b></div>`; }).join('')}
      <div><i class="b">${icon('cash', 14)}</i><span><b>Vendas em dinheiro</b> (líquido de troco)</span><em></em><b>${money(ind.cash_sales_amount)}</b></div></div>
      <div class="tlsum"><span>Saldo esperado na gaveta</span><b>${money(s.expected.DINHEIRO)}</b></div></div></div>
    <div class="fxf"><div class="btn" data-nav="venda">Voltar à venda</div><div class="sp"></div>
      <div class="btn" data-act="print-closing">${icon('printer', 16)} Imprimir resumo</div>
      <div class="btn pri big" data-act="close-cash">${icon('lock', 18, '#fff')} Fechar caixa</div></div></main>`;
}

/* ── Eventos ───────────────────────────────────────────────────────── */
function bindShell() {
  document.querySelectorAll('[data-nav]').forEach((el) => el.addEventListener('click', () => go(el.dataset.nav)));
  document.querySelectorAll('[data-act]').forEach((el) => el.addEventListener('click', () => action(el.dataset.act)));
}

async function go(view) {
  state.view = view;
  state.results = [];
  if (view === 'caixa' && state.session) {
    state.summary = null;
    state.counted = null;
    render();
    await syncQueue();
    const res = await api('GET', `/api/pdv/caixa/${state.session.session_id}/resumo`);
    if (res.ok) state.summary = res.data.data;
    else toast(apiErrorText(res, 'Não foi possível carregar o resumo do caixa'), 'err');
  }
  render();
}

function bindSale() {
  const input = $('#scan');
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (state.results.length && !input.value.trim()) return pickResult(state.resultIndex);
      if (state.results.length && input.value.trim() === state.lastTerm) return pickResult(state.resultIndex);
      state.lastTerm = input.value.trim();
      handleScan(input.value);
      const again = $('#scan');
      if (again && state.results.length) again.value = state.lastTerm;
    } else if (state.results.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      state.resultIndex = (state.resultIndex + (e.key === 'ArrowDown' ? 1 : -1) + state.results.length) % state.results.length;
      document.querySelectorAll('.res').forEach((el, i) => el.classList.toggle('on', i === state.resultIndex));
      document.querySelector('.res.on')?.scrollIntoView({ block: 'nearest' });
    }
  });
  document.querySelectorAll('[data-res]').forEach((el) => el.addEventListener('click', () => pickResult(Number(el.dataset.res))));
  document.querySelectorAll('[data-fav]').forEach((el) => el.addEventListener('click', () => addToCart(state.byCode.get(el.dataset.fav))));
  document.querySelectorAll('[data-row]').forEach((el) => el.addEventListener('click', () => { state.selected = Number(el.dataset.row); state.priceKey = true; render(); }));
  document.querySelectorAll('[data-inc]').forEach((el) => el.addEventListener('click', (e) => { e.stopPropagation(); changeQty(Number(el.dataset.inc), 1); }));
  document.querySelectorAll('[data-dec]').forEach((el) => el.addEventListener('click', (e) => { e.stopPropagation(); changeQty(Number(el.dataset.dec), -1); }));
  document.querySelectorAll('[data-rm]').forEach((el) => el.addEventListener('click', (e) => { e.stopPropagation(); removeItem(Number(el.dataset.rm)); }));
  document.querySelectorAll('[data-price]').forEach((el) => el.addEventListener('click', (e) => { 
    // O 1º clique seleciona a linha e refaz a tela, então o duplo clique é contado aqui (detail), sem o evento dblclick
    if (e.detail < 2) return;
    e.stopPropagation();
    state.selected = Number(el.dataset.price);
    showPriceChange();
  }));
  document.querySelectorAll('[data-pay]').forEach((el) => el.addEventListener('click', () => showPayment(el.dataset.pay)));
}

function bindProducts() {
  const input = $('#ptxt');
  input.addEventListener('input', () => {
    state.productTerm = input.value;
    const pos = input.selectionStart;
    render();
    const again = $('#ptxt');
    again.focus();
    again.setSelectionRange(pos, pos);
  });
  document.querySelectorAll('[data-addp]').forEach((el) => el.addEventListener('click', () => {
    state.view = 'venda';
    addToCart(state.byCode.get(el.dataset.addp));
  }));
}

function bindParked() {
  document.querySelectorAll('[data-resume]').forEach((el) => el.addEventListener('click', () => resumeParked(el.dataset.resume)));
  document.querySelectorAll('[data-drop]').forEach((el) => el.addEventListener('click', () => confirmDropParked(el.dataset.drop)));
  document.querySelectorAll('[data-pkshare]').forEach((el) => el.addEventListener('click', () => shareParked(el.dataset.pkshare)));
  refreshLinkStatus();
  document.querySelectorAll('[data-pkprint]').forEach((el) => el.addEventListener('click', () => printParked(state.parked.find((x) => x.id === el.dataset.pkprint))));
  document.querySelectorAll('[data-pkopen]').forEach((el) => el.addEventListener('click', () => {
    state.parkedOpen = state.parkedOpen === el.dataset.pkopen ? null : el.dataset.pkopen;
    render();
  }));
}

function bindClosing() {
  document.querySelectorAll('[data-count]').forEach((el) => el.addEventListener('change', () => {
    state.counted = state.counted || {};
    state.counted[el.dataset.count] = round2(parseMoney(el.value));
    render();
  }));
}

function pickResult(i) {
  const p = state.results[i];
  if (p) addToCart(p, { quantity: state.pendingQty || 1, qtyGiven: Boolean(state.pendingQtyGiven) });
  state.pendingQty = 1;
  state.pendingQtyGiven = false;
}

function changeQty(i, delta) {
  const it = state.cart[i];
  if (!it) return;
  // Fracionada: + e − mudam 0,1 por vez (KG: 100 g)
  it.quantity = Math.round((it.quantity + delta * (isFractional(it.unit) ? 0.1 : 1)) * 1000) / 1000;
  if (it.quantity <= 0) return removeItem(i);
  state.selected = i;
  render();
}

function removeItem(i) {
  if (i < 0 || !state.cart[i]) return toast('Selecione um item para remover.');
  state.cart.splice(i, 1);
  state.selected = Math.min(i, state.cart.length - 1);
  render();
}

async function action(act) {
  switch (act) {
    case 'settings': return openSettings();
    case 'print-settings': return openSettings('impressao');
    case 'logout': return logout();
    case 'customer': return showCustomer();
    case 'discount': return showDiscount();
    case 'freight': return showFreight();
    case 'remove': return removeItem(state.selected);
    case 'cancel': return confirmCancel();
    case 'finish': return showPayment();
    case 'park': return showParkSale();
    case 'open-cash': return showOpenCash();
    case 'close-cash': return closeCash();
    case 'print-closing': return printClosing();
    case 'sync': await syncQueue(); return render();
    case 'reload-catalog': {
      toast('Atualizando catálogo…');
      const ok = await refreshCatalog();
      toast(ok ? `Catálogo atualizado: ${num(state.catalog.length)} produtos.` : (state.catalogError || 'Não foi possível atualizar o catálogo.'), ok ? 'ok' : 'err');
      return render();
    }
    default: return null;
  }
}

document.addEventListener('click', (e) => {
  const rp = e.target.closest('[data-reprint]');
  if (rp) {
    const sale = state.history.find((h) => h.pdv_uuid === rp.dataset.reprint);
    if (sale) printReceipt(sale);
  }
  const nf = e.target.closest('[data-nfce]');
  if (nf) retryNfce(nf.dataset.nfce);
  const ei = e.target.closest('[data-errinfo]');
  if (ei) { e.stopPropagation(); showSaleError(ei.dataset.errinfo, ei.dataset.kind); }
});

async function retryNfce(pdvUuid) {
  const hist = state.history.find((h) => h.pdv_uuid === pdvUuid);
  if (!hist) return;
  showBusy(hist.nfce?.number != null || ['REJEITADA', 'ERRO'].includes(hist.nfce?.status) ? 'Retransmitindo NFC-e…' : 'Emitindo NFC-e…', 'Aguardando a autorização da SEFAZ');
  const res = await api('POST', `/api/pdv/vendas/${encodeURIComponent(pdvUuid)}/nfce`, undefined, 70000);
  closeModal();
  if (!res.ok) {
    return showError({ title: 'Não foi possível emitir a NFC-e', message: apiErrorText(res, 'O ERP não emitiu a NFC-e'), tech: apiErrorTech(res), retry: { label: 'Tentar de novo', run: () => retryNfce(pdvUuid) } });
  }
  hist.nfce = res.data.nfce;
  await window.pdv.write('history', state.history.slice(0, 500));
  render();
  if (hist.nfce?.status === 'AUTORIZADA') {
    toast(`NFC-e ${hist.nfce.number} autorizada.`, 'ok');
    printReceipt(hist);
  } else {
    showError({ ...nfceProblem(hist.nfce), retry: { label: 'Retransmitir de novo', run: () => retryNfce(pdvUuid) } });
  }
}

/* Clique na etiqueta vermelha (Erro / NFC-e com erro) da tela Vendas: mostra o motivo completo */
function showSaleError(pdvUuid, kind) {
  const h = state.history.find((x) => x.pdv_uuid === pdvUuid);
  if (!h) return;
  if (kind === 'erp') {
    return showError({
      title: 'O ERP recusou esta venda',
      message: h.error || 'O ERP não informou o motivo.',
      tech: h.error_tech,
      help: 'A venda ficou só neste caixa e não foi para o ERP. Corrija o que o motivo indica e refaça a venda. Se não souber o que corrigir, envie esta tela ao suporte Consart.',
    });
  }
  const can = h.status === 'SINCRONIZADA' && !isCanceled(h);
  return showError({ ...nfceProblem(h.nfce), retry: can ? { label: 'Retransmitir agora', run: () => retryNfce(pdvUuid) } : null });
}

function showBusy(title, sub) {
  openModal(`<div class="busy"><div class="spin"></div><b>${esc(title)}</b><span>${esc(sub || '')}</span></div>`, { width: 420, lock: true });
}

document.addEventListener('keydown', (e) => {
  if (!state.user) return;
  const modalOpen = Boolean($('#modal').innerHTML);
  if (modalOpen) {
    if (e.key === 'Escape' && !state.lockModal) { e.preventDefault(); closeModal(); }
    // Janelas de resultado (cancelamento/devolução): Enter aperta o botão marcado com data-enter
    const enterBtn = e.key === 'Enter' && $('#modal [data-enter]');
    if (enterBtn && !e.target.closest?.('textarea')) { e.preventDefault(); enterBtn.click(); }
    return;
  }
  const keys = {
    F2: () => focusSearch(),
    F3: () => showQuantity(),
    F4: () => showDiscount(),
    F5: () => showCustomer(),
    F6: () => showCashMovement('SANGRIA'),
    F7: () => showCashMovement('SUPRIMENTO'),
    F8: () => showFreight(),
    F9: () => showParkSale(),
    F10: () => showPayment(),
    Delete: () => removeItem(state.selected),
    Escape: () => (state.results.length ? (state.results = [], render()) : confirmCancel()),
  };
  // Del e Esc só valem na tela de venda e fora de campos de texto: não apagam item nem
  // abrem "Cancelar venda" enquanto o caixa digita (contagem do caixa, busca de vendas…).
  // Na busca de produto, Del com texto apaga o texto; com a busca vazia, remove o item.
  if (e.key === 'Delete' || e.key === 'Escape') {
    const field = e.target.closest?.('input, textarea, select');
    if (state.view !== 'venda') return;
    if (field && field.id !== 'scan') return;
    if (e.key === 'Delete' && field?.value) return;
  }
  if (state.view === 'venda' && !e.target.closest('#scan') && /^[1-4]$/.test(e.key)) {
    e.preventDefault();
    return showPayment(PAYMENT_METHODS[Number(e.key) - 1].code);
  }
  if (state.view === 'vendas' && ['ArrowDown', 'ArrowUp', 'Enter'].includes(e.key) && !e.target.closest?.('input, textarea, select')) {
    if (historyKey(e, historyList())) return;
  }
  if (state.view === 'venda' && (e.key === 'ArrowDown' || e.key === 'ArrowUp') && !state.results.length && state.cart.length) {
    e.preventDefault();
    state.selected = Math.max(0, Math.min(state.cart.length - 1, state.selected + (e.key === 'ArrowDown' ? 1 : -1)));
    state.priceKey = true;
    render();
    $('.row.sel')?.scrollIntoView({ block: 'nearest' }); // setas: a lista acompanha o item selecionado
    return;
  }
  if (keys[e.key]) {
    e.preventDefault();
    if (state.view !== 'venda' && !['F6', 'F7'].includes(e.key)) { state.view = 'venda'; render(); }
    keys[e.key]();
  }
});

/* ── Modais ────────────────────────────────────────────────────────── */
function openModal(html, { width = 560, lock = false } = {}) {
  state.lockModal = lock;
  $('#modal').innerHTML = `<div class="ov"><div class="md" style="width:${width}px">${html}</div></div>`;
  $('#modal').querySelectorAll('[data-close]').forEach((el) => el.addEventListener('click', closeModal));
  const first = $('#modal').querySelector('input');
  if (first) { first.focus(); first.select?.(); }
}

function closeModal() {
  $('#modal').innerHTML = '';
  state.pay = null;
  focusSearch();
}

function modalHead(title, sub, closable = true) {
  return `<div class="mh"><div><b>${title}</b><span>${sub || ''}</span></div>${closable ? `<span class="cls" data-close>${icon('x', 20)}</span>` : ''}</div>`;
}

function simpleForm({ title, sub, fields, okLabel, onOk, width }) {
  openModal(`${modalHead(title, sub)}<form class="fm" id="mf">${fields}<div class="err" id="merr"></div></form>
    <div class="mf"><div class="btn" data-close>Cancelar <kbd>Esc</kbd></div><div class="sp"></div><button class="btn pri big" form="mf">${okLabel} <kbd>Enter</kbd></button></div>`, { width });
  const form = $('#mf');
  form.addEventListener('input', () => { $('#merr').textContent = ''; }); // corrigindo: o erro anterior some
  let busy = false; // conferindo a senha no ERP: um segundo Enter não repete a operação
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy) return;
    busy = true;
    try {
      const err = await onOk(Object.fromEntries(new FormData(form).entries()));
      if (err && form.isConnected) $('#merr').textContent = err;
    } finally {
      busy = false;
    }
  });
}

/* "0,350", "0.350" ou "1.234,5" → número com 3 casas; inválido → NaN */
function parseQty(value) {
  let s = String(value ?? '').replace(/\s|kg/gi, '');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  const n = s ? Number(s) : NaN;
  return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : NaN;
}

/* Peso (quilo) ou quantidade (metro, litro...) da unidade fracionada, com o valor calculado enquanto digita. */
function showWeight({ product, unit, price, value = '', okLabel = 'Adicionar', onOk }) {
  const byWeight = isKg(unit);
  simpleForm({
    title: `${byWeight ? 'Peso' : 'Quantidade'} em ${esc(unit)}`,
    sub: `${esc(product.description)} · ${money(price)} por ${esc(unit)}`,
    fields: `<label>${byWeight ? 'Peso (ex.: 0,350 = 350 gramas)' : 'Quantidade (ex.: 1,5)'}</label><div class="in"><input name="q" id="kgq" inputmode="decimal" autocomplete="off" placeholder="0,000" value="${esc(value)}"><span class="mut">${esc(unit)}</span></div>
      <div class="kgt"><span id="kgg"></span><b id="kgv"></b></div>`,
    okLabel,
    width: 460,
    onOk: ({ q }) => {
      const kg = parseQty(q);
      if (!(kg > 0)) return byWeight ? 'Informe o peso. Ex.: 0,350 para 350 gramas.' : 'Informe a quantidade. Ex.: 1,5.';
      closeModal();
      onOk(kg);
      return null;
    },
  });
  const show = () => {
    const kg = parseQty($('#kgq').value);
    $('#kgg').textContent = kg > 0 ? (byWeight && kg < 1 ? `${num(kg * 1000)} g` : `${num(kg)} ${unit}`) : 'Total';
    $('#kgv').textContent = money(kg > 0 ? lineGross({ quantity: kg, unit_price: price }) : 0);
  };
  $('#kgq').addEventListener('input', show);
  show();
}

function showQuantity() {
  const it = state.cart[state.selected];
  if (!it) return toast('Selecione um item (setas ↑ ↓) para mudar a quantidade.');
  if (isFractional(it.unit)) {
    return showWeight({
      product: it, unit: it.unit, price: it.unit_price, value: qtyText(it).replace(/\./g, ''), okLabel: 'Aplicar',
      onOk: (kg) => { it.quantity = kg; render(); },
    });
  }
  simpleForm({
    title: 'Quantidade',
    sub: esc(it.description),
    fields: `<label>Nova quantidade (${esc(it.unit)})</label><div class="in"><input name="q" value="${num(it.quantity).replace(/\./g, '')}"></div>`,
    okLabel: 'Aplicar',
    onOk: ({ q }) => {
      const v = parseQty(q);
      if (!(v > 0)) return 'Informe uma quantidade maior que zero.';
      if (wholeOnly(it.unit) && !Number.isInteger(v)) return wholeOnlyMessage(it.unit);
      it.quantity = Math.round(v * 1000) / 1000;
      closeModal();
      render();
      return null;
    },
  });
}

function showCustomer() {
  let picked = state.customer.id ? { ...state.customer } : null;
  let found = [];
  let hi = -1;
  let seq = 0;
  let timer;

  simpleForm({
    title: 'Cliente / CPF na nota',
    sub: 'Busque o cliente do ERP ou digite o CPF/CNPJ. Deixe em branco para consumidor final',
    fields: `<label>Buscar cliente do ERP</label>
      <div class="csr"><div class="in">${icon('search', 16, '#64748b')}<input id="cq" autocomplete="off" spellcheck="false" placeholder="Nome, CPF/CNPJ ou código do cliente"></div>
      <div class="results" id="cres" hidden></div></div>
      <div id="cpick"></div><div class="hint" id="chint"></div>
      <label>CPF ou CNPJ</label><div class="in"><input name="doc" id="cdoc" value="${esc(state.customer.doc)}" placeholder="000.000.000-00"></div>
      <label>Nome (opcional)</label><div class="in"><input name="name" id="cname" value="${esc(state.customer.name)}"></div>`,
    okLabel: 'Salvar',
    onOk: ({ doc, name }) => {
      const digits = String(doc || '').replace(/\D/g, '');
      if (digits && digits.length !== 11 && digits.length !== 14) return 'CPF deve ter 11 dígitos e CNPJ 14.';
      const nm = String(name || '').trim().toUpperCase();
      // Mantém o vínculo com o cliente do ERP enquanto o nome for o mesmo
      const base = picked && picked.name === nm ? picked : {};
      const prevPriceId = customerPriceId();
      state.customer = { ...base, doc: digits ? String(doc).trim() : '', name: nm };
      customerPricesChanged(prevPriceId);
      closeModal();
      render();
      return null;
    },
  });

  const input = $('#cq');
  const box = $('#cres');
  const hint = (msg) => { $('#chint').innerHTML = msg || ''; };
  const drawPick = () => {
    $('#cpick').innerHTML = picked
      ? `<div class="cpk">${icon('user', 16, '#16a34a')}<div><b>${esc(picked.name)}</b><span>${customerLine(picked) || 'Cliente do ERP'}</span></div><span class="cls" id="cunpick" title="Desvincular cliente">${icon('x', 16)}</span></div>`
      : '';
    $('#cunpick')?.addEventListener('click', () => {
      picked = null;
      $('#cdoc').value = '';
      $('#cname').value = '';
      drawPick();
      input.focus();
    });
  };
  const close = () => { box.hidden = true; box.innerHTML = ''; found = []; hi = -1; };
  const drawList = () => {
    box.hidden = !found.length;
    box.innerHTML = found.map((c, i) => `<div class="res ${i === hi ? 'on' : ''}" data-ci="${i}">${icon('user', 18, '#64748b')}<div class="pd" style="flex:1"><b>${esc(c.name)}</b><div class="mut" style="font-size:11.5px">${customerLine(c)}</div></div></div>`).join('');
    box.querySelectorAll('[data-ci]').forEach((el) => el.addEventListener('mousedown', (e) => { e.preventDefault(); choose(Number(el.dataset.ci)); }));
  };
  const choose = (i) => {
    const c = found[i];
    if (!c) return;
    const doc = String(c.doc || '').replace(/\D/g, '');
    picked = {
      id: c.id, name: String(c.name || '').toUpperCase(), doc: doc.length === 11 || doc.length === 14 ? doc : '', trade_name: c.trade_name, phone: c.phone, city: c.city,
      // Endereço do cadastro: preenche a entrega a domicílio (F8 Frete)
      zip: c.zip || '', street: c.street || '', number: c.number || '', complement: c.complement || '', district: c.district || '', state: c.state || '',
      // Tabela de preço do cadastro do cliente
      price_id: c.price_id || null, price_table_name: c.price_table_name || null,
    };
    $('#cdoc').value = picked.doc ? fmtDoc(picked.doc) : '';
    $('#cname').value = picked.name;
    input.value = '';
    close();
    drawPick();
    hint(picked.doc ? '' : 'Este cliente não tem CPF/CNPJ no ERP. Digite abaixo se ele quiser na nota.');
    (picked.doc ? $('#cname') : $('#cdoc')).focus();
  };
  const search = async () => {
    const term = input.value.trim();
    if (term.length < 2 || !customersOn()) { close(); hint(''); return; }
    const mine = ++seq;
    hint('Buscando clientes no ERP…');
    const res = await api('GET', `/api/pdv/clientes?q=${encodeURIComponent(term)}&limit=15`, undefined, 8000);
    if (mine !== seq || !document.body.contains(input)) return;
    if (res.offline) { close(); return hint('Sem conexão com o ERP: digite o CPF/CNPJ e o nome abaixo.'); }
    if (!res.ok) {
      close();
      return hint(res.status === 404 || res.status === 501
        ? 'O ERP desta loja ainda não tem a busca de clientes. Digite o CPF/CNPJ abaixo.'
        : esc(apiErrorText(res, 'Não foi possível buscar clientes')));
    }
    found = Array.isArray(res.data?.data) ? res.data.data : [];
    hi = found.length ? 0 : -1;
    drawList();
    hint(found.length ? '↑ ↓ para escolher, Enter para usar o cliente' : 'Nenhum cliente encontrado. Digite o CPF/CNPJ abaixo.');
  };

  drawPick();
  if (!customersOn()) hint('O ERP desta loja ainda não tem a busca de clientes. Digite o CPF/CNPJ abaixo.');
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(search, 300);
  });
  input.addEventListener('keydown', (e) => {
    if (box.hidden) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      hi = (hi + (e.key === 'ArrowDown' ? 1 : -1) + found.length) % found.length;
      drawList();
    } else if (e.key === 'Enter' && hi >= 0) {
      e.preventDefault();
      choose(hi);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  });
  input.addEventListener('blur', () => setTimeout(close, 150));
  // Trocar o nome à mão desfaz o vínculo com o cliente do ERP
  $('#cname').addEventListener('input', () => {
    if (picked && $('#cname').value.trim().toUpperCase() !== picked.name) { picked = null; drawPick(); }
  });
  return null;
}

/* ── Frete (entrega a domicílio) ───────────────────────────────────── */
const UFS = ['AC', 'AL', 'AM', 'AP', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MG', 'MS', 'MT', 'PA', 'PB', 'PE', 'PI', 'PR', 'RJ', 'RN', 'RO', 'RR', 'RS', 'SC', 'SE', 'SP', 'TO'];

function deliveryLine(d) {
  if (!d) return '';
  const street = [d.street, d.number || 'S/N'].filter(Boolean).join(', ');
  return [street + (d.complement ? ` - ${d.complement}` : ''), d.district, [d.city, d.state].filter(Boolean).join('/')].filter(Boolean).join(' · ');
}

/**
 * F8 — Frete. Na NFC-e o frete só é aceito em entrega a domicílio (indPres 4, rejeição 753),
 * que exige CPF/CNPJ (787) e endereço do cliente (788). O frete entra no total a pagar.
 */
function showFreight() {
  if (!state.cart.length) return toast('Adicione itens antes de lançar o frete.');
  const t = cartTotals();
  const cur = state.freight?.delivery || {};
  const c = state.customer || {};
  const d = {
    doc: cur.doc || (c.doc ? fmtDoc(String(c.doc).replace(/\D/g, '')) : ''),
    name: cur.name || c.name || '',
    zip: cur.zip || c.zip || '', street: cur.street || c.street || '', number: cur.number || c.number || '',
    complement: cur.complement || c.complement || '', district: cur.district || c.district || '',
    city: cur.city || c.city || '', state: cur.state || c.state || state.config.nfce?.issuer?.state || 'MG', phone: cur.phone || c.phone || '',
  };
  const fromErp = !state.freight && c.id && d.street;
  const inp = (name, label, extra = '', style = '') => `<div style="${style}"><label>${label}</label><div class="in"><input name="${name}" value="${esc(d[name])}" ${extra}></div></div>`;
  simpleForm({
    title: 'Frete · entrega a domicílio',
    sub: `Produtos ${money(t.subtotal - t.discountTotal)} · o frete soma no total a pagar`,
    width: 640,
    fields: `<div class="fnote">${icon('info', 16, '#2563eb')}<span>${nfceOn() ? 'Na NFC-e o frete só é aceito como <b>entrega a domicílio</b>: CPF/CNPJ e endereço do cliente são obrigatórios e saem impressos no cupom.' : 'O frete e o endereço de entrega saem impressos no cupom.'}</span></div>
      <label>Valor do frete (R$)</label><div class="in"><input name="value" value="${state.freight ? esc(String(state.freight.value.toFixed(2)).replace('.', ',')) : ''}" placeholder="0,00" style="font-size:18px;font-weight:700"></div>
      ${fromErp ? `<div class="hint">${icon('user', 12)} Endereço preenchido com o cadastro do cliente no ERP. Confira antes de salvar.</div>` : ''}
      <div class="g2">${inp('doc', 'CPF ou CNPJ do cliente', 'placeholder="000.000.000-00"')}${inp('name', 'Nome do cliente')}</div>
      <div class="g3">${inp('zip', 'CEP', 'placeholder="00000-000"')}${inp('street', 'Rua / Avenida', '', 'grid-column:span 2')}</div>
      <div class="g3">${inp('number', 'Número')}${inp('complement', 'Complemento')}${inp('district', 'Bairro')}</div>
      <div class="g3">${inp('city', 'Cidade', '', 'grid-column:span 2')}<div><label>UF</label><div class="in"><select name="state">${UFS.map((u) => `<option ${u === d.state ? 'selected' : ''}>${u}</option>`).join('')}</select></div></div></div>
      ${state.freight ? '<div class="hint"><a href="#" id="frm">Remover o frete desta venda</a></div>' : ''}`,
    okLabel: 'Aplicar frete',
    onOk: (f) => {
      const value = round2(parseMoney(f.value));
      if (!(value > 0)) return 'Informe o valor do frete.';
      const doc = String(f.doc || '').replace(/\D/g, '');
      if (doc.length !== 11 && doc.length !== 14) return 'Entrega a domicílio exige o CPF (11 dígitos) ou CNPJ (14) do cliente.';
      const req = { name: 'o nome', street: 'a rua', district: 'o bairro', city: 'a cidade' };
      for (const [k, label] of Object.entries(req)) if (!String(f[k] || '').trim()) return `Informe ${label} da entrega.`;
      const up = (v) => String(v || '').trim().toUpperCase();
      const delivery = { doc, name: up(f.name), zip: String(f.zip || '').replace(/\D/g, ''), street: up(f.street), number: up(f.number) || 'S/N', complement: up(f.complement), district: up(f.district), city: up(f.city), state: f.state, phone: d.phone };
      state.freight = { value, delivery };
      // O cliente da entrega é o cliente da nota (CPF/CNPJ e nome)
      state.customer = { ...state.customer, doc: fmtDoc(doc), name: delivery.name };
      closeModal();
      render();
      return null;
    },
  });
  $('#frm')?.addEventListener('click', (e) => { e.preventDefault(); state.freight = null; closeModal(); render(); toast('Frete removido.'); });
  return null;
}

function confirmCancel() {
  if (!state.cart.length) return null;
  openModal(`${modalHead('Cancelar venda?', `${state.cart.length} item(ns) · ${money(cartTotals().total)}`)}
    <div class="fm"><span>Os itens serão removidos e nada será enviado ao ERP.</span></div>
    <div class="mf"><div class="btn" data-close>Voltar <kbd>Esc</kbd></div><div class="sp"></div><div class="btn pri big" id="cc" style="background:#dc2626;border-color:#dc2626">Cancelar venda</div></div>`, { width: 460 });
  $('#cc').addEventListener('click', () => {
    // Venda salva reaberta e cancelada: some do caixa, então sai das contas abertas do ERP
    if (state.parkedMeta) queueParkedSync(state.parkedMeta.id, 'EXCLUIDA');
    clearSale(); closeModal(); render();
  });
  return null;
}

function showOpenCash() {
  const last = state.lastClosed;
  openModal(`${modalHead('Abertura de caixa', `${esc(state.config.terminal)} · ${new Date().toLocaleDateString('pt-BR')} · ${esc(state.user.full_name)}`, false)}
    <div style="padding:20px 24px"><div class="lbl">Fundo de troco</div><div class="amt" style="font-size:34px"><input id="oa" value="0,00"></div>
    <div class="qk">${[100, 150, 200].map((v) => `<span data-oa="${v}">${money(v)}</span>`).join('')}</div>
    ${last ? `<div class="info">${icon('clock', 16, '#64748b')}<span>Último fechamento: <b>${new Date(last.closed_at).toLocaleString('pt-BR')}</b> por ${esc(last.closed_by_name)} · dinheiro contado <b>${money(last.counted?.DINHEIRO)}</b></span></div>` : ''}
    <div class="lbl" style="margin-top:14px">Observação</div><div class="in"><input id="on" placeholder="Opcional"></div><div class="err" id="merr"></div></div>
    <div class="mf"><div class="btn" id="oq">Sair</div><div class="sp"></div><div class="btn pri big" id="ok">${icon('check', 18, '#fff')} Abrir caixa <kbd>Enter</kbd></div></div>`, { width: 640, lock: true });
  $('#modal').querySelectorAll('[data-oa]').forEach((el) => el.addEventListener('click', () => { $('#oa').value = Number(el.dataset.oa).toFixed(2).replace('.', ','); }));
  $('#oq').addEventListener('click', logout);
  const submit = async () => {
    if (!state.token) { $('#merr').textContent = 'É preciso estar conectado ao ERP para abrir o caixa.'; return; }
    const res = await api('POST', '/api/pdv/caixa/abrir', { terminal: state.config.terminal, opening_amount: parseMoney($('#oa').value), notes: $('#on').value });
    if (!res.ok) { $('#merr').textContent = apiErrorText(res, 'Não foi possível abrir o caixa'); return; }
    state.session = res.data.data.session;
    await window.pdv.write('session', state.session);
    state.lockModal = false;
    closeModal();
    toast(res.data.data.alreadyOpen ? 'Este caixa já estava aberto.' : 'Caixa aberto. Boas vendas!', 'ok');
    render();
  };
  $('#ok').addEventListener('click', submit);
  $('#modal .ov').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
}

function showCashMovement(type) {
  if (!state.session) return toast('Abra o caixa primeiro.', 'err');
  const label = type === 'SANGRIA' ? 'Sangria' : 'Suprimento';
  simpleForm({
    title: label,
    sub: type === 'SANGRIA' ? 'Retirada de dinheiro da gaveta' : 'Entrada de dinheiro para troco',
    fields: `<label>Valor</label><div class="in"><input name="amount" placeholder="0,00"></div><label>Motivo</label><div class="in"><input name="reason" placeholder="${type === 'SANGRIA' ? 'Ex.: cofre' : 'Ex.: troco'}"></div>`,
    okLabel: `Registrar ${label.toLowerCase()}`,
    onOk: async ({ amount, reason }) => {
      const value = parseMoney(amount);
      if (!(value > 0)) return 'Informe um valor maior que zero.';
      const res = await api('POST', `/api/pdv/caixa/${state.session.session_id}/movimentos`, { type, amount: value, reason });
      if (!res.ok) return res.offline ? 'Sem conexão com o ERP. Tente de novo quando a internet voltar.' : apiErrorText(res, 'O ERP não registrou o movimento');
      closeModal();
      toast(`${label} de ${money(value)} registrada.`, 'ok');
      if (state.view === 'caixa') go('caixa');
      return null;
    },
  });
  return null;
}

/* ── Pagamento ─────────────────────────────────────────────────────── */
function showPayment(method, { nonFiscal = false } = {}) {
  if (!state.cart.length) return toast('Adicione itens antes de finalizar.');
  if (nonFiscal && !nonFiscalOn()) return toast('O ERP desta loja ainda não aceita venda sem valor fiscal. Atualize o ERP.', 'err');
  if (!state.session) return showOpenCash();
  const t = cartTotals();
  if (t.total < 0) return toast('Desconto maior que o total.', 'err');
  if (!state.pay && !discountCleared(() => showPayment(method, { nonFiscal }))) return null;
  if (!state.pay) state.pay = { method: method || 'DINHEIRO', entry: '', payments: [], print: true, nonFiscal };
  if (method) state.pay.method = method;
  renderPayment();
  return null;
}

function payState() {
  const t = cartTotals();
  const paid = round2(state.pay.payments.reduce((s, p) => s + p.amount, 0));
  const remaining = round2(Math.max(0, t.total - paid));
  const cash = state.pay.payments.filter((p) => p.method === 'DINHEIRO').reduce((s, p) => s + p.amount, 0);
  const change = round2(Math.min(Math.max(0, paid - t.total), cash));
  return { t, paid, remaining, change };
}

function renderPayment() {
  const p = state.pay;
  const { t, paid, remaining, change } = payState();
  const entryValue = p.entry ? Number(p.entry) / 100 : remaining;
  const quick = p.method === 'DINHEIRO'
    ? [...new Set([remaining, Math.ceil(remaining / 10) * 10, Math.ceil(remaining / 50) * 50, Math.ceil(remaining / 100) * 100])].filter((v) => v > 0).slice(0, 4)
    : [remaining];
  const done = remaining <= 0 && p.payments.length;
  openModal(`${modalHead(p.nonFiscal ? 'Pagamento · Cupom sem valor fiscal' : 'Pagamento', `${state.cart.length} produto(s) · ${esc(state.customer.name || 'Consumidor final')}${state.customer.doc ? ` · CPF ${esc(state.customer.doc)}` : ''}`)}
    ${p.nonFiscal ? `<div class="nfbar">${icon('receipt', 18)}<span><b>Venda sem NFC-e.</b> Ao concluir, imprime o <b>Cupom sem valor fiscal</b>. A venda vai para o ERP normalmente (estoque e caixa).</span><span class="sw" data-tofiscal>Trocar para NFC-e</span></div>` : ''}
    <div class="pmb"><div class="pml">${PAYMENT_METHODS.map((m) => `<div class="pt ${p.method === m.code ? 'on' : ''}" data-m="${m.code}">${icon(m.icon, 22)}<div><b>${m.label}</b><span>${m.sub}</span></div></div>`).join('')}
      <span class="mut" style="font-size:11.5px;text-align:center;margin-top:4px"><kbd>↑</kbd> <kbd>↓</kbd> trocam a forma · números digitam o valor</span></div>
    <div class="pmc"><div class="lbl">${done ? 'Pagamento completo' : `Valor em ${esc(PAYMENT_METHODS.find((m) => m.code === p.method).label.toLowerCase())}`}</div>
      <div class="amt">${money(done ? 0 : entryValue)}<i></i></div>
      <div class="qk">${quick.map((v, i) => `<span data-q="${v}">${i === 0 ? 'Valor exato' : money(v)}</span>`).join('')}</div>
      <div class="pad">${['7', '8', '9', '4', '5', '6', '1', '2', '3', '00', '0', '⌫'].map((k) => `<span data-k="${k}">${k}</span>`).join('')}</div></div>
    <div class="pmr"><div class="lbl">Resumo do pagamento</div>
      <div class="tl"><span>Total da venda</span><b>${money(t.total)}</b></div>
      <div class="ap">${p.payments.map((x, i) => `<div>${icon(PAYMENT_METHODS.find((m) => m.code === x.method).icon, 16, '#16a34a')}<span>${esc(x.label)}</span><b>${money(x.amount)}</b><i data-del="${i}">${icon('x', 14)}</i></div>`).join('') || '<div><span class="mut">Nenhum pagamento lançado</span></div>'}</div>
      <div class="tl"><span>Total pago</span><b>${money(paid)}</b></div><div class="tl"><span>Restante</span><b>${money(remaining)}</b></div>
      <div class="troco"><span>TROCO</span><b>${money(change)}</b></div>
      <div class="opt"><span class="cb ${p.print ? 'on' : 'off'}" data-print>${p.print ? icon('check', 14, '#fff') : ''}</span>Imprimir cupom
        ${p.nonFiscal ? '<span class="nftag">Sem valor fiscal</span>' : ''}</div></div></div>
    <div class="mf"><div class="btn" data-close>Voltar <kbd>Esc</kbd></div><div class="sp"></div>
      ${done ? `<div class="btn pri big${p.nonFiscal ? ' nfc' : ''}" id="conclude">${icon(p.nonFiscal ? 'printer' : 'check', 18, '#fff')} ${p.nonFiscal ? 'Concluir e imprimir cupom' : 'Concluir venda'} <kbd>Enter</kbd></div>` : `<div class="btn pri big" id="addpay">${icon('plus', 18, '#fff')} Lançar ${money(entryValue)} <kbd>Enter</kbd></div>`}</div>`, { width: 1080 });

  const m = $('#modal');
  m.querySelectorAll('[data-m]').forEach((el) => el.addEventListener('click', () => { p.method = el.dataset.m; p.entry = ''; renderPayment(); }));
  m.querySelectorAll('[data-k]').forEach((el) => el.addEventListener('click', () => keyEntry(el.dataset.k)));
  m.querySelectorAll('[data-q]').forEach((el) => el.addEventListener('click', () => { addPayment(Number(el.dataset.q)); }));
  m.querySelectorAll('[data-del]').forEach((el) => el.addEventListener('click', () => { p.payments.splice(Number(el.dataset.del), 1); renderPayment(); }));
  m.querySelector('[data-print]').addEventListener('click', () => { p.print = !p.print; renderPayment(); });
  m.querySelector('[data-tofiscal]')?.addEventListener('click', () => { p.nonFiscal = false; renderPayment(); });
  $('#addpay')?.addEventListener('click', () => addPayment(entryValue));
  $('#conclude')?.addEventListener('click', askReceiptType);
  if (p.choice) renderReceiptChoice();
}

/*
 * "Concluir venda": o caixa escolhe NFC-e ou Cupom (sem valor fiscal).
 * Só pergunta quando as duas opções existem: NFC-e ligada no ERP e o ERP aceita venda sem valor fiscal.
 * (O botão/F8 "Cupom sem valor fiscal" da tela de venda saiu na 1.12.1: a escolha fica só aqui.)
 */
const canChooseReceipt = () => nfceOn() && nonFiscalOn();

function askReceiptType() {
  const p = state.pay;
  if (!p || state.concluding) return;
  if (p.nonFiscal || !canChooseReceipt()) { concludeSale(); return; }
  p.choice = 'NFCE';
  renderPayment();
}

function renderReceiptChoice() {
  const p = state.pay;
  const { t, change } = payState();
  const methods = [...new Set(p.payments.map((x) => x.label))].join(' + ');
  const cupom = p.choice === 'CUPOM';
  $('#modal').insertAdjacentHTML('beforeend', `<div class="ov chov"><div class="md" style="width:620px">
    <div class="mh"><div><b>Como emitir esta venda?</b><span>Total ${money(t.total)} · ${esc(methods)}${change > 0 ? ` · Troco ${money(change)}` : ''}</span></div><span class="cls" data-chback>${icon('x', 20)}</span></div>
    <div class="chs">
      <div class="chc nfe ${cupom ? '' : 'on'}" data-rc="NFCE"><kbd>1</kbd><div class="ic">${icon('receipt', 24)}</div><b>NFC-e</b><div class="s1">Nota fiscal do consumidor</div><div class="s2">Emite a NFC-e na SEFAZ e imprime o DANFE.</div><div class="ok">${icon('check', 20)}</div></div>
      <div class="chc cup ${cupom ? 'on' : ''}" data-rc="CUPOM"><kbd>2</kbd><div class="ic">${icon('printer', 24)}</div><b>Cupom</b><div class="s1">Sem valor fiscal</div><div class="s2">Imprime o cupom simples, sem NFC-e. A venda vai para o ERP normalmente.</div><div class="ok">${icon('check', 20)}</div></div>
    </div>
    <div class="chn">${icon('user', 14)} Cliente na venda: <b>${esc(state.customer.name || 'Consumidor final')}</b>${state.customer.doc ? ` · CPF/CNPJ ${esc(state.customer.doc)}` : ''}<span class="sp"></span><span class="mut"><kbd>←</kbd> <kbd>→</kbd> escolhem</span></div>
    <div class="mf"><div class="btn" data-chback>Voltar <kbd>Esc</kbd></div><div class="sp"></div>
      <div class="btn pri big${cupom ? ' nfc' : ''}" id="chgo">${cupom ? `${icon('printer', 18, '#fff')} Concluir com cupom` : `${icon('check', 18, '#fff')} Emitir NFC-e`} <kbd>Enter</kbd></div></div></div></div>`);
  const m = $('#modal');
  m.querySelectorAll('[data-rc]').forEach((el) => el.addEventListener('click', () => { p.choice = el.dataset.rc; renderPayment(); }));
  m.querySelectorAll('[data-chback]').forEach((el) => el.addEventListener('click', () => { p.choice = null; renderPayment(); }));
  $('#chgo').addEventListener('click', confirmReceiptType);
}

function confirmReceiptType() {
  const p = state.pay;
  if (!p?.choice) return;
  p.nonFiscal = p.choice === 'CUPOM';
  p.choice = null;
  concludeSale();
}

function keyEntry(k) {
  const p = state.pay;
  if (k === '⌫') p.entry = p.entry.slice(0, -1);
  else p.entry = (p.entry + k).replace(/^0+/, '').slice(0, 9);
  renderPayment();
}

function addPayment(value) {
  const p = state.pay;
  const { remaining } = payState();
  const v = round2(value);
  if (!(v > 0)) return;
  if (p.method !== 'DINHEIRO' && v > remaining + 0.001) { toast('Só o dinheiro pode passar do total (troco).', 'err'); return; }
  const m = PAYMENT_METHODS.find((x) => x.code === p.method);
  p.payments.push({ method: m.code, label: m.label, amount: v });
  p.entry = '';
  renderPayment();
}

document.addEventListener('keydown', (e) => {
  if (!state.pay || !$('#modal').innerHTML) return;
  if (state.pay.choice) {
    // Janela "Como emitir esta venda?": 1 = NFC-e, 2 = Cupom, setas trocam, Enter conclui, Esc volta ao pagamento
    e.preventDefault();
    e.stopPropagation();
    const pick = { 1: 'NFCE', 2: 'CUPOM' }[e.key];
    if (pick) { state.pay.choice = pick; return renderPayment(); }
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Tab'].includes(e.key)) {
      state.pay.choice = state.pay.choice === 'NFCE' ? 'CUPOM' : 'NFCE';
      return renderPayment();
    }
    if (e.key === 'Enter') return confirmReceiptType();
    if (e.key === 'Escape') { state.pay.choice = null; return renderPayment(); }
    return null;
  }
  if (/^\d$/.test(e.key)) { e.preventDefault(); return keyEntry(e.key); }
  if (e.key === 'Backspace') { e.preventDefault(); return keyEntry('⌫'); }
  if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
    e.preventDefault();
    const idx = PAYMENT_METHODS.findIndex((m) => m.code === state.pay.method);
    const step = e.key === 'ArrowDown' ? 1 : PAYMENT_METHODS.length - 1;
    state.pay.method = PAYMENT_METHODS[(idx + step) % PAYMENT_METHODS.length].code;
    state.pay.entry = '';
    return renderPayment();
  }
  if (e.key === 'Enter') {
    e.preventDefault();
    if ($('#conclude')) return askReceiptType();
    return $('#addpay')?.click();
  }
  return null;
}, true);

async function concludeSale() {
  if (state.concluding) return;
  state.concluding = true;
  try {
    const { t, paid, change } = payState();
    const seq = (Number(localStorage.getItem('pdv-seq') || 0) + 1);
    localStorage.setItem('pdv-seq', String(seq));
    const soldAt = new Date().toISOString();
    const pdvUuid = crypto.randomUUID();
    const payload = {
      pdv_uuid: pdvUuid,
      session_id: state.session.session_id,
      terminal: state.config.terminal,
      customer_name: state.customer.name || null,
      customer_doc: state.customer.doc || null,
      sold_at: soldAt,
      discount: state.saleDiscount,
      ...(t.freight > 0 ? { freight: t.freight, delivery: state.freight.delivery } : {}),
      items: state.cart.map((it) => ({
        product_code: it.product_code, description: it.description, barcode: it.barcode, unit: it.unit,
        unit_factor: it.unit_factor, quantity: it.quantity, unit_price: it.unit_price, discount: it.discount,
        ...(it.product_grade_id ? { product_grade_id: it.product_grade_id, grade_id: it.grade_id, grade_name: it.grade_name } : {}),
      })),
      payments: state.pay.payments.map((p) => ({ method: p.method, amount: p.amount })),
      ...(state.pay.nonFiscal ? { fiscal: false } : {}),
    };
    const nonFiscal = Boolean(state.pay.nonFiscal);
    const record = {
      pdv_uuid: pdvUuid,
      number: `${state.config.terminal}-${String(seq).padStart(6, '0')}`,
      session_id: state.session.session_id,
      sold_at: soldAt,
      operator_name: state.user.full_name,
      customer_doc: state.customer.doc,
      customer_name: state.customer.name || '',
      non_fiscal: nonFiscal,
      items: payload.items,
      payments: state.pay.payments,
      subtotal: t.subtotal,
      discount_total: t.discountTotal,
      freight: t.freight,
      delivery: t.freight > 0 ? state.freight.delivery : null,
      total: t.total,
      paid,
      change,
      status: 'NA_FILA',
    };

    if (state.saleRef) audit({ type: 'sale', ref: state.saleRef, number: record.number });

    state.queue.push({ payload, at: soldAt });
    await persistQueue();
    state.history.unshift(record);
    await window.pdv.write('history', state.history.slice(0, 500));
    for (const it of state.cart) state.favorites[it.product_code] = (state.favorites[it.product_code] || 0) + it.quantity;
    window.pdv.write('favorites', state.favorites);

    const shouldPrint = state.pay.print;
    if (state.parkedMeta) queueParkedSync(state.parkedMeta.id, 'CONCLUIDA', null, pdvUuid);
    clearSale();
    closeModal();
    render();
    const trocoMsg = change > 0 ? ` · TROCO ${money(change)}` : '';

    // NFC-e: com o ERP no ar, envia a venda agora e imprime o DANFE NFC-e autorizado
    if (nfceOn() && !nonFiscal && state.token && state.online !== false) {
      showBusy('Emitindo NFC-e…', change > 0 ? `TROCO ${money(change)}` : 'Aguardando a autorização da SEFAZ');
      await syncQueue();
      closeModal();
      render();
      const st = record.nfce?.status;
      const banner = change > 0 ? `TROCO ${money(change)}` : '';
      if (st === 'AUTORIZADA') toast(`NFC-e ${record.nfce.number} autorizada${trocoMsg}`, 'ok');
      else if (record.status === 'ERRO') {
        showError({
          title: 'O ERP recusou a venda',
          message: record.error,
          tech: record.error_tech,
          banner,
          help: 'A venda ficou só neste caixa (marcada com Erro na tela Vendas) e a NFC-e não foi emitida. Corrija o que o motivo indica e refaça a venda. Se não souber o que corrigir, envie esta tela ao suporte Consart.',
        });
      } else if (record.status !== 'SINCRONIZADA') {
        const e = state.lastSyncError;
        if (e && !e.offline && e.status !== 401) {
          showError({
            title: 'Venda na fila: o ERP deu erro ao gravar',
            message: e.message,
            tech: e.tech,
            banner,
            help: 'A venda está guardada neste caixa e será enviada de novo sozinha. A NFC-e sai quando o ERP aceitar a venda. Se repetir, avise o suporte Consart.',
          });
        } else {
          toast(`${e?.status === 401 ? 'Sessão do ERP expirada' : 'Sem conexão com o ERP'}: venda na fila, a NFC-e sai ao sincronizar${trocoMsg}`, 'err');
        }
      } else {
        const p = nfceProblem(record.nfce);
        showError({ ...p, title: p.title, message: `A venda foi gravada no ERP, mas a NFC-e não foi autorizada.\n${p.message}`, banner });
      }
      if (shouldPrint) printReceipt(record);
      return;
    }

    toast(`${nonFiscal ? 'Venda concluída · cupom sem valor fiscal' : 'Venda concluída'}${trocoMsg}`, 'ok');
    if (shouldPrint) printReceipt(record);
    syncQueue();
  } finally {
    state.concluding = false;
  }
}

/** Imprime com a impressora e o papel dos Ajustes → Impressão deste caixa. */
function printDoc(html, config = state.config) {
  return window.pdv.printHtml({ html, printer: config.printer || null, paper: printSettings(config).paper });
}

async function printReceipt(record) {
  const authorized = record.nfce?.status === 'AUTORIZADA';
  const html = authorized
    ? buildDanfceHtml(record, record.nfce, state.config.nfce?.issuer || {}, state.config)
    : record.non_fiscal ? buildNonFiscalHtml(record, state.config) : buildReceiptHtml(record, state.config, nfceOn());
  const res = await printDoc(html);
  if (!res?.ok && res?.reason && res.reason !== 'cancelled') toast(`Não foi possível imprimir: ${res.reason}`, 'err');
}

/* ── Fechamento ────────────────────────────────────────────────────── */
async function closeCash() {
  if (state.queue.length) {
    await syncQueue();
    if (state.queue.length) return toast(`Ainda há ${state.queue.length} venda(s) na fila. Conecte ao ERP antes de fechar o caixa.`, 'err');
  }
  const s = state.summary;
  if (!s) return null;
  const counted = Object.fromEntries(PAYMENT_METHODS.map((m) => [m.code, state.counted?.[m.code] ?? s.expected[m.code] ?? 0]));
  openModal(`${modalHead('Fechar caixa?', `${esc(s.session.terminal)} · ${s.indicators.sales} vendas · ${money(s.indicators.total)}`)}
    <div class="fm"><span>Diferença total: <b>${money(Object.values(counted).reduce((a, b) => a + b, 0) - Object.values(s.expected).reduce((a, b) => a + b, 0))}</b></span>
    <label>Observação do fechamento</label><div class="in"><input id="cn" placeholder="Opcional"></div><div class="err" id="merr"></div></div>
    <div class="mf"><div class="btn" data-close>Voltar</div><div class="sp"></div><div class="btn pri big" id="cf">${icon('lock', 18, '#fff')} Fechar caixa</div></div>`, { width: 520 });
  $('#cf').addEventListener('click', async () => {
    const res = await api('POST', `/api/pdv/caixa/${s.session.session_id}/fechar`, { counted, notes: $('#cn').value });
    if (!res.ok) { $('#merr').textContent = apiErrorText(res, 'Não foi possível fechar o caixa'); return; }
    await printDoc(buildClosingHtml(res.data.data, counted, state.config));
    state.session = null;
    await window.pdv.write('session', null);
    closeModal();
    toast('Caixa fechado.', 'ok');
    logout();
  });
  return null;
}

async function printClosing() {
  const s = state.summary;
  if (!s) return;
  const counted = Object.fromEntries(PAYMENT_METHODS.map((m) => [m.code, state.counted?.[m.code] ?? s.expected[m.code] ?? 0]));
  await printDoc(buildClosingHtml(s, counted, state.config));
}

/* ── Login e configuração ──────────────────────────────────────────── */
function renderLogin() {
  $('#modal').innerHTML = '';
  $('#root').innerHTML = `<div class="lg"><div class="lgl"><div class="lgb">${logo(88)}<div><div class="w1">CONSART</div><div class="w2">STARTER</div><div class="w3">FRENTE DE CAIXA</div></div></div>
    <h2>Venda rápida, conectada<br>ao seu ERP.</h2>
    <ul><li>${icon('zap', 18, '#86efac')}Leitor de código de barras e atalhos de teclado</li><li>${icon('wifi', 18, '#86efac')}Continua vendendo sem internet e sincroniza depois</li><li>${icon('shield', 18, '#86efac')}Cada venda baixa o estoque no Consart ERP</li><li>${icon('chart', 18, '#86efac')}Abertura, sangria e fechamento de caixa conferidos</li></ul>
    <div class="lgf">${esc(state.config.storeName || 'Consart Starter')} · ${esc(state.config.terminal || '')} · v${esc(state.version || '1.0.0')}</div></div>
    <div class="lgr"><form class="lgc" id="lf"><h3>Entrar no caixa</h3><p>Use seu usuário do PDV cadastrado no ERP.</p>
      <label>Operador</label><div class="in">${icon('user', 18, '#64748b')}<input name="username" autocomplete="username" value="${esc(localStorage.getItem('pdv-last-user') || '')}"></div>
      <label>Senha</label><div class="in">${icon('lock', 18, '#64748b')}<input name="password" type="password" autocomplete="current-password"></div>
      <label>Caixa</label><div class="in">${icon('store', 18, '#64748b')}<span>${esc(state.config.terminal)} · ${esc(state.config.storeName || 'Loja')}</span><span class="sp"></span><span class="mut" id="cfg" style="cursor:pointer">${icon('settings', 16)}</span></div>
      <button class="btn pri big w">Entrar <kbd>Enter</kbd></button><div class="err" id="lerr"></div>
      <div class="lgs" id="lst"><span class="chip"><i style="background:#94a3b8"></i>Verificando ERP…</span><span class="mut">Catálogo: ${num(state.catalog.length)} produtos${state.catalogAt ? ` · ${hhmm(state.catalogAt)}` : ''}</span></div></form></div></div>`;
  const form = $('#lf');
  form.querySelector(localStorage.getItem('pdv-last-user') ? '[name=password]' : '[name=username]').focus();
  $('#cfg').addEventListener('click', () => openSettings());
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const { username, password } = Object.fromEntries(new FormData(form).entries());
    if (!username || !password) { $('#lerr').textContent = 'Informe usuário e senha.'; return; }
    $('#lerr').textContent = '';
    const res = await api('POST', '/api/pdv/auth/login', { username, password, terminal: state.config.terminal });
    if (res.ok) {
      state.token = res.data.token;
      state.user = res.data.user;
      await window.pdv.rememberLogin({ username, password, user: res.data.user });
    } else if (res.offline) {
      const user = await window.pdv.offlineLogin({ username, password });
      if (!user) { $('#lerr').textContent = 'Sem conexão com o ERP e este usuário ainda não entrou neste caixa.'; return; }
      state.user = user;
      state.token = null;
      toast('Entrou sem internet. As vendas ficam na fila até o ERP voltar.', 'err');
    } else {
      $('#lerr').textContent = res.status === 401 ? (res.data?.message || 'Usuário ou senha inválidos.') : apiErrorText(res, 'Não foi possível entrar');
      return;
    }
    localStorage.setItem('pdv-last-user', username);
    afterLogin();
  });
  api('GET', '/api/pdv/health').then((r) => {
    const el = $('#lst .chip');
    if (el) el.outerHTML = `<span class="chip ${r.ok ? 'ok' : 'off'}"><i></i>${r.ok ? 'ERP online' : 'ERP fora do ar'}</span>`;
  });
}

// admin = administrador que abriu os ajustes (openSettings); sem ele, Liberações e Registro não aparecem
async function showSetup(firstRun, tab = 'caixa', admin = null) {
  const printers = await window.pdv.printers().catch(() => []);
  const c = state.config;
  const pr = printSettings(c);
  const fontOpts = [[9, 'Bem pequena'], [10, 'Pequena'], [11, 'Normal'], [12, 'Grande'], [13, 'Maior'], [14, 'Bem grande']];
  openModal(`${modalHead(firstRun ? 'Configurar este caixa' : 'Ajustes do caixa', 'Fica salvo neste computador', !firstRun)}
    <div class="tabs" id="stabs"><span data-tab="caixa">${icon('store', 16)} Caixa</span><span data-tab="impressao">${icon('printer', 16)} Impressão</span>${admin ? `<span data-tab="liberacoes">${icon('shield', 16)} Liberações</span><span data-tab="registro">${icon('clock', 16)} Registro</span>` : ''}</div>
    <form class="fm" id="sf">
     <div class="tabp" data-tabp="caixa">
      <label>Chave do PDV</label><div class="in"><input name="activationKey" value="${esc(c.activationKey || '')}" placeholder="pdv_..." autocomplete="off" spellcheck="false"></div>
      <span class="hint">${c.activationKey && c.companyCnpj ? `Ativado para ${esc(c.storeName || '')} (CNPJ ${esc(fmtCnpj(c.companyCnpj))})${c.keyLabel ? ` · ${esc(c.keyLabel)}` : ''}.` : 'Peça a chave à Consart. Ela traz os dados da empresa e o endereço do ERP.'}</span>
      <details ${c.apiUrl && !c.activationKey ? 'open' : ''}><summary class="hint" style="cursor:pointer">Sem chave: informar o endereço do ERP</summary>
        <label>Endereço do ERP</label><div class="in"><input name="apiUrl" value="${esc(c.activationKey ? '' : c.apiUrl || '')}" placeholder="https://seu-erp.run.app"></div>
        <span class="hint">O mesmo endereço que você usa para abrir o Consart ERP no navegador. Só é usado sem chave.</span>
      </details>
      <label>Nome deste caixa</label><div class="in"><input name="terminal" value="${esc(c.terminal || 'CAIXA-01')}"></div>
      <label>Nome da loja (sai no cupom)</label><div class="in"><input name="storeName" value="${esc(c.storeName || '')}" placeholder="Vem da chave do PDV"></div>
      <label>CNPJ / endereço (sai no cupom)</label><div class="in"><input name="storeDoc" value="${esc(c.storeDoc || '')}"></div>
     </div>
     <div class="tabp prt" data-tabp="impressao">
      <div class="prf">
        <label>Impressora do cupom</label><div class="in"><select name="printer"><option value="">Perguntar ao imprimir</option>${printers.map((p) => `<option ${p.name === c.printer ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div>
        <label>Largura do papel</label>
        <div class="seg" id="ppaper">${[80, 58].map((w) => `<label class="${pr.paper === w ? 'on' : ''}"><input type="radio" name="print_paper" value="${w}" ${pr.paper === w ? 'checked' : ''}>${w} mm</label>`).join('')}</div>
        <div class="two">
          <div><label>Área de impressão</label><div class="in"><input name="print_width" type="number" step="0.5" min="30" max="80" value="${pr.width}"><span class="mut">mm</span></div></div>
          <div><label>Margem esquerda</label><div class="in"><input name="print_marginLeft" type="number" step="0.5" min="0" max="20" value="${pr.marginLeft}"><span class="mut">mm</span></div></div>
        </div>
        <span class="hint">Papel 80 mm imprime 72 mm · papel 58 mm imprime 48 mm. Se cortar à direita, diminua a área.</span>
        <div class="two">
          <div><label>Tamanho da letra</label><div class="in"><select name="print_fontSize">${fontOpts.map(([v, l]) => `<option value="${v}" ${pr.fontSize === v ? 'selected' : ''}>${l} (${v})</option>`).join('')}</select></div></div>
          <div><label>Espaço no final</label><div class="in"><input name="print_feed" type="number" step="1" min="0" max="40" value="${pr.feed}"><span class="mut">mm</span></div></div>
        </div>
        <span class="hint">Espaço no final: papel em branco antes do corte.</span>
        <div class="two">
          <div><label>Fonte</label><div class="in"><select name="print_font"><option value="sans" ${pr.font === 'sans' ? 'selected' : ''}>Arial (mais nítida)</option><option value="mono" ${pr.font === 'mono' ? 'selected' : ''}>Courier (antiga)</option></select></div></div>
          <div><label>Escurecer letra</label><div class="in"><select name="print_dark"><option value="normal" ${pr.dark === 'normal' ? 'selected' : ''}>Normal</option><option value="forte" ${pr.dark === 'forte' ? 'selected' : ''}>Forte (negrito)</option><option value="maxima" ${pr.dark === 'maxima' ? 'selected' : ''}>Máxima</option></select></div></div>
        </div>
        <span class="hint">Letra clara ou falhada: use Arial e Escurecer Forte ou Máxima.</span>
        <div class="prb"><span class="btn" id="ptest">${icon('printer', 16)} Imprimir teste</span><span class="btn" id="pdef">Voltar ao padrão</span></div>
        <span class="hint" id="pmsg"></span>
      </div>
      <div class="prv"><div class="prvh">Prévia do cupom</div><div class="prvb"><iframe id="pframe" title="Prévia do cupom" sandbox=""></iframe></div><div class="prvf" id="pinfo"></div></div>
     </div>
     ${admin ? releasesTab() + auditTab() : ''}
      <div class="err" id="serr"></div></form>
    <div class="mf">${firstRun ? '' : '<div class="btn" data-close>Cancelar</div>'}<div class="sp"></div><button class="btn pri big" form="sf">Salvar</button></div>`, { width: admin ? 940 : 820, lock: firstRun });

  const showTab = (t) => {
    $('#modal').querySelectorAll('[data-tab]').forEach((el) => el.classList.toggle('on', el.dataset.tab === t));
    $('#modal').querySelectorAll('[data-tabp]').forEach((el) => { el.style.display = el.dataset.tabp === t ? '' : 'none'; });
  };
  $('#stabs').addEventListener('click', (e) => { const t = e.target.closest('[data-tab]'); if (t) showTab(t.dataset.tab); });
  showTab(tab);
  if (admin) {
    bindReleasesTab(admin);
    bindAuditTab();
  }

  // Ajustes de impressão do formulário (ainda não salvos), para a prévia e o teste
  const formPrint = () => {
    const f = Object.fromEntries(new FormData($('#sf')).entries());
    return {
      printer: f.printer || '',
      print: printSettings({ print: { paper: f.print_paper, width: f.print_width, marginLeft: f.print_marginLeft, fontSize: f.print_fontSize, feed: f.print_feed, font: f.print_font, dark: f.print_dark } }),
    };
  };
  const refreshPreview = () => {
    const fp = formPrint();
    const cfg = { ...state.config, ...fp };
    const fr = $('#pframe');
    if (!fr) return;
    const px = (mm) => Math.round((mm * 96) / 25.4);
    fr.style.width = `${px(fp.print.paper)}px`;
    fr.srcdoc = buildDanfceHtml(sampleReceiptSale(), sampleNfce(), { name: cfg.storeName || 'SUA LOJA', cnpj: cfg.companyCnpj || '', address: cfg.storeDoc || '' }, cfg)
      .replace('</style>', `html{background:#fff} body{outline:1px dashed #ef4444; outline-offset:0}</style>`);
    $('#pinfo').innerHTML = `Papel ${fp.print.paper} mm · impressão ${fp.print.width} mm${fp.print.marginLeft ? ` · margem ${fp.print.marginLeft} mm` : ''}<br><span class="mut">Linha vermelha = limite da área de impressão</span>`;
    $('#modal').querySelectorAll('#ppaper label').forEach((l) => l.classList.toggle('on', l.querySelector('input').checked));
  };
  $('#ppaper').addEventListener('change', (e) => {
    // Trocar o papel ajusta a área de impressão para o padrão daquele papel
    $('#sf').print_width.value = PRINT_PAPERS[Number(e.target.value)].width;
    refreshPreview();
  });
  $('#sf').addEventListener('input', () => { $('#serr').textContent = ''; refreshPreview(); });
  $('#pdef').addEventListener('click', () => {
    const f = $('#sf');
    const paper = Number(formPrint().print.paper);
    f.print_width.value = PRINT_PAPERS[paper].width; f.print_marginLeft.value = 0; f.print_fontSize.value = PRINT_DEFAULTS.fontSize; f.print_feed.value = PRINT_DEFAULTS.feed; f.print_font.value = PRINT_DEFAULTS.font; f.print_dark.value = PRINT_DEFAULTS.dark;
    refreshPreview();
  });
  $('#ptest').addEventListener('click', async () => {
    const cfg = { ...state.config, ...formPrint() };
    $('#pmsg').textContent = 'Imprimindo teste…';
    const r = await printDoc(buildPrintTestHtml(cfg), cfg).catch(() => ({ ok: false }));
    $('#pmsg').textContent = r.ok ? 'Teste enviado. Confira se as bordas e a régua saíram inteiras.' : `Não imprimiu${r.reason ? ` (${r.reason})` : ''}. Confira a impressora.`;
  });
  refreshPreview();

  $('#sf').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (admin) {
      // Antes da ativação: liberações valem mesmo sem internet
      const next = readReleasesTab();
      if (next.error) { showTab('liberacoes'); $('#serr').textContent = next.error; return; }
      await saveReleases(next.value, admin);
    }
    const data = Object.fromEntries(new FormData($('#sf')).entries());
    data.print = formPrint().print;
    for (const k of Object.keys(data)) if (k.startsWith('print_')) delete data[k];
    data.activationKey = String(data.activationKey || '').trim();
    data.apiUrl = String(data.apiUrl || '').trim().replace(/\/+$/, '');
    data.terminal = String(data.terminal || '').trim().toUpperCase() || 'CAIXA-01';
    if (data.activationKey) {
      $('#serr').textContent = 'Ativando…';
      const r = await window.pdv.activate({ key: data.activationKey, fiscalUrl: state.config.fiscalUrl });
      if (!r.ok) { showTab('caixa'); $('#serr').textContent = r.status === 401 ? 'Chave inválida ou revogada.' : apiErrorText(r, 'A Consart não ativou a chave'); return; }
      const activated = configFromActivation(r.data);
      if (!activated.apiUrl) { $('#serr').textContent = 'Chave válida, mas a empresa ainda não tem o endereço do ERP cadastrado na Consart.'; return; }
      // Nome da loja e CNPJ vêm da ativação, a menos que o operador tenha digitado outros
      Object.assign(data, activated, {
        storeName: data.storeName && data.storeName !== c.storeName ? data.storeName : activated.storeName,
        storeDoc: data.storeDoc && data.storeDoc !== c.storeDoc ? data.storeDoc : activated.storeDoc,
      });
    } else {
      if (!/^https?:\/\//.test(data.apiUrl)) { $('#serr').textContent = 'Informe a chave do PDV ou o endereço completo do ERP, começando com https://'; return; }
      Object.assign(data, { companyCnpj: '', keyLabel: '', activatedAt: '' });
    }
    state.config = { ...state.config, ...data };
    await window.pdv.write('config', state.config);
    const r = await api('GET', '/api/pdv/health');
    if (!r.ok) { $('#serr').textContent = 'Salvo, mas o ERP não respondeu nesse endereço. Confira e tente de novo.'; return; }
    state.lockModal = false;
    closeModal();
    toast('Configuração salva.', 'ok');
    if (state.user) render(); else renderLogin();
  });
}

function logout() {
  state.user = null;
  state.token = null;
  state.summary = null;
  clearSale();
  closeModal();
  renderLogin();
}

setInterval(() => {
  if (state.user && state.token && state.queue.length) syncQueue();
  else if (state.user && state.token) api('GET', '/api/pdv/health').then(renderHeaderOnly);
}, SYNC_INTERVAL_MS);

window.pdv.info().then((i) => { state.version = i.version; }).catch(() => {});
boot();

/* Erro inesperado na tela do caixa: aparece com o motivo, em vez de o botão "não fazer nada" */
window.addEventListener('error', (e) => {
  if (!e.message) return;
  console.error(e.error || e.message);
  toast(`Erro inesperado no caixa: ${e.message}. Se repetir, envie esta mensagem ao suporte Consart.`, 'err');
});
window.addEventListener('unhandledrejection', (e) => {
  const msg = e.reason?.message || String(e.reason || '');
  console.error(e.reason);
  toast(`Erro inesperado no caixa: ${msg || 'sem descrição'}. Se repetir, envie esta mensagem ao suporte Consart.`, 'err');
});
