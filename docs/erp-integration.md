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
| GET | `/caixa/atual?terminal=` | Sessão de caixa aberta |
| POST | `/caixa/abrir` | `{ terminal, opening_amount, notes }` |
| POST | `/caixa/:id/movimentos` | `{ type: SANGRIA\|SUPRIMENTO, amount, reason }` |
| GET | `/caixa/:id/resumo` | Resumo para conferência |
| POST | `/caixa/:id/fechar` | `{ counted: { DINHEIRO: 0, ... }, notes }` |
| POST | `/vendas` | Envia venda (idempotente por `pdv_uuid`) |
| GET | `/vendas?session_id=&limit=` | Vendas da sessão |
| GET | `/vendas/:uuid/nfce` | Situação da NFC-e (com QR Code) |
| POST | `/vendas/:uuid/nfce` | Emite ou consulta de novo a NFC-e |

Todas, menos `auth/login` e `health`, exigem o token (`middleware/requirePdvAuth.js`).

### Cupom sem valor fiscal (PDV 1.9.0)

O botão **Cupom sem valor fiscal** (F8) conclui a venda sem NFC-e. O caixa envia `"fiscal": false`
em `POST /vendas`; o ERP grava a venda com `nfce_status = 'SEM_VALOR_FISCAL'`, baixa o estoque e
entra no caixa normalmente, mas nunca emite NFC-e para ela (`POST /vendas/:uuid/nfce` responde 409).
O resumo do caixa traz `indicators.non_fiscal`. O botão só fica ativo quando `GET /config`
responde `features.non_fiscal: true`, então o ERP precisa ser atualizado antes de usar.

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
| `NFE_API_KEY`, `EMPRESA_CNPJ`, `NFE_AMBIENTE` | Emissão pela api-consart-fiscal (`POST /v1/nfce`) |
| `PLUGNOTAS_API_KEY*` | Chaves legadas do emissor (relatório) |

## Dependências do ERP que não foram copiadas

`erp-backend/` importa módulos que continuam só no ERP:
`config/db.js`, `repositories/productsPrices/productsPrices.single.js` e
`repositories/productsStock/productsStock.manager.js`.

## Repositórios relacionados

- `consartAdmin/00000-ERP-INFINITY-34-363-337-0001-85` — ERP (origem)
- `consartAdmin/API-CONSART-FISCAL` — emissão de NFC-e/NF-e (CSC e certificado ficam lá)
