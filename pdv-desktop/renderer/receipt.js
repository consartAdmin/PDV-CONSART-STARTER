// ╔══════════════════════════════════════════════════════════════════════╗
// ║ receipt.js — Cupom 80 mm e resumo de fechamento (HTML para impressão)║
// ╚══════════════════════════════════════════════════════════════════════╝

function receiptMoney(v) {
  return Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/*
 * Unidade fracionada (0,350), sempre com 3 casas: vem da caixa "Fracionada" do cadastro de
 * Unidades do ERP, junto com o catálogo (unit_fractions: { KG: true, UN: false }).
 * Unidade fora da lista, ou ERP antigo que não manda a lista: só o quilo é fracionado.
 */
const KG_UNITS = new Set(['KG', 'KGS', 'KILO', 'KILOS', 'QUILO', 'QUILOS', 'QUILOGRAMA', 'QUILOGRAMAS']);
const unitKey = (unit) => String(unit || '').trim().toUpperCase();
const isKg = (unit) => KG_UNITS.has(unitKey(unit).replace(/\.+$/, ''));
let unitFractions = {};
const setUnitFractions = (map) => { unitFractions = map && typeof map === 'object' ? map : {}; };
const isFractional = (unit) => unitFractions[unitKey(unit)] ?? isKg(unit);
/* Unidade marcada no ERP para vender só inteiro: recusa 0,5 */
const wholeOnly = (unit) => unitFractions[unitKey(unit)] === false;

/* Valor da linha em centavos: mesma conta do ERP e da NFC-e, que arredondam item por item. */
const lineGross = (it) => Math.round((Number(it.quantity || 0) * Number(it.unit_price || 0) + Number.EPSILON) * 100) / 100;

/* Total de unidades: item fracionado (0,350 KG) conta como 1. */
const countUnits = (items) => Math.round(items.reduce((s, it) => s + (isFractional(it.unit) ? 1 : Number(it.quantity || 0)), 0) * 1000) / 1000;

function receiptQty(it) {
  return Number(it.quantity || 0).toLocaleString('pt-BR', { minimumFractionDigits: isFractional(it.unit) ? 3 : 2, maximumFractionDigits: 3 });
}

function receiptEsc(s) {
  return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

/* Ajustes de impressão (Ajustes → Impressão). Ficam em config.print neste computador. */
const PRINT_PAPERS = { 80: { width: 72 }, 58: { width: 48 } };
const PRINT_DEFAULTS = { paper: 80, width: 72, marginLeft: 0, fontSize: 11, feed: 4, font: 'sans', dark: 'forte' };
/* Fontes do cupom. Courier New é fina demais em impressora térmica (sai clara e falhada). */
const PRINT_FONTS = { sans: "Arial, 'Helvetica Neue', Helvetica, sans-serif", mono: "'Courier New', Courier, monospace" };
/* Escurecer: peso da letra e um contorno de 0,25 px que engrossa o traço na térmica. */
const PRINT_DARK = { normal: { weight: 400, stroke: 0 }, forte: { weight: 700, stroke: 0 }, maxima: { weight: 700, stroke: 0.25 } };

function printSettings(config) {
  const p = { ...PRINT_DEFAULTS, ...((config && config.print) || {}) };
  const num = (v, min, max, def) => { const n = Number(String(v).replace(',', '.')); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def; };
  const paper = Number(p.paper) === 58 ? 58 : 80;
  return {
    paper,
    width: num(p.width, 30, paper, PRINT_PAPERS[paper].width),
    marginLeft: num(p.marginLeft, 0, 20, 0),
    fontSize: num(p.fontSize, 8, 16, 11),
    feed: num(p.feed, 0, 40, 4),
    font: PRINT_FONTS[p.font] ? p.font : 'sans',
    dark: PRINT_DARK[p.dark] ? p.dark : 'forte',
  };
}

/* O conteúdo começa na margem esquerda configurada e nunca passa da área de impressão:
   linhas longas (URL, chave, descrição) quebram dentro da largura em vez de sair do papel. */
function receiptCss(config) {
  const p = printSettings(config);
  const d = PRINT_DARK[p.dark];
  return `
  @page { size: ${p.paper}mm auto; margin: 0 }
  * { box-sizing: border-box; color: #000 !important; -webkit-print-color-adjust: exact; print-color-adjust: exact }
  html { margin: 0; padding: 0 }
  body { width: ${p.width}mm; margin: 0 0 0 ${p.marginLeft}mm; padding: 2mm 0 ${p.feed}mm; font-family: ${PRINT_FONTS[p.font]}; font-size: ${p.fontSize}px; font-weight: ${d.weight}; ${d.stroke ? `-webkit-text-stroke: ${d.stroke}px #000;` : ''} -webkit-font-smoothing: none; text-rendering: geometricPrecision; overflow-wrap: anywhere; word-break: break-word }
  h1 { font-size: 1.27em; text-align: center; margin: 0 }
  .c { text-align: center } .r { text-align: right; white-space: nowrap } .b { font-weight: ${d.weight > 400 ? 900 : 700} }
  hr { border: none; border-top: ${d.weight > 400 ? 1.5 : 1}px dashed #000; margin: 6px 0 }
  table { width: 100%; border-collapse: collapse } td { vertical-align: top; padding: 1px 0 } td + td { padding-left: 1mm }
  .big { font-size: 1.36em; font-weight: ${d.weight > 400 ? 900 : 700} }
  .sm { font-size: .86em } .key { font-size: .9em; letter-spacing: .2px }
`;
}

function receiptDelivery(sale) {
  const d = sale.delivery;
  if (!d || !(Number(sale.freight) > 0)) return '';
  const street = `${d.street || ''}, ${d.number || 'S/N'}${d.complement ? ` - ${d.complement}` : ''}`;
  const zip = String(d.zip || '').replace(/^(\d{5})(\d{3})$/, '$1-$2');
  return `<hr><div class="c b sm">ENTREGA A DOMICÍLIO</div>
    <div class="sm">${receiptEsc(d.name || sale.customer_name || '')}</div>
    <div class="sm">${receiptEsc(street)}</div>
    <div class="sm">${receiptEsc(d.district || '')} · ${receiptEsc(d.city || '')}/${receiptEsc(d.state || '')}${zip ? ` · CEP ${receiptEsc(zip)}` : ''}</div>`;
}

function buildReceiptHtml(sale, config, nfceEnabled = false) {
  const lines = sale.items.map((it, i) => `
    <tr><td colspan="3">${String(i + 1).padStart(3, '0')} ${receiptEsc(it.product_code)} ${receiptEsc(it.description)}${it.grade_name ? ` - ${receiptEsc(it.grade_name)}` : ''}</td></tr>
    <tr><td>${receiptQty(it)} ${receiptEsc(it.unit)} x ${receiptMoney(it.unit_price)}</td>
        <td class="r">${it.discount ? '-' + receiptMoney(it.discount) : ''}</td>
        <td class="r">${receiptMoney(lineGross(it) - (it.discount || 0))}</td></tr>`).join('');
  const pays = sale.payments.map((p) => `<tr><td>${receiptEsc(p.label || p.method)}</td><td class="r">${receiptMoney(p.amount)}</td></tr>`).join('');
  const when = new Date(sale.sold_at).toLocaleString('pt-BR');

  return `<!doctype html><html><head><meta charset="utf-8"><style>${receiptCss(config)}</style></head><body>
    <h1>${receiptEsc(config.storeName || 'BH3 DISTRIBUIDORA')}</h1>
    <div class="c">${receiptEsc(config.storeDoc || '')}</div>
    <hr><div class="c b">CUPOM NÃO FISCAL</div>
    <div class="c">Venda ${receiptEsc(sale.number)} · ${receiptEsc(config.terminal)} · ${when}</div>
    <div class="c">Operador: ${receiptEsc(sale.operator_name)}</div>
    ${sale.customer_doc ? `<div class="c">CPF/CNPJ: ${receiptEsc(sale.customer_doc)}</div>` : ''}
    ${receiptDelivery(sale)}
    <hr><table>${lines}</table><hr>
    <table>
      <tr><td>Subtotal</td><td class="r">${receiptMoney(sale.subtotal)}</td></tr>
      ${sale.discount_total ? `<tr><td>Descontos</td><td class="r">-${receiptMoney(sale.discount_total)}</td></tr>` : ''}
      ${Number(sale.freight) > 0 ? `<tr><td>Frete</td><td class="r">+${receiptMoney(sale.freight)}</td></tr>` : ''}
      <tr><td class="big">TOTAL R$</td><td class="r big">${receiptMoney(sale.total)}</td></tr>
    </table><hr>
    <table>${pays}<tr><td class="b">Troco</td><td class="r b">${receiptMoney(sale.change)}</td></tr></table>
    <hr><div class="c">Documento sem valor fiscal</div>
    ${nfceEnabled ? `<div class="c b">NFC-e ${sale.nfce?.status && sale.nfce.status !== 'PENDENTE' ? `não autorizada (${receiptEsc(sale.nfce.status)})` : 'pendente'}: será emitida pelo ERP. Reimprima pela tela Vendas.</div>` : ''}
    <div class="c">Consart Starter · Consart ERP</div>
  </body></html>`;
}

const PAY_LABEL = { DINHEIRO: 'Dinheiro', PIX: 'PIX', DEBITO: 'Cartão de Débito', CREDITO: 'Cartão de Crédito', OUTROS: 'Outros' };

function formatKey(key) {
  return String(key || '').replace(/(\d{4})(?=\d)/g, '$1 ');
}

function formatDoc(doc) {
  const d = String(doc || '').replace(/\D/g, '');
  if (d.length === 11) return d.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4');
  if (d.length === 14) return d.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, '$1.$2.$3/$4-$5');
  return d;
}

/** DANFE NFC-e (80 mm) no leiaute do Manual de Especificações Técnicas do DANFE NFC-e. */
function buildDanfceHtml(sale, nfce, issuer, config) {
  const homolog = nfce.environment !== 'producao';
  const items = sale.items.map((it, i) => `
    <tr><td colspan="3">${String(i + 1).padStart(3, '0')} ${receiptEsc(it.product_code)} ${receiptEsc(it.description)}${it.grade_name ? ` - ${receiptEsc(it.grade_name)}` : ''}</td></tr>
    <tr><td>${receiptQty(it)} ${receiptEsc(it.unit)} x ${receiptMoney(it.unit_price)}</td><td class="r">${it.discount ? '-' + receiptMoney(it.discount) : ''}</td>
        <td class="r">${receiptMoney(lineGross(it) - (it.discount || 0))}</td></tr>`).join('');
  const qty = sale.items.length;
  const pays = sale.payments.map((p) => `<tr><td>${receiptEsc(PAY_LABEL[p.method] || p.label || p.method)}</td><td class="r">${receiptMoney(p.amount)}</td></tr>`).join('');
  const issued = nfce.issued_at ? new Date(nfce.issued_at).toLocaleString('pt-BR') : new Date(sale.sold_at).toLocaleString('pt-BR');
  const authorized = nfce.authorized_at ? new Date(nfce.authorized_at).toLocaleString('pt-BR') : '';
  const doc = String(sale.customer_doc || '').replace(/\D/g, '');

  return `<!doctype html><html><head><meta charset="utf-8"><style>${receiptCss(config)}
    .qr { width: 34mm; height: 34mm; margin: 4px auto } .qr svg { width: 100%; height: 100% }
    </style></head><body>
    <div class="c b">${receiptEsc(issuer.name || config.storeName || '')}</div>
    <div class="c sm">CNPJ: ${receiptEsc(formatDoc(issuer.cnpj))}${issuer.ie ? ` · IE: ${receiptEsc(issuer.ie)}` : ''}</div>
    <div class="c sm">${receiptEsc(issuer.address || '')}${issuer.city ? ` · ${receiptEsc(issuer.city)}` : ''}</div>
    <hr><div class="c b sm">Documento Auxiliar da Nota Fiscal de Consumidor Eletrônica</div>
    ${homolog ? '<div class="c b">EMITIDA EM AMBIENTE DE HOMOLOGAÇÃO – SEM VALOR FISCAL</div>' : ''}
    <hr><table><tr><td class="b" colspan="3">Cód / Descrição</td></tr>
      <tr><td class="b">Qtde Un x Vl Unit</td><td class="r b">Desc</td><td class="r b">Total</td></tr>${items}</table><hr>
    <table>
      <tr><td>Qtde. total de itens</td><td class="r">${qty}</td></tr>
      <tr><td>Valor total R$</td><td class="r">${receiptMoney(sale.subtotal)}</td></tr>
      ${sale.discount_total ? `<tr><td>Descontos R$</td><td class="r">-${receiptMoney(sale.discount_total)}</td></tr>` : ''}
      ${Number(sale.freight) > 0 ? `<tr><td>Frete R$</td><td class="r">+${receiptMoney(sale.freight)}</td></tr>` : ''}
      <tr><td class="big">Valor a pagar R$</td><td class="r big">${receiptMoney(sale.total)}</td></tr>
    </table><hr>
    <table><tr><td class="b">FORMA DE PAGAMENTO</td><td class="r b">VALOR PAGO R$</td></tr>${pays}
      <tr><td>Troco R$</td><td class="r">${receiptMoney(sale.change)}</td></tr></table><hr>
    <div class="c b sm">Consulte pela Chave de Acesso em</div>
    <div class="c sm">${receiptEsc(nfce.url_chave || '')}</div>
    <div class="c key">${receiptEsc(formatKey(nfce.key))}</div><hr>
    <div class="c sm">${doc ? `CONSUMIDOR - ${doc.length === 11 ? 'CPF' : 'CNPJ'} ${receiptEsc(formatDoc(doc))}` : 'CONSUMIDOR NÃO IDENTIFICADO'}</div>${receiptDelivery(sale)}<hr>
    <div class="c b sm">NFC-e nº ${receiptEsc(String(nfce.number).padStart(9, '0'))} Série ${receiptEsc(String(nfce.series).padStart(3, '0'))} ${receiptEsc(issued)}</div>
    <div class="c sm">Protocolo de autorização: ${receiptEsc(nfce.protocol || '')}</div>
    <div class="c sm">Data de autorização: ${receiptEsc(authorized)}</div>
    <div class="qr">${nfce.qr_svg || ''}</div>
    ${homolog ? '<div class="c b">EMITIDA EM AMBIENTE DE HOMOLOGAÇÃO – SEM VALOR FISCAL</div>' : ''}
    <div class="c sm">Venda ${receiptEsc(sale.number)} · Operador: ${receiptEsc(sale.operator_name)}</div>
    <div class="c sm">Consart Starter · Consart ERP</div>
  </body></html>`;
}

/** Cupom sem valor fiscal (80 mm): venda concluída pelo botão F8, sem NFC-e. */
function buildNonFiscalHtml(sale, config) {
  const lines = sale.items.map((it, i) => `
    <tr><td colspan="3">${String(i + 1).padStart(3, '0')} ${receiptEsc(it.product_code)} ${receiptEsc(it.description)}${it.grade_name ? ` - ${receiptEsc(it.grade_name)}` : ''}</td></tr>
    <tr><td>${receiptQty(it)} ${receiptEsc(it.unit)} x ${receiptMoney(it.unit_price)}</td>
        <td class="r">${it.discount ? '-' + receiptMoney(it.discount) : ''}</td>
        <td class="r">${receiptMoney(lineGross(it) - (it.discount || 0))}</td></tr>`).join('');
  const pays = sale.payments.map((p) => `<tr><td>${receiptEsc(PAY_LABEL[p.method] || p.label || p.method)}</td><td class="r">${receiptMoney(p.amount)}</td></tr>`).join('');
  const when = new Date(sale.sold_at).toLocaleString('pt-BR');
  const qtd = countUnits(sale.items);
  return `<!doctype html><html><head><meta charset="utf-8"><style>${receiptCss(config)}
    .box { border: 1.5px solid #000; padding: 4px 0; margin: 6px 0; text-align: center }
    .box b { display: block; font-size: 1.27em; letter-spacing: .5px }</style></head><body>
    <h1>${receiptEsc(config.storeName || '')}</h1>
    <div class="c sm">${receiptEsc(config.storeDoc || '')}</div>
    <div class="box"><b>CUPOM SEM VALOR FISCAL</b><span class="sm">NÃO É DOCUMENTO FISCAL</span></div>
    <table>
      <tr><td>Venda nº</td><td class="r b">${receiptEsc(sale.number)}</td></tr>
      <tr><td>Data/hora</td><td class="r">${when}</td></tr>
      <tr><td>Caixa</td><td class="r">${receiptEsc(config.terminal)}</td></tr>
      <tr><td>Operador</td><td class="r">${receiptEsc(sale.operator_name)}</td></tr>
      <tr><td>Cliente</td><td class="r">${receiptEsc(sale.customer_name || 'Consumidor final')}</td></tr>
      ${sale.customer_doc ? `<tr><td>CPF/CNPJ</td><td class="r">${receiptEsc(sale.customer_doc)}</td></tr>` : ''}
    </table>
    ${receiptDelivery(sale)}
    <hr><table><tr><td class="b">Cód / Descrição</td><td></td><td></td></tr>
    <tr><td class="b">Qtde Un x Vl Unit</td><td class="r b">Desc</td><td class="r b">Total</td></tr>${lines}</table><hr>
    <table>
      <tr><td>Qtde. de itens</td><td class="r">${sale.items.length} (${Number(qtd).toLocaleString('pt-BR', { maximumFractionDigits: 3 })} un.)</td></tr>
      <tr><td>Subtotal</td><td class="r">${receiptMoney(sale.subtotal)}</td></tr>
      ${sale.discount_total ? `<tr><td>Descontos</td><td class="r">-${receiptMoney(sale.discount_total)}</td></tr>` : ''}
      ${Number(sale.freight) > 0 ? `<tr><td>Frete</td><td class="r">+${receiptMoney(sale.freight)}</td></tr>` : ''}
      <tr><td class="big">TOTAL R$</td><td class="r big">${receiptMoney(sale.total)}</td></tr>
    </table><hr>
    <table><tr><td class="b">FORMA DE PAGAMENTO</td><td class="r b">VALOR R$</td></tr>${pays}<tr><td>Troco</td><td class="r">${receiptMoney(sale.change)}</td></tr></table>
    <div class="box"><b>NÃO É DOCUMENTO FISCAL</b><span class="sm">Não substitui a NFC-e · Não vale como comprovante fiscal</span></div>
    <div class="c">Obrigado pela preferência!</div>
    <div class="c sm" style="margin-top:4px">Consart Starter · Consart ERP</div>
  </body></html>`;
}

function buildClosingHtml(summary, counted, config) {
  const rows = Object.keys(summary.expected).map((k) => `
    <tr><td>${receiptEsc(k)}</td><td class="r">${receiptMoney(summary.expected[k])}</td><td class="r">${receiptMoney(counted[k])}</td></tr>`).join('');
  const MOV = { SANGRIA: 'Sangria', SUPRIMENTO: 'Suprimento', ESTORNO: 'Estorno (cancelada)', DEVOLUCAO: 'Devolução' };
  const mov = summary.movements.map((m) => `<tr><td>${receiptEsc(MOV[m.movement_type] || m.movement_type)}${m.payment_method && MOV[m.movement_type] && !['SANGRIA', 'SUPRIMENTO'].includes(m.movement_type) ? ` ${receiptEsc(PAY_LABEL[m.payment_method] || m.payment_method)}` : ''}</td><td class="r">${m.movement_type === 'SUPRIMENTO' ? '' : '-'}${receiptMoney(m.amount)}</td></tr>`).join('');
  const s = summary.session;
  return `<!doctype html><html><head><meta charset="utf-8"><style>${receiptCss(config)}</style></head><body>
    <h1>FECHAMENTO DE CAIXA</h1>
    <div class="c">${receiptEsc(config.storeName || 'BH3')} · ${receiptEsc(s.terminal)}</div>
    <div class="c">Aberto ${new Date(s.opened_at).toLocaleString('pt-BR')} por ${receiptEsc(s.operator_name)}</div>
    <div class="c">Fechado ${new Date().toLocaleString('pt-BR')}</div><hr>
    <div>Vendas: ${summary.indicators.sales} · Canceladas: ${summary.indicators.canceled}</div>
    <div>Faturamento: R$ ${receiptMoney(summary.indicators.total)}</div><hr>
    <table><tr><td class="b">Forma</td><td class="r b">Sistema</td><td class="r b">Contado</td></tr>${rows}</table><hr>
    <table><tr><td>Fundo de troco</td><td class="r">${receiptMoney(s.opening_amount)}</td></tr>${mov}</table><hr>
    <div class="c">Assinatura: ______________________</div>
  </body></html>`;
}

/**
 * Comprovante de venda salva (80 mm), impresso toda vez que a venda é salva.
 * Mostra quando a venda foi criada, cada inclusão com data/hora e marca o que entrou agora.
 */
function buildParkedReceiptHtml(p, config) {
  const at = (d) => (d ? new Date(d).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
  const lineTotal = (it) => lineGross(it) - Number(it.discount || 0);
  const saves = Array.isArray(p.saves) && p.saves.length ? p.saves : [{ at: p.saved_at }];
  const groups = new Map();
  for (const it of p.cart) {
    const when = it.added_at || p.created_at || p.saved_at;
    const key = String(when || '').slice(0, 16);
    if (!groups.has(key)) groups.set(key, { when, items: [] });
    groups.get(key).items.push(it);
  }
  const lastSave = saves.length > 1 ? saves[saves.length - 2].at : null;
  let n = 0;
  const blocks = [...groups.values()].sort((a, b) => String(a.when).localeCompare(String(b.when))).map((g) => {
    const isNew = Boolean(lastSave) && String(g.when) > String(lastSave);
    const sub = g.items.reduce((s, it) => s + lineTotal(it), 0);
    return `<tr><td colspan="3" class="b" style="padding-top:4px">${isNew ? '&gt;&gt; ' : ''}Incluído em ${at(g.when)}${isNew ? ' (NOVO)' : ''}</td></tr>
      ${g.items.map((it) => { n += 1; return `
      <tr><td colspan="3">${String(n).padStart(3, '0')} ${receiptEsc(it.product_code)} ${receiptEsc(it.description)}${it.grade_name ? ` - ${receiptEsc(it.grade_name)}` : ''}</td></tr>
      <tr><td>${receiptQty(it)} ${receiptEsc(it.unit)} x ${receiptMoney(it.unit_price)}</td>
          <td class="r">${it.discount ? '-' + receiptMoney(it.discount) : ''}</td>
          <td class="r">${receiptMoney(lineTotal(it))}</td></tr>`; }).join('')}
      <tr><td colspan="2" class="sm">Subtotal desta inclusão</td><td class="r sm">${receiptMoney(sub)}</td></tr>`;
  }).join('');
  const subtotal = p.cart.reduce((s, it) => s + lineGross(it), 0);
  const itemDisc = p.cart.reduce((s, it) => s + Number(it.discount || 0), 0);
  const disc = itemDisc + Number(p.saleDiscount || 0);
  const qtd = countUnits(p.cart);
  const c = p.customer || {};
  return `<!doctype html><html><head><meta charset="utf-8"><style>${receiptCss(config)}
    .box { border: 1.5px solid #000; padding: 4px 0; margin: 6px 0; text-align: center }
    .box b { display: block; font-size: 1.18em; letter-spacing: .5px }</style></head><body>
    <h1>${receiptEsc(config.storeName || '')}</h1>
    <div class="c sm">${receiptEsc(config.storeDoc || '')}</div>
    <div class="box"><b>COMPROVANTE DE VENDA SALVA</b><span class="sm">NÃO É DOCUMENTO FISCAL · PAGAMENTO PENDENTE</span></div>
    <table>
      <tr><td>Venda salva</td><td class="r b">${receiptEsc(String(p.id || '').slice(0, 8).toUpperCase())}</td></tr>
      <tr><td>Identificação</td><td class="r b">${receiptEsc(p.label || '')}</td></tr>
      ${c.name ? `<tr><td>Cliente</td><td class="r">${receiptEsc(c.name)}${c.id ? ` (cód. ${receiptEsc(c.id)})` : ''}</td></tr>` : ''}
      ${c.doc ? `<tr><td>CPF/CNPJ</td><td class="r">${receiptEsc(formatDoc(c.doc))}</td></tr>` : ''}
      ${c.phone ? `<tr><td>Telefone</td><td class="r">${receiptEsc(c.phone)}</td></tr>` : ''}
      <tr><td>Criada em</td><td class="r">${at(p.created_at || p.saved_at)}</td></tr>
      <tr><td>Salva em</td><td class="r b">${at(p.saved_at)}</td></tr>
      ${saves.length > 1 ? `<tr><td>Atualização</td><td class="r">${saves.length}ª vez salva</td></tr>` : ''}
      <tr><td>Caixa</td><td class="r">${receiptEsc(p.terminal || config.terminal || '')}</td></tr>
      ${(() => { const l = (p.links || []).filter((x) => x.confirmed_at).pop(); return l ? `<tr><td>Cliente confirmou</td><td class="r">${at(l.confirmed_at)}${l.confirmed_name ? `<br>${receiptEsc(l.confirmed_name)}` : ''}</td></tr>` : ''; })()}
      <tr><td>Operador</td><td class="r">${receiptEsc(saves[saves.length - 1]?.operator_name || p.operator_name || '')}</td></tr>
    </table>
    ${p.notes ? `<hr><div>Obs.: ${receiptEsc(p.notes)}</div>` : ''}
    ${receiptDelivery({ freight: p.freight, delivery: p.delivery, customer_name: c.name })}
    <hr><table>${blocks}</table><hr>
    <table>
      <tr><td>Qtde. de itens</td><td class="r">${p.cart.length} (${Number(qtd).toLocaleString('pt-BR', { maximumFractionDigits: 3 })} un.)</td></tr>
      <tr><td>Subtotal</td><td class="r">${receiptMoney(subtotal)}</td></tr>
      ${disc ? `<tr><td>Descontos</td><td class="r">-${receiptMoney(disc)}</td></tr>` : ''}
      ${Number(p.freight) > 0 ? `<tr><td>Frete</td><td class="r">+${receiptMoney(p.freight)}</td></tr>` : ''}
      <tr><td class="big">TOTAL R$</td><td class="r big">${receiptMoney(subtotal - disc + (Number(p.freight) || 0))}</td></tr>
    </table>
    <div class="box"><b>NÃO É DOCUMENTO FISCAL</b><span class="sm">A NFC-e é emitida quando a venda for concluída e paga</span></div>
    <div class="c" style="margin-top:14px">______________________________</div>
    <div class="c sm">Assinatura do cliente</div>
    <div class="c sm" style="margin-top:4px">Consart Starter · Consart ERP</div>
  </body></html>`;
}

/**
 * Página de teste da impressora (Ajustes → Impressão → Imprimir teste).
 * A moldura marca a área de impressão configurada: se as duas bordas e a régua
 * inteira saem no papel, nada do cupom vai ser cortado.
 */
function buildPrintTestHtml(config) {
  const p = printSettings(config);
  const ticks = [];
  for (let mm = 0; mm <= p.width; mm += 5) {
    const big = mm % 10 === 0;
    if (mm < p.width) ticks.push(`<i style="left:${mm}mm;height:${big ? 3 : 1.6}mm"></i>${big && mm && mm < p.width - 3 ? `<em style="left:${mm}mm">${mm}</em>` : ''}`);
  }
  ticks.push(`<i style="right:0;height:4mm"></i>`);
  const chars = Math.floor((p.width * 96) / 25.4 / (p.fontSize * (p.font === 'mono' ? 0.6 : 0.56)));
  const ruler = Array.from({ length: chars }, (_, i) => String((i + 1) % 10)).join('');
  const sample = sampleReceiptSale();
  return `<!doctype html><html><head><meta charset="utf-8"><style>${receiptCss(config)}
    .frame { border: 1px solid #000; padding: 2mm 1mm; margin: 2mm 0 }
    .rul { position: relative; height: 7mm; border-bottom: 1px solid #000 }
    .rul i { position: absolute; bottom: 0; width: 0; border-left: 1px solid #000 }
    .rul i:last-of-type { border-left: none; border-right: 1px solid #000 }
    .rul em { position: absolute; top: 0; transform: translateX(-50%); font-style: normal; font-size: .8em }
    .ruler { white-space: nowrap; overflow: hidden; letter-spacing: 0 }</style></head><body>
    <h1>TESTE DE IMPRESSÃO</h1>
    <div class="c sm">${receiptEsc(config.printer || 'Impressora padrão')}</div>
    <div class="frame">
      <table>
        <tr><td>Papel</td><td class="r">${p.paper} mm</td></tr>
        <tr><td>Área de impressão</td><td class="r">${p.width} mm</td></tr>
        <tr><td>Margem esquerda</td><td class="r">${p.marginLeft} mm</td></tr>
        <tr><td>Tamanho da letra</td><td class="r">${p.fontSize}</td></tr>
        <tr><td>Fonte / escurecer</td><td class="r">${p.font === 'mono' ? 'Courier' : 'Arial'} · ${p.dark}</td></tr>
      </table>
    </div>
    <div class="rul">${ticks.join('')}</div>
    <div class="ruler">${ruler}</div>
    <table><tr><td class="b">&lt;&lt; ESQUERDA</td><td class="r b">DIREITA &gt;&gt;</td></tr></table>
    <hr>
    <div class="c sm">As duas bordas da moldura, a régua até ${p.width} e a palavra DIREITA têm que sair inteiras.</div>
    <div class="c sm">Cortou à direita: diminua a área de impressão (ou a margem).</div>
    <div class="c sm">Cortou à esquerda: aumente a margem esquerda.</div>
    <hr>
    <table>
      <tr><td colspan="3">001 ${receiptEsc(sample.items[0].product_code)} ${receiptEsc(sample.items[0].description)}</td></tr>
      <tr><td>1,00 UN x 56,25</td><td class="r"></td><td class="r">56,25</td></tr>
      <tr><td class="big">Valor a pagar R$</td><td></td><td class="r big">56,25</td></tr>
      <tr><td>Troco R$</td><td></td><td class="r">0,00</td></tr>
    </table>
    <div class="c sm">https://hportalsped.fazenda.mg.gov.br/portalnfce</div>
    <div class="c key">3126 1210 7519 6200 0136 6500 1000 0000 0516 3644 8705</div>
    <hr><div class="c sm">Consart Starter · Consart ERP</div>
  </body></html>`;
}

/** Venda de exemplo para a prévia do cupom nos Ajustes de impressão. */
function sampleReceiptSale() {
  return {
    number: 'CAIXA-01-000002', operator_name: 'admin', sold_at: new Date().toISOString(), customer_doc: '',
    items: [{ product_code: '001002', description: 'ACABAMENTO ACRILICO STARTPRO 1L', quantity: 1, unit: 'UN', unit_price: 56.25, discount: 0 }],
    payments: [{ method: 'DINHEIRO', amount: 56.25 }], subtotal: 56.25, discount_total: 0, total: 56.25, change: 0,
  };
}

function sampleNfce() {
  return {
    environment: 'homologacao', number: 5, series: 1, protocol: '131260001201384', issued_at: new Date().toISOString(), authorized_at: new Date().toISOString(),
    url_chave: 'https://hportalsped.fazenda.mg.gov.br/portalnfce', key: '31261210751962000136650010000000051636448705',
    qr_svg: '<svg viewBox="0 0 10 10"><rect width="10" height="10" fill="#fff" stroke="#000" stroke-width=".3"/><path d="M1 1h3v3H1zM6 1h3v3H6zM1 6h3v3H1zM5 5h1v1H5zM7 6h2v1H7zM6 8h1v1H6z" fill="#000"/></svg>',
  };
}

/* ── Cancelamento e devolução (80/58 mm) ─────────────────────────────── */
const REFUND_PRINT = { DINHEIRO: 'Dinheiro', PIX: 'PIX', DEBITO: 'Estorno cartão de débito', CREDITO: 'Estorno cartão de crédito', OUTROS: 'Outros', VALE_TROCA: 'Vale-troca' };

function receiptHeader(config) {
  const issuer = (config.nfce && config.nfce.issuer) || {};
  return `<h1>${receiptEsc(issuer.name || config.storeName || '')}</h1>
    <div class="c sm">${issuer.cnpj ? `CNPJ ${receiptEsc(formatDoc(issuer.cnpj))}` : receiptEsc(config.storeDoc || '')}</div>`;
}

/** Comprovante de cancelamento da NFC-e (ou da venda sem valor fiscal). */
function buildCancelHtml(sale, config) {
  const c = sale.cancel || {};
  const n = sale.nfce || {};
  const fiscal = Boolean(c.fiscal && n.key);
  const homolog = fiscal && n.environment !== 'producao';
  const pays = (sale.payments || []).map((p) => `<tr><td>${receiptEsc(PAY_LABEL[p.method] || p.label || p.method)}</td><td class="r">${receiptMoney(p.amount)}</td></tr>`).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><style>${receiptCss(config)}</style></head><body>
    ${receiptHeader(config)}<hr>
    <div class="c big">${fiscal ? 'CANCELAMENTO DE NFC-e' : 'VENDA CANCELADA'}</div>
    ${homolog ? '<div class="c b">EMITIDA EM AMBIENTE DE HOMOLOGAÇÃO – SEM VALOR FISCAL</div>' : ''}
    ${!fiscal ? '<div class="c sm">Não é documento fiscal</div>' : ''}<hr>
    <table>
      ${fiscal ? `<tr><td>NFC-e nº</td><td class="r">${receiptEsc(String(n.number).padStart(9, '0'))} Série ${receiptEsc(String(n.series ?? '').padStart(3, '0'))}</td></tr>` : ''}
      <tr><td>Venda</td><td class="r">${receiptEsc(sale.number)}</td></tr>
      <tr><td>Vendida em</td><td class="r">${new Date(sale.sold_at).toLocaleString('pt-BR')}</td></tr>
      <tr><td>Cancelada em</td><td class="r">${new Date(c.at || Date.now()).toLocaleString('pt-BR')}</td></tr>
      ${c.protocol ? `<tr><td>Protocolo</td><td class="r">${receiptEsc(c.protocol)}</td></tr>` : ''}
      <tr><td class="b">Valor estornado</td><td class="r b">R$ ${receiptMoney(sale.total)}</td></tr>
    </table>
    <table>${pays}</table><hr>
    <div>Motivo: ${receiptEsc(c.reason || '')}</div>
    ${c.restock === false ? '<div class="sm">Itens NÃO voltaram ao estoque.</div>' : ''}
    ${fiscal ? `<hr><div class="c key">${receiptEsc(formatKey(n.key))}</div>` : ''}<hr>
    <table><tr><td>${receiptEsc(config.terminal || '')}</td><td class="r">Operador: ${receiptEsc(c.by || sale.operator_name || '')}</td></tr></table>
    <div class="c sm" style="margin-top:4px">Consart Starter · Consart ERP</div>
  </body></html>`;
}

/** Comprovante de devolução de mercadoria (com assinatura do cliente). */
function buildReturnHtml(sale, ret, config) {
  const nfe = ret.nfe || null;
  const homolog = nfe && nfe.environment !== 'producao';
  const lines = (ret.items || []).map((it) => `
    <tr><td colspan="2">${receiptEsc(it.product_code)} ${receiptEsc(it.description || '')}${it.grade_name ? ` - ${receiptEsc(it.grade_name)}` : ''}</td></tr>
    <tr><td>${receiptQty(it)} ${receiptEsc(it.unit || 'UN')} x ${receiptMoney(it.unit_price)}</td><td class="r">${receiptMoney(it.total)}</td></tr>`).join('');
  const doc = String(ret.customer_doc || '').replace(/\D/g, '');
  const n = sale.nfce || {};
  return `<!doctype html><html><head><meta charset="utf-8"><style>${receiptCss(config)}
    .box { border: 1.5px solid #000; padding: 4px 0; margin: 6px 0; text-align: center } .box b { display: block; font-size: 1.27em }</style></head><body>
    ${receiptHeader(config)}<hr>
    <div class="c big">DEVOLUÇÃO DE MERCADORIA</div>
    ${homolog ? '<div class="c b">EMITIDA EM AMBIENTE DE HOMOLOGAÇÃO – SEM VALOR FISCAL</div>' : ''}
    ${!nfe ? '<div class="c sm">Não é documento fiscal</div>' : ''}<hr>
    <table>
      ${nfe ? `<tr><td>NF-e devolução</td><td class="r">nº ${receiptEsc(String(nfe.number).padStart(6, '0'))} Série ${receiptEsc(String(nfe.series ?? '').padStart(3, '0'))}</td></tr>` : ''}
      ${n.number && !sale.non_fiscal ? `<tr><td>Ref. NFC-e</td><td class="r">${receiptEsc(String(n.number).padStart(9, '0'))}</td></tr>` : ''}
      <tr><td>Venda</td><td class="r">${receiptEsc(sale.number)} · ${new Date(sale.sold_at).toLocaleDateString('pt-BR')}</td></tr>
      <tr><td>Data</td><td class="r">${new Date(ret.finished_at || ret.created_at || Date.now()).toLocaleString('pt-BR')}</td></tr>
    </table>
    ${ret.customer_name || doc ? `<div>Cliente: ${receiptEsc(ret.customer_name || '')}${doc ? `<br>${doc.length === 14 ? 'CNPJ' : 'CPF'} ${receiptEsc(formatDoc(doc))}` : ''}</div>` : ''}<hr>
    <table>${lines}</table><hr>
    <table><tr><td class="big">DEVOLVIDO R$</td><td class="r big">${receiptMoney(ret.total)}</td></tr>
      <tr><td>Forma</td><td class="r">${receiptEsc(REFUND_PRINT[ret.refund_method] || ret.refund_method)}</td></tr></table>
    ${ret.refund_method === 'VALE_TROCA' && ret.credit_code ? `<div class="box"><b>VALE-TROCA ${receiptEsc(ret.credit_code)}</b><span>R$ ${receiptMoney(ret.total)} para a próxima compra</span></div>` : ''}<hr>
    <div>Motivo: ${receiptEsc(ret.reason || '')}</div>
    ${ret.authorized_by ? `<div class="sm">Autorizado por: ${receiptEsc(ret.authorized_by)}</div>` : ''}
    ${nfe && nfe.key ? `<hr><div class="c sm">Chave da NF-e</div><div class="c key">${receiptEsc(formatKey(nfe.key))}</div>` : ''}<hr>
    <div class="c" style="font-weight:normal">Recebi os valores acima.<br><br><br>______________________________<br>Assinatura do cliente</div><hr>
    <table><tr><td>${receiptEsc(config.terminal || '')}</td><td class="r">Operador: ${receiptEsc(ret.operator_name || '')}</td></tr></table>
    <div class="c sm" style="margin-top:4px">Consart Starter · Consart ERP</div>
  </body></html>`;
}
