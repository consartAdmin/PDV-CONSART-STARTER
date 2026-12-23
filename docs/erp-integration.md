# Integração com o Consart ERP

O caixa conversa com o backend do ERP (`backend/` no repositório do ERP — BH3). No `server.js` do ERP:

```js
app.use('/api/pdv-logins', pdvLoginsRoutes);          // cadastro de usuários do PDV
app.use('/api/pdv', pdvStarterRoutes);                // API usada pelo caixa
app.use('/api/reports/pdv-sales', pdvSalesReportRoutes); // relatório de vendas do PDV
```

## API do caixa (`/api/pdv`)

| Método | Rota | Uso |
| --- | --- | --- |
| POST | `/auth/login` | `{ username, password, terminal }` → token (14 h) |
| GET | `/health` | Checagem de conexão (sem token) |
| GET | `/config` | Configuração da loja/caixa |
| GET | `/usuarios` | Usuários ativos do PDV (só `admin`), para Ajustes → Liberações (PDV 1.23.0) |
| GET | `/catalogo?limit=&offset=` | Produtos para o catálogo offline |
| GET | `/clientes?q=` | Busca de clientes (Salvar venda) |
| POST | `/vendas-salvas/comprovantes` | Gera o link do comprovante da venda salva |
| GET | `/vendas-salvas/comprovantes/status?tokens=` | Confirmações dos clientes |
| GET/POST | `/r/:código`, `/r/:código/confirmar` | Página pública do comprovante (sem token) |
| GET | `/caixa/atual?terminal=` | Sessão de caixa aberta |
| POST | `/caixa/abrir` | `{ terminal, opening_amount, notes }` |
| POST | `/caixa/:id/movimentos` | `{ type: SANGRIA\|SUPRIMENTO, amount, reason }` |
| GET | `/caixa/:id/resumo` | Resumo para conferência |
| POST | `/caixa/:id/fechar` | `{ counted: { DINHEIRO: 0, ... }, notes }` |
| POST | `/vendas` | Envia venda (idempotente por `pdv_uuid`) |
| GET | `/vendas?session_id=&limit=` | Vendas da sessão |
| GET | `/vendas/:uuid/nfce` | Situação da NFC-e (com QR Code) |
| POST | `/vendas/:uuid/nfce` | Emite ou consulta de novo a NFC-e |
| POST | `/vendas/:uuid/cancelar` | `{ reason, restock }` cancela a venda (NFC-e na SEFAZ até 30 min) |
| GET | `/vendas/:uuid/devolucoes` | Itens que ainda podem voltar e devoluções feitas |
| POST | `/vendas/:uuid/devolucoes` | Devolução (NF-e de devolução), idempotente por `return_uuid` |

Todas, menos `auth/login`, `health` e `/r/:código`, exigem o token (`middleware/requirePdvAuth.js`).

### Cancelar NFC-e e Devolução (PDV 1.14.0)

O ERP anuncia `features.cancel` e `features.returns` (e `cancel_minutes`) em `GET /config`; sem isso o caixa não mostra os botões.

- **Cancelar** (`POST /vendas/:uuid/cancelar`): com NFC-e autorizada, envia o evento de cancelamento pela api-consart-fiscal (`POST /v1/nfce/:chave/cancel`, motivo de 15 a 255 caracteres) e só aceita até 30 minutos da autorização. Venda sem valor fiscal ou com NFC-e nunca autorizada cancela só no ERP. A venda fica `status = CANCELADA` (sai do fechamento), os itens voltam ao estoque (`productMovements` ENTRADA; homologação não mexe) e, se o caixa da venda já foi fechado, o estorno sai do caixa aberto (`pdvCashMovements` ESTORNO com `payment_method`).
- **Devolução** (`POST /vendas/:uuid/devolucoes`): `{ return_uuid, items: [{ item_number, quantity }], customer_name, customer_doc, reason, refund_method: DINHEIRO|PIX|DEBITO|CREDITO|OUTROS|VALE_TROCA, restock, session_id, terminal, authorizer: { username, password } }`. Operador comum precisa de usuário e senha de um `supervisor`/`admin`. Com NFC-e, emite NF-e modelo 55 de entrada (`operationType 0`, `purpose 4`, CFOP 1.202 ou 1.411 para ST, `referencedKeys` = chave da NFC-e) por `POST /v1/invoices`; só depois de autorizada o estoque volta e o valor sai do caixa (`pdvCashMovements` DEVOLUCAO). Vale-troca gera um código `VT-XXXXXX` e não sai do caixa. Tabela `pdvReturns`. Resposta 201 concluída, 202 SEFAZ processando (reenviar o mesmo `return_uuid`), 422 rejeitada.
- Tela "Controle do PDV" do ERP: aba "Cancelamentos, devoluções e sem valor fiscal".

### Cupom sem valor fiscal (PDV 1.9.0)

O botão **Cupom sem valor fiscal** (F8) conclui a venda sem NFC-e. O caixa envia `"fiscal": false`
em `POST /vendas`; o ERP grava a venda com `nfce_status = 'SEM_VALOR_FISCAL'`, baixa o estoque e
entra no caixa normalmente, mas nunca emite NFC-e para ela (`POST /vendas/:uuid/nfce` responde 409).
O resumo do caixa traz `indicators.non_fiscal`. O botão só fica ativo quando `GET /config`
responde `features.non_fiscal: true`, então o ERP precisa ser atualizado antes de usar.

### Tabela de preço do cliente (PDV 1.18.0)

O cadastro de clientes do ERP vincula cada cliente a uma tabela de preço
(`customerPriceTables`: `customer_id` → `price_id` de `prices`). Com `PRODUCT_PRICE_MODE`
diferente de `SINGLE` e mais de uma tabela ativa:

- `GET /catalogo` traz `price_tables: [{ price_id, name }]` e, em cada produto,
  `prices: { "<price_id>": preço }` das tabelas ativas além da padrão (`sale_price` continua sendo
  a tabela 1). O caixa guarda tudo no PC e continua vendendo sem internet.
- `GET /clientes` traz `price_id` e `price_table_name` de cada cliente.
- `GET /config` anuncia `features.price_tables: true`.

Ao escolher o cliente (F5 ou Salvar venda), o caixa troca os preços da venda para a tabela dele
e mostra "Tabela de preço: X" no quadro do cliente. Produto fora da tabela do cliente fica com o
preço padrão (a linha mostra "Preço padrão (fora da tabela)"). Tirar o cliente volta ao preço
padrão. Numa venda salva reaberta, os itens incluídos antes mantêm o preço da época. Cada item
enviado ao ERP leva `price_id` (null = preço padrão); o ERP grava o `unit_price` recebido.

**Unidade com tabela de preço (PDV 1.19.0).** No ERP, Produtos > Unidades pode vincular uma
unidade/código de barras a uma tabela (`productsBarCode.price_id`). O catálogo leva esse vínculo
em `barcodes[].price_id`. Ao vender essa unidade (bipando o código de barras ou escolhendo a
unidade), o caixa usa o preço dessa tabela vezes o fator, seja qual for a tabela do cliente; a
linha mostra "X (da unidade)". Sem preço nessa tabela, segue a regra do cliente/padrão.

### Salvar venda com cliente do ERP e datas das inclusões (PDV 1.10.0)

`GET /clientes?q=` busca clientes por nome, nome fantasia, CPF/CNPJ (só dígitos) ou código e
devolve até 20 `{ id, name, trade_name, doc, phone, city }`. O campo **Identificação** do modal
"Salvar venda" usa essa busca; o texto livre (placa, nº do pedido) continua valendo quando
nenhum cliente é escolhido. Cliente escolhido vai para a venda salva e, ao concluir, nome e
CPF/CNPJ seguem para a NFC-e como no F5.

A tabela de clientes é descoberta no `information_schema` na primeira busca
(`PDV_CUSTOMERS_TABLE`, senão `customers`, `clients`, `clientes`…), com as colunas mais comuns
de nome/documento/telefone. Sem tabela, a rota responde 501 e o caixa segue só com texto livre.
`GET /config` anuncia `features.customers: true`.

As vendas salvas continuam só no PC do caixa. Cada item guarda `added_at` (quando entrou na
venda) e a venda guarda `created_at`, `saved_at` (última vez) e `saves[]`. Ao reabrir uma venda
salva, os itens antigos mostram "Incluído dd/mm/aaaa hh:mm" e um produto bipado de novo entra em
linha nova, para não perder a data da primeira inclusão. Em **Salvas**, "Ver itens e datas"
agrupa os itens por inclusão.

Toda vez que a venda é salva, o caixa imprime um **comprovante de venda salva** (80 mm, não fiscal):
identificação, cliente, criada em, salva em, nº da atualização, itens agrupados por data/hora de
inclusão (os novos marcados "(NOVO)"), total e linha para assinatura do cliente. Em **Salvas** o
botão de impressora reimprime. A venda salva automaticamente ao abrir outra não imprime.

### Link para o cliente confirmar (PDV 1.10.0)

Venda salva = produtos retirados na conta; a NFC-e sai só no fechamento do mês. Ao salvar, o caixa
envia uma cópia do comprovante ao ERP da loja (`POST /vendas-salvas/comprovantes`, com token) e
recebe um link `GET /api/pdv/r/<código>` (público, código aleatório de 32 caracteres; só quem tem o
link abre). O operador envia pelo WhatsApp (celular do cadastro do cliente) ou copia o link. O
cliente vê os produtos agrupados por data de retirada, preenche **nome completo**, **CPF/CNPJ** (dígitos
verificados) e **assina no quadro**, e toca em **Confirmo** (`POST /r/<código>/confirmar`, formulário
`application/x-www-form-urlencoded`: o ERP precisa de `express.urlencoded`, com limite de ~1 MB para a
assinatura). O ERP grava nome, CPF/CNPJ, assinatura (PNG), data/hora, IP e navegador. A tela **Salvas** consulta
`GET /vendas-salvas/comprovantes/status?tokens=` e mostra *Aguardando* ou *Confirmado em…*.
Cada vez que a venda é salva de novo gera um link novo. Tabela: `public."pdvSavedReceipts"`
(criada sozinha). O link usa `PDV_PUBLIC_URL` se definida; senão, o endereço pelo qual o caixa
chamou o ERP mais `APP_BASE_PATH` (ex.: `erp.consart.com.br/sodiminas`; sem o prefixo o gateway
manda o link para o ERP padrão).

## Tabelas (criadas automaticamente pelos repositórios `*Schema`)

- `public.pdv_logins` — usuários do PDV (tela `/pdv_logins` no ERP)
- `public."pdvCashSessions"` — aberturas/fechamentos de caixa
- `public."pdvCashMovements"` — sangrias, suprimentos, estornos e devoluções (`payment_method`)
- `public."pdvReturns"` — devoluções de mercadoria (NF-e de devolução)
- `public."pdvSales"` / `public."pdvSalesItems"` — vendas e itens

Dados fiscais vêm de `productsFiscalV2 → fiscalClassificationV2 → fiscalProfileV2` (os mesmos da NF-e).

## Variáveis de ambiente do ERP usadas pelo PDV

| Variável | Uso |
| --- | --- |
| `JWT_SECRET` | Assinatura do token do caixa |
| `DB_NAME` | Banco do ERP |
| `PDV_COMPANY_NAME` | Nome da loja no cupom |
| `PDV_NFCE` | `off` desliga a emissão de NFC-e |
| `PDV_NFCE_WAIT_MS` | Tempo que o caixa espera a autorização |
| `PDV_PUBLIC_URL` | Endereço público do ERP para o link do comprovante (opcional) |
| `PDV_TIMEZONE` | Fuso das datas na página do comprovante (padrão America/Sao_Paulo) |
| `PDV_CUSTOMERS_TABLE` | Tabela de clientes para a busca do caixa (opcional; descoberta sozinha) |
| `NFE_API_KEY`, `EMPRESA_CNPJ`, `NFE_AMBIENTE` | Emissão pela api-consart-fiscal (`POST /v1/nfce`) |
| `PLUGNOTAS_API_KEY*` | Chaves legadas do emissor (relatório) |

## Dependências do ERP que não foram copiadas

`erp-backend/` importa módulos que continuam só no ERP:
`config/db.js`, `repositories/productsPrices/productsPrices.single.js` e
`repositories/productsStock/productsStock.manager.js`.

## Repositórios relacionados

- `consartAdmin/00000-ERP-INFINITY-34-363-337-0001-85` — ERP (origem)
- `consartAdmin/API-CONSART-FISCAL` — emissão de NFC-e/NF-e (CSC e certificado ficam lá)
