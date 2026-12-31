import { AwardsVote } from './awards/awards.vote';
import { GamesMenu } from './games/games.menu';
import { ElementalAdmin } from './elementals/elemental.admin';
import { ElementalCatalog } from './elementals/elemental.catalog';
import { ElementalCovers } from './elementals/elemental.covers';
import { ElementalImages } from './elementals/elemental.images';
import { ElementalService } from './elementals/elemental.service';
import { ElementalSocial } from './elementals/elemental.social';
import { FortmeAdmin } from './fortme.admin';
import { FortmeJobs } from './fortme.jobs';
import { FortmeRankings } from './fortme.rankings';
import { FortmeService } from './fortme.service';
import { ComboService } from './skins/combo.service';
import { SkinService } from './skins/skin.service';
import { X1Service } from './x1/x1.service';

export const FORTME_PROVIDERS = [
  FortmeService, FortmeJobs, FortmeRankings, FortmeAdmin, ElementalCatalog, ElementalImages, ElementalService, ElementalSocial, ElementalCovers, ElementalAdmin,
  SkinService, ComboService, X1Service, AwardsVote, GamesMenu,
];
