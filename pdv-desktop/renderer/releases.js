// ╔══════════════════════════════════════════════════════════════════════╗
// ║ Liberações deste caixa (Ajustes → Liberações e Registro)            ║
// ║ Alterar preço na venda, limite de desconto e quem autorizou o quê.  ║
// ╚══════════════════════════════════════════════════════════════════════╝
// Fica em config.releases, só neste computador. Sem configurar, o caixa segue como antes:
// ninguém altera preço e desconto não tem limite.

'use strict';

const ROLE_LABEL = { operator: 'Operador', supervisor: 'Supervisor', admin: 'Administrador' };
const PRICE_MODES = { blocked: 'Bloqueado', password: 'Liberado com senha', free: 'Liberado sem senha' };
const ABOVE_MODES = { password: 'Acima: pedir senha de supervisor', block: 'Acima: não permitir' };
const NO_LIMIT = { type: 'pct', max: null };
const CENT = 0.001; // folga para comparar valores já arredondados

const roleOf = (user) => {
  const role = String(user?.role || '').toLowerCase();
  return ROLE_LABEL[role] ? role : 'operator';
};
const isAdmin = (user) => roleOf(user) === 'admin';
const isBoss = (user) => ['supervisor', 'admin'].includes(roleOf(user));
const userKey = (username) => String(username || '').trim().toLowerCase();

function releases() {
  const r = state.config.releases || {};
  const limit = (l) => ({ type: l?.type === 'value' ? 'value' : 'pct', max: l?.max == null ? null : Number(l.max) });
  return {
    price: PRICE_MODES[r.price] ? r.price : 'blocked',
    above: ABOVE_MODES[r.above] ? r.above : 'password',
    roles: Object.fromEntries(Object.keys(ROLE_LABEL).map((k) => [k, limit(r.roles?.[k])])),
    users: Object.fromEntries(Object.entries(r.users || {}).map(([k, l]) => [userKey(k), { ...limit(l), name: l?.name || k }])),
  };
}

/* ── Registro (quem fez, quem autorizou) ───────────────────────────── */
// A venda só tem número ao concluir: até lá os registros apontam para state.saleRef.
function saleRef() {
  if (!state.saleRef) state.saleRef = crypto.randomUUID();
  return state.saleRef;
}

async function audit(entry) {
  try {
    await window.pdv.auditAppend({ at: new Date().toISOString(), terminal: state.config.terminal, user: state.user?.full_name || '—', ...entry });
  } catch (e) {
    console.error(e);
    toast('Não foi possível gravar no Registro deste caixa. Confira o espaço em disco.', 'err');
  }
}

/* ── Usuário e senha de quem autoriza ──────────────────────────────── */
// Não usa api(): senha errada responde 401, que lá encerraria a sessão do operador.
async function verifyUser(username, password) {
  if (!String(username || '').trim() || !password) return { error: 'Informe usuário e senha.' };
  const res = await window.pdv.api({ method: 'POST', url: '/api/pdv/auth/login', body: { username, password, terminal: state.config.terminal } });
  if (res.ok && res.data?.user) {
    await window.pdv.rememberLogin({ username, password, user: res.data.user });
    return { user: res.data.user, token: res.data.token };
  }
  if (res.offline || res.status === 404 || res.status >= 500) {
    const user = await window.pdv.offlineLogin({ username, password });
    return user ? { user } : { error: 'Sem conexão com o ERP. Sem internet, só vale a senha de quem já entrou neste caixa.' };
  }
  return { error: res.status === 401 ? 'Usuário ou senha inválidos.' : apiErrorText(res, 'Não foi possível conferir a senha') };
}

const authFields = (label) => `<div class="three auth" id="authbox"><div class="fld"><label>${icon('lock', 12)} ${label}</label><div class="in"><input name="authUser" autocomplete="off" spellcheck="false" placeholder="Usuário"></div></div>
  <div class="fld"><label>Senha</label><div class="in"><input name="authPass" type="password" autocomplete="off"></div></div></div>`;

/** Confere o supervisor digitado. Devolve { boss } ou { error }. */
async function authorizeBoss({ authUser, authPass }) {
  const r = await verifyUser(authUser, authPass);
  if (r.error) return r;
  if (!isBoss(r.user)) return { error: `${r.user.full_name} não é supervisor nem administrador.` };
  return { boss: r.user };
}

/* ── Entrada em Ajustes do caixa ───────────────────────────────────── */
// Administrador entra direto; os outros precisam do usuário e senha de um administrador.
function openSettings(tab = 'caixa') {
  if (isAdmin(state.user)) return showSetup(false, tab, { ...state.user, token: state.token });
  // Caixa novo, em que ninguém entrou ainda: libera para terminar a instalação
  if (!state.user && !localStorage.getItem('pdv-last-user')) return showSetup(false, tab);
  simpleForm({
    title: 'Ajustes do caixa',
    sub: 'Só o administrador da loja altera os ajustes',
    width: 460,
    fields: `<label>${icon('user', 12)} Usuário administrador</label><div class="in"><input name="username" autocomplete="off" spellcheck="false"></div>
      <label>${icon('lock', 12)} Senha</label><div class="in"><input name="password" type="password" autocomplete="off"></div>
      <span class="hint">É o mesmo usuário e senha do login do PDV.</span>`,
    okLabel: 'Entrar',
    onOk: async ({ username, password }) => {
      const r = await verifyUser(username, password);
      const error = r.error || (isAdmin(r.user) ? '' : `${r.user.full_name} não é administrador.`);
      await audit({ type: 'settings', what: 'Abrir Ajustes do caixa', target: '', detail: '', by: r.user?.full_name || username, denied: Boolean(error) });
      if (error) return error;
      await showSetup(false, tab, { ...r.user, token: r.token });
      return null;
    },
  });
  return null;
}

/* ── Alterar preço (duplo clique no unitário, ou item + M) ───────────── */
const priceChangeOn = () => releases().price !== 'blocked';

// O cursor fica sempre na busca, para o leitor de código de barras. Por isso o M só altera o preço logo
// depois de selecionar um item (clique ou setas) e com a busca vazia; no resto, é uma letra normal.
// Leitor que manda um código começando com M: a próxima tecla chega em poucos ms e o M volta para a busca.
const SCANNER_GAP_MS = 80;
let heldM = null;
document.addEventListener('mousedown', () => { state.priceKey = false; }, true);
document.addEventListener('keydown', (e) => {
  if (heldM) {
    clearTimeout(heldM.timer);
    const input = $('#scan');
    if (input) { input.focus(); input.value = heldM.key; }
    heldM = null;
    return;
  }
  if (['ArrowUp', 'ArrowDown', 'Shift', 'CapsLock'].includes(e.key)) return;
  const armed = state.priceKey;
  state.priceKey = false;
  if (!armed || !/^m$/i.test(e.key) || e.ctrlKey || e.altKey || e.metaKey || e.repeat) return;
  const typing = e.target.closest?.('input, textarea, select');
  if (!state.user || state.view !== 'venda' || $('#modal').innerHTML || !priceChangeOn() || !state.cart[state.selected]) return;
  if (typing && (typing.id !== 'scan' || typing.value)) return;
  e.preventDefault();
  e.stopPropagation();
  heldM = { key: e.key, timer: setTimeout(() => { heldM = null; showPriceChange(); }, SCANNER_GAP_MS) };
}, true);

function showPriceChange(i = state.selected) {
  if (!priceChangeOn()) return toast('Alterar preço não está liberado neste caixa.');
  const it = state.cart[i];
  if (!it) return toast('Selecione um item (setas ↑ ↓) para alterar o preço.');
  const needAuth = releases().price === 'password' && !isBoss(state.user);
  simpleForm({
    title: 'Alterar preço',
    sub: `${esc(it.description)} · Cód. ${esc(it.product_code)}`,
    width: 500,
    fields: `<div class="was"><span>Preço atual</span><b>${money(it.unit_price)} por ${esc(it.unit)}</b></div>
      ${it.price_from != null ? `<div class="was"><span>Preço original</span><b>${money(it.price_from)}</b></div>` : ''}
      <label>Novo preço unitário (só nesta venda)</label><div class="in"><span class="mut">R$</span><input name="price" inputmode="decimal" autocomplete="off" value="${it.unit_price.toFixed(2).replace('.', ',')}"></div>
      ${needAuth ? authFields('Supervisor') : ''}`,
    okLabel: needAuth ? 'Autorizar e alterar' : 'Alterar preço',
    onOk: async (data) => {
      const price = round2(parseMoney(data.price));
      if (!(price > 0)) return 'Informe um preço maior que zero.';
      if (price === it.unit_price) return 'O novo preço é igual ao atual.';
      const entry = { type: 'price', what: 'Preço alterado', target: it.description, detail: `${money(it.unit_price)} → ${money(price)}`, ref: saleRef() };
      let boss = null;
      if (needAuth) {
        const r = await authorizeBoss(data);
        if (r.error) {
          await audit({ ...entry, by: data.authUser, denied: true });
          return r.error;
        }
        boss = r.boss;
      }
      await audit({ ...entry, by: boss?.full_name || '' });
      const original = it.price_from ?? it.unit_price;
      it.unit_price = price;
      if (price === original) { delete it.price_from; delete it.price_by; } else { it.price_from = original; it.price_by = boss?.full_name || state.user.full_name; }
      it.discount = Math.min(it.discount || 0, lineGross(it));
      closeModal();
      render();
      return null;
    },
  });
  return null;
}

/* ── Limite de desconto ────────────────────────────────────────────── */
const limitOf = (user) => {
  const r = releases();
  return r.users[userKey(user?.username)] || r.roles[roleOf(user)] || NO_LIMIT;
};
const limitText = (l) => (l.max == null ? 'sem limite' : l.type === 'value' ? money(l.max) : `${num(l.max)}%`);
const pctOf = (amount, base) => (base > 0 ? (amount / base) * 100 : 0);

/** O desconto `amount` sobre `base` passa do limite? Em R$, o limite só vale para a soma da venda. */
function passes(limit, amount, base, isTotal) {
  if (limit.max == null || !(amount > 0)) return false;
  if (limit.type === 'value') return isTotal && amount > limit.max + CENT;
  return amount > round2((base * limit.max) / 100) + CENT;
}
const authCovers = (auth, amount, base) => Boolean(auth) && amount <= auth.amount + CENT && pctOf(amount, base) <= auth.pct + CENT;

/**
 * Descontos da venda acima do limite do usuário e ainda sem autorização.
 * draft = desconto em digitação: { item, amount } ou { sale: true, amount }.
 */
function discountExcess(limit, draft = null, { ignoreAuth = false } = {}) {
  const parts = state.cart.map((it) => {
    const amount = draft?.item === it ? draft.amount : it.discount || 0;
    return { it, amount, base: lineGross(it), auth: draft?.item === it ? null : it.discount_auth };
  });
  const base = round2(parts.reduce((s, p) => s + p.base, 0));
  const total = round2(parts.reduce((s, p) => s + p.amount, 0) + (draft?.sale ? draft.amount : state.saleDiscount));
  const over = (p, isTotal) => passes(limit, p.amount, p.base, isTotal) && (ignoreAuth || !authCovers(p.auth, p.amount, p.base));
  return {
    items: parts.filter((p) => over(p, false)),
    total: over({ amount: total, base, auth: state.discountAuth }, true) ? { amount: total, base } : null,
    amount: total,
    base,
  };
}
const hasExcess = (x) => x.items.length > 0 || Boolean(x.total);

/** Supervisor autoriza os descontos em `excess`, se couberem no limite dele. */
async function authorizeDiscount(data, excess) {
  const r = await authorizeBoss(data);
  if (r.error) return r;
  const limit = limitOf(r.boss);
  const tooMuch = excess.items.some((p) => passes(limit, p.amount, p.base, false)) || (excess.total && passes(limit, excess.amount, excess.base, true));
  return tooMuch ? { error: `Também passa do limite de ${r.boss.full_name} (${limitText(limit)}).` } : r;
}

function markAuthorized(excess, boss) {
  for (const p of excess.items) p.it.discount_auth = { by: boss.full_name, amount: p.amount, pct: pctOf(p.amount, p.base) };
  if (excess.total) state.discountAuth = { by: boss.full_name, amount: excess.amount, pct: pctOf(excess.amount, excess.base) };
}

function showDiscount() {
  if (!state.cart.length) return toast('Adicione itens antes de dar desconto.');
  const it = state.cart[state.selected];
  const t = cartTotals();
  const mine = limitOf(state.user);
  const { above } = releases();

  // Lê o formulário: { error } ou { draft, isItem, text }
  const read = ({ target, v }) => {
    const raw = String(v || '').trim();
    const isPct = raw.endsWith('%');
    const value = parseMoney(raw);
    if (!(value >= 0)) return { error: 'Valor inválido.' };
    const isItem = target === 'item' && Boolean(it);
    const base = isItem ? lineGross(it) : round2(t.subtotal - t.itemDiscounts);
    const amount = round2(isPct ? (base * value) / 100 : value);
    if (amount > base) return { error: isItem ? 'Desconto maior que o valor do item.' : 'Desconto maior que o valor da venda.' };
    return { draft: isItem ? { item: it, amount } : { sale: true, amount }, isItem, text: isPct ? `${num(value)}% (${money(amount)})` : money(amount) };
  };
  // Só interessa o que este desconto muda: o próprio item e o total da venda
  const excessOf = (r) => {
    if (r.error || !(r.draft.amount > 0)) return { items: [], total: null };
    const x = discountExcess(mine, r.draft);
    return { ...x, items: x.items.filter((p) => p.it === r.draft.item) };
  };

  simpleForm({
    title: 'Desconto',
    sub: `Total atual ${money(t.total)}${mine.max == null ? '' : ` · seu limite: ${limitText(mine)}`}`,
    width: 500,
    fields: `<label>Aplicar em</label><div class="in"><select name="target">${it ? `<option value="item">Item selecionado: ${esc(it.description)}</option>` : ''}<option value="sale" ${it ? '' : 'selected'}>Venda inteira</option></select></div>
      <label>Desconto (valor em R$ ou percentual, ex.: 5%)</label><div class="in"><input name="v" autocomplete="off" placeholder="0,00 ou 5%"></div>
      <div id="dover" hidden><div class="warnb">${icon('lock', 16)}<div><b>${mine.max === 0 ? 'Seu usuário não pode dar desconto.' : `Acima do seu limite de ${limitText(mine)}.`}</b><br>${above === 'password' ? 'Um supervisor precisa autorizar, dentro do limite dele.' : 'Diminua o desconto para continuar.'}</div></div>
      ${above === 'password' ? authFields('Supervisor') : ''}</div>`,
    okLabel: '<span id="dok">Aplicar</span>',
    onOk: async (data) => {
      const r = read(data);
      if (r.error) return r.error;
      const excess = excessOf(r);
      const over = hasExcess(excess);
      const entry = {
        type: 'discount', what: over ? 'Desconto acima do limite' : r.draft.amount > 0 ? 'Desconto' : 'Desconto retirado',
        target: r.isItem ? it.description : 'Venda inteira', detail: `${r.text}${over ? ` · limite ${limitText(mine)}` : ''}`, ref: saleRef(),
      };
      let boss = null;
      if (over) {
        const a = above === 'password' ? await authorizeDiscount(data, excess) : { error: `Desconto acima do seu limite de ${limitText(mine)}.` };
        if (a.error) {
          await audit({ ...entry, by: above === 'password' ? data.authUser : '', denied: true });
          return a.error;
        }
        boss = a.boss;
      }
      if (r.isItem) { it.discount = r.draft.amount; delete it.discount_auth; } else state.saleDiscount = r.draft.amount;
      if (boss) markAuthorized(excess, boss);
      await audit({ ...entry, by: boss?.full_name || '' });
      closeModal();
      render();
      return null;
    },
  });
  const form = $('#mf');
  const refresh = () => {
    const over = hasExcess(excessOf(read(Object.fromEntries(new FormData(form).entries()))));
    $('#dover').hidden = !over;
    $('#dok').textContent = over && above === 'password' ? 'Autorizar e aplicar' : 'Aplicar';
  };
  form.addEventListener('input', refresh);
  return null;
}

/**
 * Antes do pagamento: tirar item, diminuir quantidade ou abrir uma venda salva pode deixar o desconto
 * acima do limite sem ninguém ter autorizado. Devolve true quando pode seguir.
 */
function discountCleared(next) {
  const mine = limitOf(state.user);
  const excess = discountExcess(mine);
  if (!hasExcess(excess)) return true;
  const entry = { type: 'discount', what: 'Desconto acima do limite', target: 'Ao finalizar a venda', detail: `${money(excess.amount)} (${num(round2(pctOf(excess.amount, excess.base)))}%) · limite ${limitText(mine)}`, ref: saleRef() };
  if (releases().above !== 'password') {
    audit({ ...entry, by: '', denied: true });
    showError({ title: 'Desconto acima do limite', message: `Os descontos desta venda passam do seu limite de ${limitText(mine)}.`, help: 'Diminua o desconto (F4) e finalize de novo.' });
    return false;
  }
  simpleForm({
    title: 'Desconto acima do limite',
    sub: `Descontos da venda: ${money(excess.amount)} · seu limite: ${limitText(mine)}`,
    width: 500,
    fields: `<div class="warnb" style="margin-top:0">${icon('lock', 16)}<div>Um supervisor precisa autorizar os descontos desta venda para finalizar.</div></div>${authFields('Supervisor')}`,
    okLabel: 'Autorizar e continuar',
    onOk: async (data) => {
      const a = await authorizeDiscount(data, excess);
      await audit({ ...entry, by: a.boss?.full_name || data.authUser, denied: Boolean(a.error) });
      if (a.error) return a.error;
      markAuthorized(excess, a.boss);
      closeModal();
      next();
      return null;
    },
  });
  return false;
}

/* ── Aba Liberações ────────────────────────────────────────────────── */
const optionsOf = (map, value) => Object.entries(map).map(([k, l]) => `<option value="${k}" ${k === value ? 'selected' : ''}>${l}</option>`).join('');
const limitInputs = (l) => `<div class="in u"><select data-ltype>${optionsOf({ pct: '%', value: 'R$' }, l.type)}</select></div>
  <div class="in v"><input data-lmax inputmode="decimal" autocomplete="off" placeholder="Sem limite" value="${l.max == null ? '' : l.type === 'value' ? l.max.toFixed(2).replace('.', ',') : num(l.max)}"></div>`;
const userRow = (username = '', l = NO_LIMIT) => `<div class="lu csr" data-luser="${esc(username)}" data-name="${esc(l.name || '')}"><div class="ln"><div class="in n"><input data-lname autocomplete="off" spellcheck="false" placeholder="Escolha ou digite o nome" value="${esc(l.name || '')}">${icon('down', 14, '#64748b')}</div>${limitInputs(l)}<span class="btn sm dng" data-lrm title="Remover">${icon('trash', 14)}</span></div><div class="results" hidden></div></div>`;

function releasesTab() {
  const r = releases();
  return `<div class="tabp lib" data-tabp="liberacoes">
    <div class="top"><div><b>Alterar preço do produto na venda</b><p>Só naquela venda. O cadastro no ERP não muda.</p></div><div class="in"><select id="rprice">${optionsOf(PRICE_MODES, r.price)}</select></div></div>
    <div class="top"><div><b>Limite de desconto</b><p>Em %: por item e no total da venda. Em R$: soma dos descontos da venda.<br>O limite do usuário vale no lugar do limite do perfil.</p></div><div class="in"><select id="rabove">${optionsOf(ABOVE_MODES, r.above)}</select></div></div>
    <div class="cols"><div><h4>Por perfil</h4>${Object.entries(ROLE_LABEL).map(([k, l]) => `<div class="ln" data-lrole="${k}"><span>${l}</span>${limitInputs(r.roles[k])}</div>`).join('')}</div>
      <div><h4>Por usuário <span class="btn sm" id="ladd">${icon('plus', 14)} Usuário</span></h4><div id="lusers">${Object.entries(r.users).map(([k, l]) => userRow(k, l)).join('')}</div></div></div>
    <span class="hint">Campo vazio = sem limite. Zero = não pode dar desconto. Vale para este caixa.</span></div>`;
}

/** Usuários do PDV da loja: do ERP (com o token do administrador) e, sem ele, quem já entrou neste caixa. */
async function storeUsers(admin) {
  if (admin.token) {
    const res = await window.pdv.api({ method: 'GET', url: '/api/pdv/usuarios', token: admin.token });
    if (res.ok && Array.isArray(res.data?.data)) return { users: res.data.data, complete: true };
  }
  return { users: await window.pdv.knownUsers(), complete: false };
}

async function bindReleasesTab(admin) {
  const box = $('#lusers');
  let users = [];
  let complete = true;
  const plain = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const rowOf = (el) => el.closest('[data-luser]');
  const closeLists = () => box.querySelectorAll('.results').forEach((r) => { r.hidden = true; });
  // Lista do campo: todos ao abrir, filtrados pelo nome ou usuário digitado; quem já tem linha não repete
  const openList = (row, term = '') => {
    closeLists();
    const taken = new Set([...box.querySelectorAll('[data-luser]')].filter((r) => r !== row).map((r) => r.dataset.luser));
    const found = users.filter((u) => !taken.has(userKey(u.username)) && plain(`${u.full_name} ${u.username}`).includes(plain(term.trim())));
    const list = row.querySelector('.results');
    list.innerHTML = (found.map((u, i) => `<div class="res ${i ? '' : 'on'}" data-pick="${esc(userKey(u.username))}"><div class="pd"><b>${esc(u.full_name)}</b><span>${esc(u.username)} · ${ROLE_LABEL[roleOf(u)]}</span></div></div>`).join('') || '<div class="none">Nenhum usuário com esse nome.</div>')
      + (complete ? '' : '<div class="none">O ERP não enviou a lista: aqui só aparece quem já entrou neste caixa.</div>');
    list.hidden = false;
    row.scrollIntoView({ block: list.offsetHeight + row.offsetTop > box.clientHeight ? 'start' : 'nearest' });
    $('#serr').textContent = '';
  };
  const pick = (row, username) => {
    const u = users.find((x) => userKey(x.username) === username);
    if (!u) return;
    row.dataset.luser = username;
    row.dataset.name = u.full_name;
    row.querySelector('[data-lname]').value = u.full_name;
    closeLists();
    row.querySelector('[data-lmax]').focus();
  };

  $('#ladd').addEventListener('click', () => {
    box.insertAdjacentHTML('beforeend', userRow());
    box.lastElementChild.querySelector('[data-lname]').focus();
  });
  box.addEventListener('click', (e) => {
    if (e.target.matches('[data-lname]') && rowOf(e.target).querySelector('.results').hidden) openList(rowOf(e.target));
  });
  box.addEventListener('focusin', (e) => { if (e.target.matches('[data-lname]')) openList(rowOf(e.target)); });
  // mousedown: age antes de o campo perder o foco, a lista fechar e a linha sair do lugar
  box.addEventListener('mousedown', (e) => {
    if (e.target.closest('[data-lrm]')) {
      e.preventDefault();
      rowOf(e.target).remove();
      return;
    }
    const res = e.target.closest('[data-pick]');
    if (res) { e.preventDefault(); pick(rowOf(res), res.dataset.pick); }
  });
  box.addEventListener('focusout', (e) => {
    if (!e.target.matches('[data-lname]')) return;
    const row = rowOf(e.target);
    row.querySelector('.results').hidden = true;
    if (row.dataset.luser) e.target.value = row.dataset.name; // digitou sem escolher: volta o usuário da linha
  });
  box.addEventListener('input', (e) => { if (e.target.matches('[data-lname]')) openList(rowOf(e.target), e.target.value); });
  box.addEventListener('keydown', (e) => {
    if (!e.target.matches('[data-lname]')) return;
    const list = rowOf(e.target).querySelector('.results');
    const items = [...list.querySelectorAll('[data-pick]')];
    const at = items.findIndex((x) => x.classList.contains('on'));
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (list.hidden || !items.length) return;
      items[at].classList.remove('on');
      const next = items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length];
      next.classList.add('on');
      next.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') {
      e.preventDefault(); // Enter aqui escolhe o usuário, não salva os ajustes
      if (!list.hidden && items[at]) pick(rowOf(e.target), items[at].dataset.pick);
    } else if (e.key === 'Escape' && !list.hidden) {
      e.preventDefault();
      e.stopPropagation();
      closeLists();
    }
  });

  ({ users, complete } = await storeUsers(admin));
  // A lista chegou com o campo já aberto: mostra agora
  const active = document.activeElement;
  if (box.isConnected && box.contains(active) && active.matches('[data-lname]')) openList(rowOf(active), active.value);
}

/** Lê a aba. Devolve { value } ou { error }. */
function readReleasesTab() {
  const readLimit = (row, who) => {
    const type = row.querySelector('[data-ltype]').value;
    const raw = row.querySelector('[data-lmax]').value.trim();
    if (!raw) return { type, max: null };
    const max = parseMoney(raw);
    if (!/^(R\$)?\s*[\d.,]+\s*%?$/.test(raw) || (type === 'pct' && max > 100)) throw new Error(`Limite de desconto inválido: ${who}.`);
    return { type, max };
  };
  try {
    const roles = {};
    const users = {};
    document.querySelectorAll('[data-lrole]').forEach((row) => { roles[row.dataset.lrole] = readLimit(row, ROLE_LABEL[row.dataset.lrole]); });
    document.querySelectorAll('[data-luser]').forEach((row) => {
      const { luser: username, name } = row.dataset;
      if (!username) throw new Error('Escolha o usuário na lista em todas as linhas de "Por usuário", ou remova a linha vazia.');
      users[username] = { ...readLimit(row, name), name };
    });
    return { value: { price: $('#rprice').value, above: $('#rabove').value, roles, users } };
  } catch (e) {
    return { error: e.message };
  }
}

/** Grava as liberações e registra cada mudança em nome do administrador. */
async function saveReleases(next, admin) {
  const old = releases();
  const changes = [];
  const diff = (target, a, b) => { if (a !== b) changes.push({ target, detail: `${a} → ${b}` }); };
  diff('Alterar preço na venda', PRICE_MODES[old.price], PRICE_MODES[next.price]);
  diff('Desconto acima do limite', ABOVE_MODES[old.above], ABOVE_MODES[next.above]);
  for (const k of Object.keys(ROLE_LABEL)) diff(`Limite do ${ROLE_LABEL[k]}`, limitText(old.roles[k]), limitText(next.roles[k]));
  for (const k of new Set([...Object.keys(old.users), ...Object.keys(next.users)])) {
    diff(`Limite de ${(next.users[k] || old.users[k]).name}`, old.users[k] ? limitText(old.users[k]) : 'limite do perfil', next.users[k] ? limitText(next.users[k]) : 'limite do perfil');
  }
  state.config = { ...state.config, releases: next };
  await window.pdv.write('config', state.config);
  for (const c of changes) await audit({ type: 'release', what: 'Liberação alterada', ...c, user: admin.full_name, by: admin.full_name });
}

/* ── Aba Registro ──────────────────────────────────────────────────── */
const AUDIT_TYPES = { price: 'Preço', discount: 'Desconto', release: 'Liberações', settings: 'Entrada nos Ajustes' };
const AUDIT_PERIODS = { 1: 'Hoje', 7: 'Últimos 7 dias', 30: 'Últimos 30 dias', 0: 'Tudo' };
const AUDIT_ROWS = 300;

const auditTab = () => `<div class="tabp reg" data-tabp="registro">
  <div class="flt"><div class="in"><select id="aperiod">${optionsOf(AUDIT_PERIODS, '1')}</select></div><div class="in"><select id="auser"></select></div><div class="in"><select id="atype">${optionsOf({ '': 'Todas as ações', ...AUDIT_TYPES }, '')}</select></div><span class="sp"></span><span class="btn sm" id="aprint">${icon('printer', 14)} Imprimir</span></div>
  <div class="regt"><table class="tbl"><thead><tr><th>Quando</th><th>Quem fez</th><th>O que fez</th><th>De → para</th><th>Autorizado por</th><th>Venda</th></tr></thead><tbody id="arows"></tbody></table></div>
  <span class="hint" id="ahint"></span></div>`;

const auditBy = (e) => (e.denied ? `Não autorizado${e.by ? ` (${e.by})` : ''}` : e.by || (e.type === 'discount' ? 'Dentro do limite' : 'Sem senha'));

async function bindAuditTab() {
  const log = await window.pdv.auditRead();
  if (!$('#arows')) return;
  const saleNumbers = new Map(log.filter((e) => e.type === 'sale').map((e) => [e.ref, e.number]));
  const entries = log.filter((e) => AUDIT_TYPES[e.type]).reverse();
  $('#auser').innerHTML = optionsOf({ '': 'Todos os usuários', ...Object.fromEntries([...new Set(entries.map((e) => e.user))].sort().map((u) => [esc(u), esc(u)])) }, '');

  const filtered = () => {
    const days = Number($('#aperiod').value);
    const from = new Date();
    from.setHours(0, 0, 0, 0);
    from.setDate(from.getDate() - (days - 1));
    const user = $('#auser').value;
    const type = $('#atype').value;
    return entries.filter((e) => (!days || new Date(e.at) >= from) && (!user || e.user === user) && (!type || e.type === type));
  };
  const show = () => {
    const list = filtered();
    $('#arows').innerHTML = list.slice(0, AUDIT_ROWS).map((e) => `<tr><td class="nw">${when(e.at)}</td><td>${esc(e.user)}</td><td><b>${esc(e.what)}</b>${e.target ? `<br><span class="mut">${esc(e.target)}</span>` : ''}</td><td>${esc(e.detail)}</td><td>${e.denied ? `<b class="no">${esc(auditBy(e))}</b>` : esc(auditBy(e))}</td><td class="nw">${esc(saleNumbers.get(e.ref) || '—')}</td></tr>`).join('')
      || '<tr><td colspan="6" class="mut" style="text-align:center;padding:28px">Nada registrado neste período.</td></tr>';
    $('#ahint').textContent = `${list.length > AUDIT_ROWS ? `Mostrando os ${AUDIT_ROWS} mais recentes de ${list.length}. ` : ''}O registro não pode ser apagado pelo PDV. Mostra o que foi feito neste caixa.`;
  };
  ['#aperiod', '#auser', '#atype'].forEach((s) => $(s).addEventListener('change', show));
  $('#aprint').addEventListener('click', async () => {
    const list = filtered().slice(0, AUDIT_ROWS);
    if (!list.length) return toast('Nada para imprimir neste período.');
    const r = await printDoc(buildAuditHtml(list, saleNumbers, AUDIT_PERIODS[$('#aperiod').value], state.config)).catch(() => ({ ok: false }));
    if (!r?.ok && r?.reason !== 'cancelled') toast(`Não foi possível imprimir${r?.reason ? `: ${r.reason}` : ''}.`, 'err');
    return null;
  });
  show();
}

function buildAuditHtml(list, saleNumbers, period, config) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>${receiptCss(config)}</style></head><body>
    <h1>REGISTRO DO CAIXA</h1>
    <div class="c">${receiptEsc(config.storeName || '')} · ${receiptEsc(config.terminal || '')}</div>
    <div class="c">${receiptEsc(period)} · impresso ${when(new Date())}</div><hr>
    ${list.map((e) => `<div>${when(e.at)} · ${receiptEsc(e.user)}</div><div class="b">${receiptEsc(e.what)}</div>${e.target ? `<div>${receiptEsc(e.target)}</div>` : ''}${e.detail ? `<div>${receiptEsc(e.detail)}</div>` : ''}<div>Autorizado por: ${receiptEsc(auditBy(e))}</div>${saleNumbers.get(e.ref) ? `<div>Venda ${receiptEsc(saleNumbers.get(e.ref))}</div>` : ''}<hr>`).join('')}
  </body></html>`;
}
