# Chances dos cards do FortCards

Como a API escolhe o card de cada pacotinho. O código está em `src/src/modules/fortcards/fortcards.draw.ts`, e vale igual para o bot e para o site.

## Quais cards entram

| Pacotinho | O que gasta | Cards que podem sair |
|---|---|---|
| Loja (`/card`) | 1 cupom | Liberados, de origem Loja de Itens |
| Passe (`/estrela`) | 1 estrela | Liberados, de origem Passe de Batalha |

- O pacotinho traz um card. O painel pode dar mais para quem assina o Clubinho, em quantidade fixa ou sorteada entre um mínimo e um máximo (**Coleção de Cards > Cards por pacotinho**). Cada card é sorteado com as mesmas chances.
- Um card com público definido só sai para quem está nesse público.
- Uma skin do Clube liberada para todos, ou para um grupo de pessoas criado no painel, também entra no pacotinho da Loja para essas pessoas.
- Um card que a pessoa já tem pode sair de novo. Não há garantia de card novo nem de raridade depois de muitas tentativas: cada pacotinho é independente.

## Os dois modos

O modo é escolhido em **Coleção de Cards > Chances**, na área do FortCards no painel, e vale a partir do próximo pacotinho.

### Totalmente aleatório (padrão)

Todo card do pacotinho tem a mesma chance: `1 ÷ quantidade de cards`. É como o FortCards sempre funcionou.

A raridade não é sorteada, então a chance de cada uma depende de quantos cards ela tem:

```text
chance da raridade = cards da raridade ÷ cards do pacotinho
```

Com 100 cards, dos quais 40 épicos e 5 lendários, um épico sai em 40% das vezes e um lendário em 5%. Os números mudam sozinhos quando entram ou saem cards.

### Por raridade e série

São dois sorteios: primeiro a raridade ou a série, pela chance definida no painel, e depois um card qualquer dela, todos com a mesma chance.

```text
chance da raridade = chance dela ÷ soma das chances das raridades que têm cards no pacotinho
chance de um card  = chance da raridade ÷ cards dessa raridade
```

- As chances não precisam somar 100: o que conta é a proporção entre elas.
- Uma raridade sem cards no pacotinho não gasta a vez. A parte dela se divide entre as outras.
- Chance zero tira a raridade dos pacotinhos. O painel recusa uma configuração em que algum pacotinho ficaria sem nenhum card possível.
- Um card de série (Marvel, Ícones, DC...) conta pela série, não pela raridade.
- Um card com raridade própria, definida no painel, conta por ela.

Valores sugeridos, que aparecem ao ligar o modo pela primeira vez:

| Raridade | Chance |
|---|---|
| Comum | 25% |
| Incomum | 28% |
| Raro | 22% |
| Épico | 12% |
| Lendário | 5% |
| Cada uma das 10 séries | 0,8% |

## O que não segue estas chances

- **Skins do Clube** (`/clube`): saem primeiro as que a pessoa ainda não tem, com a mesma chance entre elas.
- **Loja, trocas, evolução e entregas do painel**: o card é escolhido, não sorteado.

## Onde as chances aparecem

- **Painel**, na aba Chances: a chance real de cada raridade em cada pacotinho.
- **Site**, em `/como-jogar#chances`: os mesmos números, abertos a todos. Consideram quem não assina o Clubinho nem está em grupos especiais.

As regras ficam em `bot_engine.tb_bot.config_data->'draw'`. Um valor ausente ou inválido volta ao padrão, e o pacotinho não para.
