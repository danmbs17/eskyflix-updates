# eskyflix

- `servidor/` é o servidor do eskyflix. O Cloudflare publica de novo sozinho a cada mudança aqui.
  - `src/index.js`: contas, códigos de convite, sincronização, amigos, mensagens, calendário e os plugins que o dono envia.
  - `src/room.js`: as salas de Watch together. Cada sala é um objeto próprio, criado perto de quem a abre.
  - `test/test.mjs`: testes. `npx wrangler dev --port 8787` em um terminal e `npm test` em outro, com o banco vazio.
- `app/` guarda as atualizações que os aplicativos baixam. Cada uma é assinada; o app recusa qualquer arquivo alterado.
