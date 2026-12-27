# Point do Romilson — Comanda offline

Cópia independente do painel do vendedor da Minha Comanda, feita para funcionar **sem internet**.
O site online (minhacomandaa.online) continua separado e não é alterado por este projeto.

## O que tem

- Login com PIN local
- Comandas por nome do cliente (Abertas / Fechadas / Todas)
- Pastas de produtos, incluindo a pasta Extra
- Adicionar e tirar itens (+1, +2, −1), busca de produto, 10% de serviço, totais
- **Fechar comanda** (sem etapa de pagamento); o total vai para o faturamento
- Cadastro de produtos e pastas, com foto
- Histórico de fechadas e exclusão do histórico
- Excluir cliente
- Faturamento protegido por senha (hoje / ontem, por produto)
- Backup: baixar e restaurar os dados

Não tem parte do cliente, cardápio por QR, pedidos do cliente, Pix, QR de pagamento,
registro de pagamento, pagamento parcial, cupom/WhatsApp nem maquininhas.

## Como usar no celular

1. Abra o link do GitHub Pages **com internet uma vez**.
2. No menu do navegador, escolha **Adicionar à tela inicial**.
3. Depois disso o app abre e funciona sem internet.

## PIN inicial

- PIN da barraca: `1234` (troque em Configurações)
- Senha do faturamento: `1234` (troque em Configurações → Faturamento)

## Onde ficam os dados

Tudo fica salvo só no navegador deste aparelho (IndexedDB). Não sincroniza com o site online
nem com outros celulares. Se limpar os dados do navegador, as comandas somem — use o backup.

O cardápio inicial (pastas, produtos, preços e fotos) foi copiado do site ao vivo em 26/12/2026.
