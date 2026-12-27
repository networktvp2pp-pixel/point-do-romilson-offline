# Point do Romilson — Comanda offline

Cópia independente do painel do vendedor da Minha Comanda, feita para funcionar **sem internet**.
O site online (minhacomandaa.online) continua separado e não é alterado por este projeto.

## O que tem

- Login com PIN local
- Comandas por nome do cliente (Abertas / Fechadas / Todas)
- Pastas de produtos, incluindo a pasta Extra
- Adicionar e tirar itens (+1, +2, −1), busca de produto, 10% de serviço, totais
- **Fechar comanda**: fecha de uma vez e o total vai para o faturamento
- **Pagamento parcial** (botão de pagamento na comanda): Total / Já pago / Restante, **Registrar pagamento** com valor livre e forma (Pix, Dinheiro, Crédito, Débito) e **Marcar pago** para quitar o restante. Quando o restante chega a zero, a comanda fecha e vai para Fechadas e faturamento. O faturamento conta o total da comanda uma vez, quando ela fecha.
- Cadastro de produtos e pastas, com foto
- Histórico de fechadas e exclusão do histórico
- Excluir cliente
- Faturamento protegido por senha (hoje / ontem, por produto)
- Backup: baixar e restaurar os dados

Não tem parte do cliente, cardápio por QR, pedidos do cliente, Pix QR de cobrança,
cupom/WhatsApp nem maquininhas. As formas de pagamento são só anotação do vendedor.

## Como usar no celular

1. Abra o link do GitHub Pages **com internet uma vez**.
2. No menu do navegador, escolha **Adicionar à tela inicial**.
3. Depois disso o app abre e funciona sem internet.

## PIN inicial

- PIN da barraca: `1234` (troque em Configurações)
- Senha do faturamento: `1234` (troque em Configurações → Faturamento)

## Onde ficam os dados

Por padrão, tudo fica salvo só no navegador deste aparelho (IndexedDB) e não sincroniza com o site online
nem com outros celulares. Se limpar os dados do navegador, as comandas somem — use o backup.

O cardápio inicial (pastas, produtos, preços e fotos) foi copiado do site ao vivo em 26/12/2026.

## Modo online (opcional)

Em **Configurações → Modo online (opcional)** dá para ligar o compartilhamento entre aparelhos.
Vem **desligado**.

- O primeiro aparelho liga o modo online e ganha um **código do grupo** (ex.: `ABCD-2345`).
- Nos outros aparelhos, digite o mesmo código e ligue o modo online.
- Só há compartilhamento enquanto os dois lados estão com o modo online ligado e com o mesmo código.
  Se um aparelho desliga, ele para de enviar e de receber; o que ele anotar desligado fica só nele
  e é juntado quando ele ligar de novo (nada é apagado).
- Quem não tem o código não entra. Os dados saem do aparelho criptografados com uma chave tirada do código.
- Onde passa: um broker MQTT público e gratuito (HiveMQ, reserva EMQX), sem conta, sem VPS e sem domínio novo.
  As mensagens ficam criptografadas; o broker guarda só a última cópia criptografada de cada aparelho
  enquanto ele está com o modo online ligado, e ela é apagada quando o aparelho desliga.
- Quantidades somam o que cada aparelho lançou, então dois lançamentos ao mesmo tempo não se perdem.
- Não passa pelo site online (minhacomandaa.online).
