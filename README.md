# PDV-CONSART-STARTER

Projeto principal do **Consart Starter**, a frente de caixa (PDV) para Windows ligada ao Consart ERP.
Toda a configuração e evolução do PDV passa a ser feita a partir deste repositório.

Origem: importado de `consartAdmin/00000-ERP-INFINITY-34-363-337-0001-85` (commit `43a1e45`, 05/12/2026).

## Estrutura

| Pasta | O que é |
| --- | --- |
| `pdv-desktop/` | App Electron do caixa (v1.7.0). Veja [pdv-desktop/README.md](pdv-desktop/README.md). |
| `.github/workflows/pdv-desktop-build.yml` | Gera o instalador Windows (`.exe`) em **Actions → Gerar instalador PDV → Run workflow**. |
| `erp-backend/` | Cópia de referência do lado ERP do PDV (rotas, controllers e repositórios de `backend/` do ERP). |
| `docs/erp-integration.md` | API `/api/pdv`, tabelas, variáveis de ambiente e dependências do ERP. |

## Gerar o instalador

1. **Actions → Gerar instalador PDV (Consart Starter) → Run workflow**.
2. Baixe **consart-starter-instalador** em *Artifacts* e rode o `.exe` no PC do caixa.

## Desenvolvimento

```bash
cd pdv-desktop
npm install
npm start
```

## Importante sobre `erp-backend/`

O ERP em produção ainda roda a partir do repositório do ERP (`backend/`). Os arquivos em `erp-backend/`
são uma cópia para consulta e para planejar mudanças no PDV; ao alterar o lado servidor, aplique a
mudança também no ERP (ou leve esses módulos para cá de vez, se decidirmos separar o serviço).
