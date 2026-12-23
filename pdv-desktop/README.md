# Consart Starter — Frente de Caixa (Windows)

App Electron da frente de caixa (PDV) ligado ao Consart ERP (backend da BH3, rotas `/api/pdv`).

## Como instalar no caixa

1. No GitHub, abra **Actions → Gerar instalador PDV (Consart Starter) → Run workflow**.
2. Quando terminar, baixe **consart-starter-instalador** em *Artifacts* e rode o `.exe` no PC do caixa.
3. Na primeira abertura, informe a **chave do PDV**, o nome do caixa (ex.: `CAIXA-01`) e a impressora do cupom.
   A chave é criada na api-consart-fiscal (painel → Empresa → aba **PDV** → *Nova chave*) e traz a empresa (nome, CNPJ, endereço) e o endereço do ERP do cliente.
   Sem chave, ainda dá para informar o endereço do ERP à mão em *Sem chave: informar o endereço do ERP*.
4. Entre com um usuário cadastrado em **Usuários do PDV** no ERP (`/pdv_logins`).

## O que faz

- Um único instalador para todos os clientes: a chave do PDV diz de qual empresa é o caixa. A cada abertura o caixa confere a chave; se ela for revogada, pede uma nova. Se o endereço do ERP mudar na Consart, o caixa passa a usar o novo.

- Login com os usuários do PDV do ERP (token de 14 h).
- Abertura de caixa com fundo de troco, sangria (F6), suprimento (F7) e fechamento com conferência por forma de pagamento.
- Venda por leitor de código de barras, código do produto ou busca por nome; `3*código` vende 3 unidades; código de barras de caixa/fardo usa o fator da unidade.
- Pagamento com várias formas na mesma venda e troco calculado.
- Cupom não fiscal 80 mm na impressora escolhida.
- **Salvar venda (F9):** guarda os itens, o cliente/CPF e os descontos neste PC para concluir depois. A tela **Salvas** lista as vendas guardadas; **Abrir e concluir** traz os itens de volta, e ao finalizar (F10) a venda vai ao ERP e a NFC-e é emitida. Se houver itens na tela ao abrir outra, a venda atual é salva automaticamente.
- **Ajustes do caixa:** o administrador entra direto; os outros usuários precisam do usuário e senha de um administrador (perfil `admin` em Usuários do PDV). Em caixa novo, onde ninguém entrou ainda, abre sem senha para terminar a instalação.
- **Liberações** (Ajustes, só neste computador, em `config.releases`): alterar preço na venda (bloqueado, com senha de supervisor ou sem senha) e limite de desconto por perfil ou por usuário, em % ou R$. Sem configurar, preço fica bloqueado e desconto sem limite. Supervisor e administrador não precisam de senha para alterar preço.
- **Registro** (Ajustes): preço, desconto, liberações e entradas nos Ajustes, com quem fez, quem autorizou e as tentativas recusadas. Fica em `dados/registro.jsonl`; o PDV só acrescenta linhas.
- **Sem internet:** o catálogo fica salvo no PC e as vendas entram numa fila que é enviada ao ERP quando a conexão volta (sem duplicar). Para entrar sem internet, o operador precisa ter entrado pelo menos uma vez com internet neste PC. Abrir e fechar o caixa exige internet.

## Atalhos

| Tecla | Ação |
| --- | --- |
| F2 | Buscar produto |
| F3 | Quantidade do item selecionado (unidade "Fracionada" no cadastro de Unidades do ERP aceita 0,350) |
| F4 | Desconto (item ou venda, valor ou %) |
| F5 | CPF/CNPJ na nota |
| F6 / F7 | Sangria / Suprimento |
| F9 | Salvar venda para concluir depois |
| M | Alterar preço do item recém-selecionado (clique ou ↑ ↓), se liberado; também com duplo clique no preço |
| F10 | Pagamento |
| ↑ ↓ | Selecionar item (na venda) ou forma de pagamento |
| Del | Remover item |
| Esc | Cancelar venda / fechar janela |

## Desenvolvimento

```bash
cd pdv-desktop
npm install
npm start
```

Os dados locais ficam em `%APPDATA%/consart-starter-pdv/dados` (config, catálogo, fila de vendas, histórico e vendas salvas).

## NFC-e

- O ERP emite a NFC-e (modelo 65) pela **api-consart-fiscal** assim que a venda chega (`POST /api/pdv/vendas`).
  Fica ligada quando o ERP tem `NFE_API_KEY` e `EMPRESA_CNPJ`; desligue com `PDV_NFCE=off`.
- Com o ERP no ar, o caixa espera a autorização e imprime o **DANFE NFC-e** com o QR Code.
  Sem internet, ou se a SEFAZ recusar, sai o cupom não fiscal e a nota é emitida depois.
  A tela **Vendas** mostra a situação e tem o botão **Emitir NFC-e** para tentar de novo.
- Dados fiscais dos itens: Perfil Fiscal V2 do produto (NCM, CFOP de saída, CST de ICMS/PIS/COFINS), os mesmos da NF-e.
- O CSC e o certificado ficam cadastrados na api-consart-fiscal (empresa → NFC-e).

## Próximas etapas

- NFC-e em contingência offline (tpEmis 9) e cancelamento de NFC-e pelo caixa.
- Cancelamento de venda com estorno de estoque.
- TEF/maquininha integrada, balança e gaveta.
