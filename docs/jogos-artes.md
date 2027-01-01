# Artes e sons da Corrida Infinita

O que vale a pena fazer para o jogo, na ordem de quanto muda para quem joga. Nada é obrigatório: sem o arquivo, o jogo desenha ou toca algo próprio. Tudo é enviado pelo painel e vale nas próximas partidas, sem publicar versão nova.

## Por onde começar

| Ordem | Arte | Quantidade | Onde enviar |
|---|---|---|---|
| 1 | Movimentos extras dos personagens, agora com o deslize | 1 folha por personagem | Jogos > Personagens > Arte do personagem |
| 2 | Animação ao pegar cada elemental | 6 tiras | Jogos > Imagens e sons > Animação ao pegar o elemental |
| 3 | Fundo de cada cenário, em camadas | 3 a 5 imagens por cenário | Jogos > Cenários |
| 4 | Turbo, perigos, portal e trampolim de cada cenário | até 30 imagens ou tiras | Jogos > Cenários |
| 5 | Paraquedas | quantos quiser | Jogos > Paraquedas |
| 6 | Músicas da loja | quantas quiser | Jogos > Músicas |
| 7 | Som de cada elemental | 6 sons | Jogos > Elementais |
| 8 | Ícones, card da pista, logotipo e fundos das telas | 12 imagens | Jogos > Imagens e sons |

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

Folha de **1200 × 1500 px**: 6 colunas por 6 linhas, com quadros de 200 × 250 px. Mesmo tamanho de corpo, mesma direção e pés a 4 px da borda de baixo. As folhas antigas, de 1200 × 1250 px e sem a linha 6, continuam valendo: nelas o jogo usa um quadro da queda para o deslize.

| Linha | Movimento | Quando aparece | Os 6 quadros |
|---|---|---|---|
| 1 | Parado | Menus e apoiadores | Respiração leve, que recomeça sem salto |
| 2 | Pulo duplo | Segundo pulo no ar | Uma pirueta completa |
| 3 | Comemoração | Menus | Braços para cima, pulo, pose |
| 4 | Turbo | Esteira de turbo | Corpo inclinado para a frente, pernas borradas |
| 5 | Dano | Escudo quebrado | Susto e recuperação, ainda correndo |
| 6 | Deslize | Botão Deslizar | Abaixa, joga o corpo para trás, desliza (3 quadros quase iguais, que se repetem), começa a levantar |

**O deslize precisa ficar baixo.** O corpo inteiro cabe nos **110 px de baixo** do quadro de 250 px: uma perna esticada para a frente, a outra dobrada, tronco inclinado para trás e a cabeça abaixo do meio do quadro. É isso que mostra a cabeça passando por baixo da barra. Não diminua o personagem para caber: ele é do mesmo tamanho, só está deitado.

A folha vai inteira: não dá para enviar só uma linha. Use a folha do personagem como referência no pedido, para o desenho continuar igual.

> Usando exatamente o personagem da imagem de referência, crie uma folha de sprites de 1200 × 1500 px, grade exata de 6 colunas por 6 linhas, sem linhas de grade. Vista de lado, virado para a direita, mesmo tamanho em todos os quadros, pés alinhados perto da borda de baixo. Linha 1: parado, respirando. Linha 2: pirueta para a frente no ar. Linha 3: comemorando. Linha 4: correndo muito rápido, inclinado para a frente. Linha 5: levando um susto e se recuperando. Linha 6: deslizando no chão como num carrinho de futebol, uma perna esticada para a frente, tronco inclinado para trás, corpo inteiro na metade de baixo do quadro, sem diminuir o personagem. Fundo totalmente transparente, sem texto.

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

## Cenários: peças da pista

Em Jogos > Cenários, escolha o cenário (Floresta, Deserto, Gelo, Vazio ou Tecnologia). Cada peça tem duas opções:

- **Fixa:** uma imagem só.
- **Animada:** uma tira (sprite), com os quadros lado a lado, da esquerda para a direita, todos do mesmo tamanho. De 2 a 12 quadros; 6 a 12 quadros por segundo ficam bem.

| Peça | Fixa | Animada, 4 quadros | Animada, 6 quadros | Animada, 8 quadros | Como desenhar |
|---|---|---|---|---|---|
| Trampolim | 256 × 256 px | 1024 × 256 px | 1536 × 256 px | 2048 × 256 px | Apoiado na borda de baixo. Quadro 1 parado; depois comprime, estica e volta |
| Esteira de turbo | 384 × 128 px | 1536 × 128 px | 2304 × 128 px | 3072 × 128 px | Apoiada na borda de baixo, com setas correndo para a direita |
| Perigo baixo | 256 × 192 px | 1024 × 192 px | 1536 × 192 px | 2048 × 192 px | Apoiado na borda de baixo |
| Perigo alto | 192 × 256 px | 768 × 256 px | 1152 × 256 px | 1536 × 256 px | Apoiado na borda de baixo |
| Perigo do alto (flutua) | 256 × 256 px | 1024 × 256 px | 1536 × 256 px | 2048 × 256 px | Centralizado. Precisa parecer perigoso: quem pula bate nele |
| Perigo que sobe e desce | 256 × 256 px | 1024 × 256 px | 1536 × 256 px | 2048 × 256 px | Centralizado |
| Perigo que rola | 256 × 256 px | 1024 × 256 px | 1536 × 256 px | 2048 × 256 px | Redondo e centralizado: o jogo já o gira |
| Barra para deslizar | 320 × 256 px | 1280 × 256 px | 1920 × 256 px | 2560 × 256 px | Centralizada, larga e pesada: uma viga, um tronco ou uma placa pendurada. As cordas de cima são do jogo |
| Portal da fase | 384 × 512 px | 1536 × 512 px | 2304 × 512 px | 3072 × 512 px | Apoiado na borda de baixo, com o meio aberto |
| Enfeites 1 e 2 | 256 × 256 px | 1024 × 256 px | 1536 × 256 px | 2048 × 256 px | Apoiado na borda de baixo |

Para outra quantidade, **largura da tira = largura de um quadro × quadros**; a altura não muda.

- O trampolim fica no primeiro quadro e passa a animação uma vez quando alguém pisa. As outras peças repetem sem parar, então o último quadro precisa voltar para o primeiro sem salto.
- O que muda de um quadro para o outro é só o movimento: a peça continua no mesmo lugar e do mesmo tamanho.
- Deixe um espaço vazio entre os quadros. Nada passa de um para o outro.
- “Tamanho no jogo” aumenta ou diminui o desenho. A área que machuca não muda. Para mudar os dois juntos, use “Tamanho” em Corrida e fases > Obstáculos.
- **A IA entregou em 16:9, com sobras em cima e embaixo?** Envie assim mesmo: o painel acha os quadros e remonta a tira. Só precisa do fundo transparente e da quantidade certa de quadros. Se não ficar bom, mude o número de quadros ou use “Ajustar os quadros”.
- O chão da ilha (pontas e meio) é sempre fixo, porque o meio se repete até o comprimento dela.

> Tira de sprites de 1536 × 256 px com 6 quadros iguais de 256 × 256 px lado a lado, com espaço vazio entre eles e sem linhas. Objeto de jogo em estilo cartoon, contorno escuro grosso, cores vivas: [trampolim de cogumelo]. Vista de lado. O objeto fica sempre no mesmo lugar e do mesmo tamanho, apoiado na borda de baixo. Quadro 1: parado. Quadro 2: comprimido. Quadro 3: esticado. Quadros 4 a 6: balança até parar. Fundo totalmente transparente, sem sombra no chão, sem texto.

## Cenários: fundo em camadas

O tipo de imagem que se encaixa nas laterais chama-se **imagem contínua**, em inglês ***seamless*** ou ***tileable***. Para o jogo, ela só precisa se encaixar na horizontal: ***horizontally seamless*** (ou *tileable on the X axis*). Várias delas, uma na frente da outra, cada uma num ritmo, dão a profundidade: isso é o **paralaxe** (*parallax layers*).

Cada cenário aceita até 8 camadas; de 3 a 5 já ficam bonitas e leves no celular. A ordem é da mais longe para a mais perto.

| Camada | Medida | Fundo | Velocidade | Movimento próprio | Tamanho | Distância do chão |
|---|---|---|---|---|---|---|
| 1. Céu e horizonte | 1920 × 1080 px, JPEG ou WebP | Cheio | 0% | 0 | 100% | 0% |
| 2. Nuvens | 1920 × 540 px, PNG ou WebP | Transparente | 3 a 5% | 0 a 4 px/s | 40 a 50% | 45 a 55% |
| 3. Montanhas ao longe | 1920 × 540 px, PNG ou WebP | Transparente | 6 a 10% | 0 | 50 a 60% | 0 a 10% |
| 4. Árvores ou construções | 1920 × 540 px, PNG ou WebP | Transparente | 20 a 30% | 0 | 40 a 50% | 0% |
| 5. Névoa ou plantas da frente | 1920 × 360 px, PNG ou WebP | Transparente | 45 a 60% | 0 | 20 a 30% | −5 a 0% |
| Elemento solto (lua, balão, nave) | 512 × 512 px, PNG ou WebP | Transparente | 5 a 20% | 0 a 20 px/s | 15 a 30% | 50 a 70% |

**Para ninguém ficar tonto:** o que cansa é muita coisa andando em ritmos diferentes e o fundo subindo e descendo a cada pulo. Fique perto do menor valor de cada faixa, deixe o “Balanço” em 0, o “Acompanha a subida” entre 0 e 10%, e a camada da frente em até 60%. “Movimento do fundo e da câmera”, em Efeitos, diminui tudo de uma vez.

**O que cada controle faz**

| Controle | Efeito |
|---|---|
| Velocidade | Quanto anda junto com a pista. 0% fica parada, 100% anda igual |
| Movimento próprio | Anda sozinha, mesmo com a pista parada. Negativo inverte o lado |
| Acompanha a subida | Quanto a camada desce quando o personagem sobe |
| Balanço | Sobe e desce devagar, como algo flutuando |
| Tamanho | Altura da imagem em relação à tela |
| Distância do chão | Onde fica a borda de baixo da imagem |
| Espaço até repetir | 0 emenda uma na outra. Num elemento solto, use 800 px ou mais |
| Opacidade | Deixa a camada mais apagada, como se estivesse longe |

**Cuidados**

- A borda esquerda precisa continuar exatamente de onde a direita parou. O painel avisa quando não se encaixam e oferece “Encaixar com o espelho”, que junta a imagem com o reflexo dela. Serve para paisagens, mas não para algo com texto.
- Nas camadas da frente, o desenho fica na metade de baixo, e a borda de baixo é cheia, sem buraco.
- Quanto mais longe, mais clara e com menos contraste. Nada forte no centro, para não esconder a pista.
- A borda de baixo de uma camada não pode ficar à vista. Se aparecer uma linha reta atravessando o fundo, diminua a “Distância do chão” dela ou aumente a camada da frente.
- Cada camada até 300 KB, depois de “Compactar imagens”. Mais larga que 2560 px não melhora em nada e demora a abrir no celular.
- Num celular em pé aparece só um pedaço da largura: não dependa de um detalhe único. Use “Ver no celular” na prévia.
- Com alguma camada ligada, as montanhas e nuvens desenhadas pelo jogo saem. O céu dele fica atrás de tudo, então a camada 1 é opcional.

> Camada de fundo para jogo 2D, 1920 × 1080 px, **horizontally seamless, tileable on the X axis**: a borda direita continua exatamente na esquerda. Estilo cartoon, cores suaves, pouco contraste. Céu e horizonte de [floresta encantada ao entardecer], sem objetos grandes, sem personagens, sem texto.

> Camada de paralaxe para jogo 2D, 1920 × 540 px, **horizontally seamless, tileable on the X axis**, fundo totalmente transparente. Só [montanhas ao longe], em silhueta de estilo cartoon, ocupando a metade de baixo e encostando na borda de baixo em toda a largura. Sem céu, sem texto.

## Paraquedas

O personagem chega de paraquedas durante a contagem do começo. Em Jogos > Paraquedas dá para ter quantos quiser, até 100: busque pelo nome os do próprio Fortnite, que já entram recortados, ou envie os seus. Cada pessoa escolhe o dela no jogo.

| Arte | Fixa | Animada, 4 quadros | Animada, 6 quadros |
|---|---|---|---|
| Paraquedas, asa-delta ou guarda-chuva | 512 × 512 px | 2048 × 512 px | 3072 × 512 px |

- Aberto, visto de frente ou levemente de lado, sem personagem pendurado.
- O ponto em que o personagem segura fica no meio da borda de baixo.

> Paraquedas de jogo em estilo cartoon, 512 × 512 px, contorno escuro grosso, cores vivas: [ideia]. Aberto, visto de frente, com as cordas se juntando no centro da borda de baixo. Sem personagem, sem texto, fundo totalmente transparente.

## Palavra FORTCARDS e invasão

O jogo já desenha tudo isto sozinho: estas artes são **opcionais**, nos grupos “Palavra FORTCARDS” e “Invasão” de Jogos > Imagens e sons.

| Arte | Fixa | Animada, 6 quadros | Lugar |
|---|---|---|---|
| Moldura das letras | 176 × 224 px | 1056 × 224 px | Em pé, com o meio liso: o jogo escreve a letra por cima |
| Card em que se sobe | 680 × 200 px | 4080 × 200 px | Deitado, de lado, com espaço para os pés no meio da borda de cima |
| O infinito | 960 × 336 px | 5760 × 336 px | Centralizado. Já vem com a arte `infinito.png` |
| Item que acelera | 256 × 256 px | 1536 × 256 px | Centralizado, com uma seta para a frente ou um raio, em verde |
| Item que atrasa | 256 × 256 px | 1536 × 256 px | Centralizado, com uma seta para trás ou uma âncora, em vermelho |

- A mesma moldura serve para as nove letras. Não escreva nada nela: a letra sai do jogo, sempre legível.
- Os dois itens de velocidade precisam ser diferentes também na forma: nem todos distinguem verde de vermelho.
- O rival da invasão usa a folha do personagem com que ele correu. Não precisa de arte própria.

> Moldura de letra para jogo 2D em estilo cartoon, 176 × 224 px, em pé: um card brilhante com contorno escuro grosso, cantos arredondados, ciano e verde-menta. O centro liso e claro, vazio, para receber uma letra. Sem texto, fundo totalmente transparente.

> Card colecionável deitado, visto de lado e um pouco de cima, como uma prancha voadora, 680 × 200 px, estilo cartoon, contorno escuro grosso, ciano e verde-menta, com um brilho embaixo. Superfície de cima plana e livre. Sem personagem, sem texto, fundo totalmente transparente.

## Interface e telas

| Arte | Medida |
|---|---|
| Ícones Elementais, Ajustes, Como jogar, Músicas, Paraquedas e Apoiar | 88 × 88 px, com o quadro do botão, como os outros |
| Card achado na pista | 128 × 128 px |
| Logotipo | Cerca de 900 × 400 px |
| Fundos do menu, da loja, dos elementais, do ranking, do guia, dos ajustes, das músicas, dos paraquedas e dos apoiadores | 1080 × 1920 px, com o assunto no centro |

## Sons e músicas

- **Música:** de 1 a 3 minutos, em M4A, MP3 ou OGG, que recomece sem emenda e sem silêncio no começo. Use só o que a comunidade pode publicar.
- **Elemental:** até 2 segundos, um para cada. Sem arquivo, cada um já toca a própria melodia.
- **Trampolim e turbo:** até 1 segundo. **Deslize:** menos de meio segundo. **Fase nova e prêmio achado:** até 2 segundos.
- **Letra:** menos de meio segundo; toca nove vezes por palavra. **Palavra completa:** até 3 segundos. **Invasão**, **rival ultrapassado** e **vitória:** até 2 segundos. **Contagem**, **acelerar** e **atrasar:** menos de meio segundo. Sem arquivo, o jogo toca um som simples.
- Deixe os sons com volume parecido, sem estourar.

**Como adicionar uma música:** em Jogos > Músicas, escreva o nome, adicione, envie o arquivo, escolha se é grátis, liberada ao juntar pontos ou comprada, e salve.

## Como conferir

Em Jogos > Cenários, a prévia mostra o cenário passando com uma peça de cada, no computador e no celular. O quadro “Experimente”, em Jogos > Corrida e fases, também já usa os arquivos trocados antes de salvar. Se algo ficar torto, remova o arquivo: o original volta.
