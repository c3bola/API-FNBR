/**
 * O catálogo não diz de que evento é uma skin. O que existe é o conjunto, o nome e o código interno dela, que costumam denunciar a
 * época do lançamento. Estas regras fazem a primeira classificação; o painel corrige, e a correção de uma pessoa sempre vale mais.
 */
export interface EventRule {
  /** Código do grupo, o mesmo semeado na migração `024`. */
  code: string;
  /** Conjuntos que são do evento por inteiro. O código do conjunto não muda com o idioma. */
  sets: string[];
  /** Procurado no nome da skin e no do conjunto, sem acentos e em minúsculas. */
  text?: RegExp;
  /** Procurado no código interno da skin. */
  id?: RegExp;
  /** Conjuntos em que as buscas acima enganam. */
  except?: string[];
}

const list = (codes: string) => codes.split(/\s+/).filter(Boolean);

export const EVENT_RULES: EventRule[] = [
  {
    code: 'natal',
    sets: list(`TacticalSanta IceStories Krampus Nutcracker Gingerbread ColdScares ScaryTime TopPole ComfyDirection CookieArmy FairyTrawl RainyDays CoolBreak SantaPirate
      ColdCompete ColderCompete CatPeople SquishShield MarginTwitch FurPropeller SilentFluff BigSnow FunPriority NumberChill FreezingFist LateShadow MildEyes RedCarpenter TreeHam
      HumanMelt SkiDress SnowDudes IceMaiden`),
    text: /\bnatal(in[ao]s?)?\b|\bnoel\b|\bfestiv[ao]s?\b|festival invernal|gengibre|quebra-nozes|krampus|azevinho/,
    id: /Holiday|Festive|Gingerbread|Nutcracker|Krampus|UglySweater|SweaterWeather|Reindeer|SnowFairy|Snowman/, except: ['PartyShell', 'SquishGroup'],
  },
  {
    code: 'inverno',
    sets: list(`WinterSki IceKing FrozenLegends IceMaiden SnowNinja Snowboard RaptorArcticCamo AlwaysFrozen NewSnow SnowDudes FrozenForward FrozenTraitor ColdStory DeathCenter ColdMetal
      SkiDress FrozenRounds TopPole HairyFreeze FusciaBrass SoftOutline ColdWoods`),
    text: /\binvern\w*|\bneve\b|\bdas neves\b|\bnevad[ao]s?\b|\bgeada\b|\bgelid[ao]s?\b|\bcongel\w*|\bglacial\b|\bartic[ao]\b|\balpin[ao]\b|permafrost|snowboard/,
    id: /Winter(?!Ghoul)|Snow(?!Knight|Globe)|IceQueen/, except: ['BrightSound', 'CatPolka', 'ShawlTime'],
  },
  {
    code: 'halloween',
    sets: list(`Pumpkin Vampire Witch ScaryBall FrighteningOddity SpookyOath GraveDestroy MorningSalon PumpkinGang CooksDream MoonBark StampArtist ContraryPlace DroppedModel GnarlBear
      EdgyDefunct CuttingCrew FareDebut ChaseMonster TinLake GripHate KittyMonster LectureRange BallLose MedalOwner MudChum DarkSnooping TastyFire SwordScare SoftFear GourdArmor
      HistoryCreature LeanIdea AffectionateMetal HitMarking FreeMagic SuperCursed DarkChips FuzzyPumpkin TalkDog DesperateRoar TiredKnife EvilSocket DustyTower ChannelFrogs`),
    text: /halloween|\babobor\w*|\bassombr\w*|\bvampir[aeio]\w*|\bzumbi|\bmumia\b|lobisomem|\bcaveir\w*|\besquele\w*|mortos-vivos|juizo final|juizo supremo|empalhado/,
    id: /Halloween|Pumpkin|Zombie|Scarecrow|Vampire(?!Hunter)|Werewolf|Palespooky|SpookyNeon|FlowerSkeleton/,
    except: ['SpillSell', 'SoftOutline', 'ScaryTime', 'SpecialFlight', 'GolfFormat', 'MannerVisual', 'GearSoap', 'PastelPatrol'],
  },
  {
    code: 'pascoa',
    sets: list('PastelPatrol Cocoa ChickenAce RabbitStrength FancyHare EvilBunny FortuneClaw FluffyOvals EquinoxMaximum GolfFormat Bani DrunkBird DoubleChase GlowingFur'),
    text: /\bpascoa\b|\bcoelh\w+/, except: ['GracefulBadger'],
  },
  {
    code: 'primavera',
    sets: list('BuddingMorale PlantVoid GlassRange SnakeFlower HundredPlants FallProtect PlatoCarnation CablePilot FrightenSink'),
    text: /\bprimaver\w*|\bflores\b|\bfloral\b|\bpetala|\bcerejeira/, id: /(Bunny|Warrior)Spring/,
  },
  {
    code: 'verao',
    sets: list(`Tropical Lifeguard Bandolier DevilIsland VacationFable SecretHeat JobHeat WarmExoticHeat HeatHitter OceanSee PepperEnemy ClumpedSand FishBed BeachAngel LoveSun StartHeat
      WaterSpy TikiBoard ValidBiscuit RiverFall BurstAccident`),
    text: /\bverao\b|\bpraian?[ao]?s?\b|\bsurfista\b|\btropica\w*/, id: /Summer|_Beach/, except: ['NativeMultiply'],
  },
  {
    code: 'namorados',
    sets: list(`RoyaleHearts WildHearts GroupAgony BeYours HeartLaw AgonyMatch NotLove QueenLove LoveSight HeartClench SpecialFlight StampCurtain SoulSibling LoveSun`),
    text: /\bcupido\b|\bnamora\w*|\bcoracoes\b|\bdo amor\b/, id: /Cupid|Valentine|CuddleTeam/,
  },
  { code: 'sao-patricio', sets: ['GreenClover', 'QuadGreens'], text: /\btrevo\b/, id: /Lucky(Rider|Hero|Agent)/ },
  { code: 'ano-novo-lunar', sets: ['OldRestart', 'OldFreebie', 'GlowingFur'], text: /\bano novo\b/, id: /DragonMask/ },
  { code: 'futebol', sets: ['Soccer', 'ScaryBall', 'SphereKickGroup', 'TellEm'], text: /\bfutebol\b|\bdos gols\b|\bgoleador\b/ },
  { code: 'fncs', sets: ['FNCS', 'TopTier'], text: /\bfncs\b/, id: /FNCS/ },
];

export interface Classified { gameId: string; name: string; setCode: string | null; setName: string | null }

const plain = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** Os eventos a que uma skin parece pertencer. Pode ser mais de um: o Natal também é inverno. */
export function eventsOf({ gameId, name, setCode, setName }: Classified): string[] {
  const texts = [plain(name), plain(setName ?? '')];
  return EVENT_RULES.filter(({ sets, text, id, except }) => {
    if (setCode && sets.includes(setCode)) return true;
    if (setCode && except?.includes(setCode)) return false;
    return texts.some((value) => text?.test(value)) || Boolean(id?.test(gameId));
  }).map((rule) => rule.code);
}
