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

Todas, menos `auth/login`, `health` e `/r/:código`, exigem o token (`middleware/requirePdvAuth.js`).

### Cupom sem valor fiscal (PDV 1.9.0)

O botão **Cupom sem valor fiscal** (F8) conclui a venda sem NFC-e. O caixa envia `"fiscal": false`
em `POST /vendas`; o ERP grava a venda com `nfce_status = 'SEM_VALOR_FISCAL'`, baixa o estoque e
entra no caixa normalmente, mas nunca emite NFC-e para ela (`POST /vendas/:uuid/nfce` responde 409).
O resumo do caixa traz `indicators.non_fiscal`. O botão só fica ativo quando `GET /config`
responde `features.non_fiscal: true`, então o ERP precisa ser atualizado antes de usar.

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
- `public."pdvCashMovements"` — sangrias e suprimentos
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
