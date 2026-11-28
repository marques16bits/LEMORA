# LEMORA

## Executar localmente

Requer Node.js 18 ou superior. Na pasta do projeto, execute:

```sh
npm start
```

Abra `http://127.0.0.1:3000`. O formulário envia os pedidos para `POST /api/leads`.

## Dados dos leads

Os registros são adicionados a `storage/leads.jsonl`, que não é servido pelo site
e está excluído do Git. O diretório e o arquivo são criados com permissões
restritas. Para mudar o destino, defina `LEADS_FILE` antes de iniciar o servidor.

Esse arquivo contém dados pessoais. Restrinja o acesso ao servidor, faça backups
protegidos e defina um prazo de retenção e um processo para atender solicitações
de acesso, correção ou exclusão antes de publicar o site. O sistema não oferece
um painel de consulta nem exclusão automática.

## Publicação

Coloque o servidor atrás de um proxy HTTPS. A configuração padrão aceita conexões
somente em `127.0.0.1`; para um proxy em outro contêiner ou host, configure
`HOST` e `PORT` de acordo com a infraestrutura. Não exponha o arquivo de leads
nem habilite acesso público ao diretório de armazenamento.
