# eskyflix

- `servidor/` é o servidor do eskyflix (contas, sincronização, amigos). O Cloudflare publica de novo sozinho a cada mudança aqui.
- `app/` guarda as atualizações que os aplicativos baixam. Cada uma é assinada; o app recusa qualquer arquivo alterado.
