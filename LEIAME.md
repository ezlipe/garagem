# Garagem 1:64

## 1. Firebase (login e banco de dados)
1. Em console.firebase.google.com, **Adicionar projeto**. Fique no plano gratuito (Spark).
2. **Authentication > Método de login > Google > Ativar**. Não ative outros métodos.
3. **Firestore Database > Criar banco de dados**, em modo de produção, região `southamerica-east1`.
4. Na aba **Regras** do Firestore, apague tudo, cole o conteúdo de `firestore.rules` e **Publicar**.
5. **Configurações do projeto > Seus apps > Web (</>)**. Copie os valores para `config.js`.
6. **Authentication > Configurações > Domínios autorizados**: adicione `SEUUSUARIO.github.io`.

## 2. Publicar (GitHub Pages, grátis)
1. Crie um repositório **público** no GitHub. Em **Settings > Pages > Source**, escolha **GitHub Actions**.
2. **Add file > Upload files**: envie todos os arquivos desta pasta, menos a pasta `.github`.
3. **Add file > Create new file**: no nome, digite `.github/workflows/site.yml` e cole o conteúdo do arquivo de mesmo nome.
4. Quando a aba **Actions** ficar verde, o endereço aparece em **Settings > Pages**.
5. Abra no celular e adicione à tela inicial.

## Antes de divulgar para outras pessoas
- Teste com duas contas Google: uma não pode ver o valor pago da outra nem editar o anúncio dela.
- Denúncias ficam na coleção `reports` do Firestore; apague o anúncio pelo console.
- Com usuários reais você guarda dados pessoais (LGPD): publique uma política de privacidade e um contato.
- O plano gratuito tem limite diário de leituras; acompanhe o uso no console.

## Catálogo
Atualiza toda segunda-feira. Para forçar: **Actions > Publicar site > Run workflow**.
O GitHub desliga o agendamento de repositórios parados há 60 dias; reative na aba Actions.

## Seus dados
Coleção, valores pagos e vendas ficam na sua conta, visíveis só para você. Perfil e anúncios são públicos.
CPF/CNPJ, nascimento e endereço ficam em `users/{id}/private/cadastro`: só o dono lê pelo site (quem administra o Firebase vê pelo console). São exigidos para anunciar e fechar compra.

## Créditos
Dados e imagens: Hot Wheels Wiki (CC BY-SA; imagens dos respectivos autores), via github.com/SuatGulen/hw-catalog.

## Níveis de usuário

- **Administrador**: o dono do site (reconhecido pelo e-mail do Google). Dá e retira funções na página de Administração (engrenagem no topo).
- A página inicial tem até 5 slides, trocados pelo administrador na Administração (requer as regras atualizadas do Firestore).
- A página de Administração também tem o botão "Atualizar catálogo" e as denúncias, para moderador e administrador.
- **Moderador**: usa foto própria, remove anúncios de outras pessoas e vê as denúncias.
- **Colaborador**: usa foto própria.
- **Usuário**: os anúncios usam a imagem da wiki.

Sempre que `firestore.rules` mudar, publique de novo no console do Firebase (Firestore > Regras > Publicar).

## Endereços

Cada seção tem o seu (`/garagem/mercado`, `/garagem/editar-perfil`), e `/garagem/nome-do-usuario` abre o perfil público. O GitHub Pages atende esses caminhos pela cópia `404.html`. Se o repositório mudar de nome, altere o `<base href>` no `index.html`.

As bandeiras dos estados vêm do pacote [flags-brasil](https://github.com/StrategicProjects/flags-brasil) (domínio público).

## Página do carrinho, seguidores e preços

- Cada carrinho abre em `/garagem/CÓDIGO-DO-CATÁLOGO`.
- O histórico de preços é formado pelas vendas que os usuários marcam, sem identificação (coleção `history`). Os valores não são conferidos.

## Fotos do vendedor e carrinho

- Até 6 fotos por anúncio, guardadas em `listings/{id}/photos`.
- O carrinho fica na conta (sem login, no navegador). O frete é cotado pelo servidor abaixo; sem ele, é simulado.
- Pedidos ficam em `orders/{id do anúncio}`: o vendedor aceita, envia com rastreio, o comprador confirma. O pagamento pelo site ainda não existe (será por um gateway). Cada CPF/CNPJ só entra em uma conta e não muda depois: `documentos/{número}` guarda de quem é. Para CNPJ, a razão social é consultada na BrasilAPI (o número é enviado a ela). O nome de usuário muda uma vez a cada 30 dias.

## Detalhes do modelo

O `build.py` também gera `details.json` (primeira versão do molde, descrição, base, rodas e país). A descrição é traduzida na publicação com o modelo aberto Argos (inglês → português), com cache no GitHub Actions; se o tradutor falhar, o site publica com o texto em inglês.

## Limites dos dados do catálogo
- **Foto ilustrativa:** quando a wiki usa a mesma imagem em versões de cores diferentes, o site avisa. Confira a cor na ficha.
- **Pneu:** a fonte não informa. Regra em `tire()` (build.py): mainline de 2013 em diante é plástico, menos o STH; nos outros casos, código de roda RR é borracha.
- **Lote (A–Q):** vem das listas do 164custom (`build.py`, cache `lotes.json`). Só mainline, e só os anos que o site publica.

## Frete e etiquetas (SuperFrete)

Cada vendedor conecta a própria conta SuperFrete em Editar perfil, e a etiqueta sai do saldo dele. Os tokens não podem ficar no site: ficam num Cloudflare Worker (plano gratuito).

1. Na SuperFrete, ambiente de teste (https://sandbox.superfrete.com): Integrações > Nova integração > API > Gerar token.
2. Em https://dash.cloudflare.com: Workers e Pages > Criar > Worker (modelo "Hello World"). Depois de publicar, "Editar código", apague tudo, cole `worker/frete.js` e publique.
3. Em Workers e Pages > KV, crie um namespace. No Worker, Configurações > Bindings > Adicionar > KV namespace, com o nome de variável `TOKENS`.
4. No Worker, Configurações > Variáveis e segredos:
   - `SUPERFRETE_TOKEN` (tipo **Secret**): o seu, usado só para cotar quando o vendedor não conectou
   - `FIREBASE_PROJECT`: `projectId` do `config.js`
   - `FIREBASE_KEY`: `apiKey` do `config.js`
   - `CONTACT`: um e-mail seu
5. Coloque o endereço do Worker em `FRETE_URL`, no `config.js`.
6. Publique o `firestore.rules`.

Para valer de verdade: troque o token pelo de produção (os vendedores também conectam tokens de produção) e crie `SUPERFRETE_URL` = `https://api.superfrete.com`.

O botão "Gerar etiqueta" aparece, em pedidos aceitos, para o vendedor que conectou a conta. Quem tem acesso ao seu painel da Cloudflare consegue ler os tokens: use verificação em duas etapas. O anúncio guarda só a região do CEP de quem vende (final 000); a etiqueta usa o CEP completo.
