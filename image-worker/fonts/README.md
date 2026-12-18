# Fontes externas

Coloque aqui as fontes que não podem ir para o repositório, como a Burbank. O conteúdo desta pasta é ignorado pelo Git.

Depois, informe o nome usado no editor e o arquivo em `EXTERNAL_FONTS`, no `.env` do worker:

```
EXTERNAL_FONTS=Burbank=fonts/burbank.ttf
```

Para separar mais de uma fonte, use `;`. O painel precisa da mesma fonte em `public/assets/fonts/` para mostrar o resultado real no editor.
Sem ela, o worker usa a Lilita One (licença OFL), que já vem no projeto.
