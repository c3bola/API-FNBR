# Artes e sons da Corrida Infinita

O que vale a pena fazer para o jogo, na ordem de quanto muda para quem joga. Nada é obrigatório: sem o arquivo, o jogo desenha ou toca algo próprio. Tudo é enviado pelo painel e vale nas próximas partidas, sem publicar versão nova.

## Por onde começar

| Ordem | Arte | Quantidade | Onde enviar |
|---|---|---|---|
| 1 | Movimentos extras dos personagens | 6 folhas | Jogos > Personagens > Arte do personagem |
| 2 | Animação ao pegar cada elemental | 6 tiras | Jogos > Imagens e sons > Animação ao pegar o elemental |
| 3 | Fundo de cada cenário | 5 imagens | Jogos > Imagens e sons > Cenário |
| 4 | Trampolim, turbo, perigos e portal de cada cenário | até 30 imagens | Jogos > Imagens e sons > Cenário |
| 5 | Músicas da loja | quantas quiser | Jogos > Músicas |
| 6 | Som de cada elemental | 6 sons | Jogos > Elementais |
| 7 | Ícones, card da pista, logotipo e fundos das telas | 12 imagens | Jogos > Imagens e sons |

## Regras que valem para tudo

- PNG ou WebP com fundo transparente de verdade. Um xadrez desenhado na imagem aparece no jogo.
- Até 10 MB por arquivo. WebP carrega mais rápido no celular.
- O mesmo estilo dos seis personagens atuais: contorno escuro, cores fortes, luz vinda de cima.
- Uma folha de personagem em outra proporção (16:9, por exemplo) é remontada pelo painel, desde que o fundo seja transparente, os desenhos não se encostem e nenhum quadro falte.
- Nas folhas, todos os quadros têm o mesmo tamanho, sem margem nem linha entre eles, e nada passa de um quadro para o outro.

## Personagem novo

Folha de **1200 × 750 px**: 6 colunas por 3 linhas, com quadros de 200 × 250 px.

| Linha | Movimento | Os 6 quadros |
|---|---|---|
| 1 | Corrida | Um ciclo completo, que recomeça sem salto: contato, apoio, passagem, impulso, voo, contato |
| 2 | Pulo | Abaixa, impulso, sobe, alto, começa a descer, estica para cair |
| 3 | Queda | Perde o equilíbrio, gira, cai, bate, deita, fica |

- Virado para a **direita**, de corpo inteiro.
- Na corrida, os pés ficam a **4 px da borda de baixo** e a cabeça na mesma altura em todos os quadros. Se variar, o personagem treme.
- O corpo tem perto de 215 px de altura, para ficar do tamanho dos outros.

Modelo de pedido para uma IA de imagem:

> Folha de sprites de 1200 × 750 px, grade exata de 6 colunas por 3 linhas, sem linhas de grade e sem margem. Personagem: [descrição], estilo cartoon de jogo de celular, contorno escuro grosso, cores vivas. Vista de lado, virado para a direita, corpo inteiro, sempre do mesmo tamanho e centralizado em cada quadro. Linha 1: ciclo de corrida em 6 quadros. Linha 2: pulo em 6 quadros. Linha 3: queda e derrota em 6 quadros. Fundo totalmente transparente, sem sombra no chão, sem texto.

**Como adicionar**

1. Em Jogos > Personagens, escreva o nome em “Personagem novo” e adicione.
2. Em “Arte do personagem”, envie a folha. Ele aparece se mexendo ao lado.
3. Escolha como conseguir (grátis, ao juntar pontos ou comprado), a animação dos menus e o lugar na ordem.
4. Salve.

## Movimentos extras

Folha de **1200 × 1250 px**: 6 colunas por 5 linhas, com quadros de 200 × 250 px. Mesmo tamanho de corpo, mesma direção e pés a 4 px da borda de baixo.

| Linha | Movimento | Quando aparece | Os 6 quadros |
|---|---|---|---|
| 1 | Parado | Menus e apoiadores | Respiração leve, que recomeça sem salto |
| 2 | Pulo duplo | Segundo pulo no ar | Uma pirueta completa |
| 3 | Comemoração | Menus | Braços para cima, pulo, pose |
| 4 | Turbo | Esteira de turbo | Corpo inclinado para a frente, pernas borradas |
| 5 | Dano | Escudo quebrado | Susto e recuperação, ainda correndo |

A folha vai inteira: não dá para enviar só uma linha. Use a folha do personagem como referência no pedido, para o desenho continuar igual.

> Usando exatamente o personagem da imagem de referência, crie uma folha de sprites de 1200 × 1250 px, grade exata de 6 colunas por 5 linhas, sem linhas de grade. Vista de lado, virado para a direita, mesmo tamanho em todos os quadros, pés alinhados perto da borda de baixo. Linha 1: parado, respirando. Linha 2: pirueta para a frente no ar. Linha 3: comemorando. Linha 4: correndo muito rápido, inclinado para a frente. Linha 5: levando um susto e se recuperando. Fundo totalmente transparente, sem texto.

## Animação ao pegar um elemental

Tira de **3072 × 512 px**: 6 quadros de 512 × 512 px, do começo ao fim da explosão. Aparece grande, atrás das plataformas, por menos de um segundo.

O primeiro quadro é um ponto de luz no centro, o quarto é o mais cheio, e o último está quase vazio. Nada encosta na borda do quadro.

| Elemental | Ideia |
|---|---|
| Setinha | Setas e rajadas de vento abrindo para cima |
| Galáxia | Espiral de estrelas puxando para o centro |
| Pimentão | Labaredas em anel, com brasas |
| Doutor | Escudo de luz se formando, com cruzes pequenas |
| Embananado | Bananas e raios dourados |
| Rocha do Vazio | Fenda roxa se abrindo, com pedras flutuando |

> Tira de sprites de 3072 × 512 px com 6 quadros iguais de 512 × 512 px lado a lado, sem linhas entre eles. Efeito de jogo em estilo cartoon: [ideia]. Quadro 1: pequeno brilho no centro. Quadros 2 e 3: cresce. Quadro 4: no máximo, ocupando 90% do quadro. Quadros 5 e 6: se desfaz até quase sumir. Sem personagem, sem texto, fundo totalmente transparente.

## Cenários

As vagas são as mesmas nos cinco: Floresta, Deserto, Gelo, Vazio e Tecnologia.

| Arte | Medida | Cuidado |
|---|---|---|
| Fundo | 1920 × 1080 px, JPEG ou WebP | As laterais se encaixam, porque ele se repete. Nada forte no centro, para não esconder a pista |
| Trampolim | 110 × 60 px | Apoiado na borda de baixo |
| Esteira de turbo | 150 × 26 px | Apoiada na borda de baixo, com setas para a direita |
| Perigo do alto | 80 × 80 px | Centralizado. Precisa parecer perigoso: quem pula bate nele |
| Perigo que sobe e desce | 90 × 70 px | Centralizado |
| Perigo que rola | 80 × 80 px | Redondo: o jogo o gira |
| Portal da fase | 220 × 320 px | Apoiado na borda de baixo, com o meio aberto |

Pode ser feito no dobro do tamanho, na mesma proporção.

## Interface e telas

| Arte | Medida |
|---|---|
| Ícones Como jogar, Músicas e Apoiar | 88 × 88 px, com o quadro do botão, como os outros |
| Card achado na pista | 128 × 128 px |
| Logotipo | Cerca de 900 × 400 px |
| Fundos do menu, da loja, dos elementais, do ranking, do guia, das músicas e dos apoiadores | 1080 × 1920 px, com o assunto no centro |

## Sons e músicas

- **Música:** de 1 a 3 minutos, em M4A, MP3 ou OGG, que recomece sem emenda e sem silêncio no começo. Use só o que a comunidade pode publicar.
- **Elemental:** até 2 segundos, um para cada. Sem arquivo, cada um já toca a própria melodia.
- **Trampolim e turbo:** até 1 segundo. **Fase nova e prêmio achado:** até 2 segundos.
- Deixe os sons com volume parecido, sem estourar.

**Como adicionar uma música:** em Jogos > Músicas, escreva o nome, adicione, envie o arquivo, escolha se é grátis, liberada ao juntar pontos ou comprada, e salve.

## Como conferir

O quadro “Experimente”, em Jogos > Corrida e fases, já usa os arquivos trocados antes de salvar. Se algo ficar torto, remova o arquivo: o original volta.
