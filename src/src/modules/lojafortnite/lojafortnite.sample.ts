import { lojafortniteCatalog } from './lojafortnite.catalog';
import { ITEM_TEMPLATE, itemPayload, PREDICTION_TEMPLATE, predictionPayload, shopPayload } from './lojafortnite.render';
import { predictionService } from './prediction.service';
import { shopMirror } from './shop.mirror';
import { dateOf, dayOf, Offer } from './shop.offers';

const offer = (name: string, type: Offer['type'], typeName: string, price: number, colors: string[], regularPrice: number | null = null): Offer => ({
  key: name, name, type, typeName, price, regularPrice, section: 'Destaques', inAt: '2026-12-29T00:00:00Z', outAt: '2027-01-01T23:59:59Z', imageUrl: null, colors, gameIds: [name], revision: 1 });

/** Dados da prévia do Fabric: os de verdade quando já existem, senão uma amostra. */
export async function lojafortniteSample(baseCode: string): Promise<object> {
  const shop = await shopMirror.current();
  if (baseCode === PREDICTION_TEMPLATE) {
    const [prediction] = await predictionService.list({ includeSimulated: true });
    return predictionPayload(prediction ?? { shopDate: '2026-12-29', isSimulated: true, hitsNight: null, hitsWeek: null,
      items: ['Rubi', 'Hulk', 'Sam', 'Peixoto', 'Banana'].map((name, id) => ({ id, name, imageUrl: null, daysAway: 30 + id * 12, returnedOn: null })) });
  }
  if (baseCode === ITEM_TEMPLATE) {
    const main = shop?.offers.find(({ type }) => type === 'outfit');
    const item = main && await lojafortniteCatalog.byGameId(main.gameIds[0]);
    if (item) return itemPayload(item, { offer: main, price: main.price, record: await lojafortniteCatalog.record(item.id), shopDate: shop!.shopDate });
    return itemPayload({ id: 1, gameId: 'amostra', name: 'Hulk', type: 'outfit', typeName: 'Traje', rarityCode: 'epic', seriesCode: 'MarvelSeries', setName: 'Hulk', imageUrl: null, description: null, chapter: 4, season: '1' },
      { offer: null, price: null, record: { stays: [[dayOf('2026-07-01'), dayOf('2026-07-08')]] }, shopDate: dateOf(dayOf(new Date())) });
  }
  return shopPayload(shop ? { shopDate: shop.shopDate, offers: shop.offers.filter(({ type }) => type !== 'track') } : {
    shopDate: '2026-12-29', offers: [offer('Pacotão Hulk', 'bundle', 'Pacote', 1800, ['#0f7a4d', '#033a20'], 2600), offer('Hulk', 'outfit', 'Traje', 1500, ['#2f9e44', '#0b3d1a']),
      offer('Rubi', 'outfit', 'Traje', 1200, ['#c92a2a', '#4a0d0d']), offer('Demolidora', 'pickaxe', 'Picareta', 800, ['#5f3dc4', '#21123f'])] }).payload;
}
