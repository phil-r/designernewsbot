import { settlePosts } from '../settle-posts';
import { DribbbleShot, dribbbleTop } from '../apis/dribbble';
import {
  messageDelivery,
  sendMessage,
  sendPhoto,
  sendVideo,
} from '../apis/telegram';
import cache from '../cache';
import { development, TELEGRAM_CHANNEL } from '../helpers';
import db from '../persistence';
import { encode } from '../shortener';

export const MINIMUM_DRIBBBLE_LIKES = 250;

export async function addDribbbleShot(shot: DribbbleShot, ignoreLimit = false) {
  console.log('adding', shot.id);

  const cacheKey = `d/${shot.id}`;
  if (cache.get(cacheKey)) return;
  if (!ignoreLimit && shot.likes < MINIMUM_DRIBBBLE_LIKES) return;

  const shortId = encode(shot.id);

  const exisitngShot = await db.dribbbleShot.findUnique({
    where: { id: shot.id },
  });
  if (exisitngShot) {
    cache.set(cacheKey, shot.url);
    return;
  }
  const shortUrl = `${
    development ? 'http://localhost:8080' : 'https://dsgnr.news'
  }/d/${shortId}`;

  const buttons = [
    {
      text: 'Open shot',
      url: shot.url,
    },
  ];

  let message = `<b>${shot.title}</b> (Score: ${shot.likes}+) #dribbble\n\n`;
  message += `<b>Link:</b> ${shortUrl}\n`;

  console.log('sending', shot.id);

  const imageUrl = shot.img;
  const markup = { inline_keyboard: [buttons] };
  const result = shot.video
    ? await sendVideo(TELEGRAM_CHANNEL, shot.video, message, markup)
    : imageUrl
      ? await sendPhoto(TELEGRAM_CHANNEL, imageUrl, message, markup)
      : await sendMessage(TELEGRAM_CHANNEL, message, markup);

  console.log('Telegram response:', result);

  const delivery = messageDelivery(result);
  if (delivery === 'declined' || delivery === 'unknown') return delivery;
  await db.dribbbleShot.create({
    data: {
      id: shot.id,
      title: shot.title,
      url: shot.url,
      score: shot.likes,
      shortUrl,
      message,
      telegramMessageId: delivery,
      imageUrl,
    },
  });
  cache.set(cacheKey, shot.url);
}

export async function dribbbleCron() {
  const shots = await dribbbleTop();
  if (!shots?.top) return;
  const shotsList = shots.top;
  console.log(
    'checking shots:',
    shotsList.map((shot) => shot.id)
  );
  const unknownDelivery = await settlePosts(
    shotsList.map((shot) => addDribbbleShot(shot))
  );
  return { items: shotsList, unknownDelivery };
}

export async function getDribbleShotUrl(id: number): Promise<string | null> {
  const cacheKey = `d/${id}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;

  const shot = await db.dribbbleShot.findUnique({ where: { id } });
  if (shot) {
    cache.set(cacheKey, shot.url);
    return shot.url;
  }
  return null;
}
