import { settlePosts } from '../settle-posts';
import { projects, BehanceProject } from '../apis/behance';
import { messageDelivery, sendMessage, sendPhoto } from '../apis/telegram';
import cache from '../cache';
import { development, TELEGRAM_CHANNEL } from '../helpers';
import db from '../persistence';
import { encode } from '../shortener';

export const MINIMUM_BEHANCE_APPRECIATIONS = 1500;

export async function addBehanceProject(
  project: BehanceProject,
  ignoreLimit = false,
  minimumAppreciations = MINIMUM_BEHANCE_APPRECIATIONS
) {
  console.log('adding', project.id);

  const cacheKey = `b/${project.id}`;
  if (cache.get(cacheKey)) return;
  if (!ignoreLimit && project.stats.appreciations < minimumAppreciations)
    return;

  const shortId = encode(project.id);

  const exisitngproject = await db.behanceProject.findUnique({
    where: { id: project.id },
  });
  if (exisitngproject) {
    cache.set(cacheKey, project.url);
    return;
  }
  const shortUrl = `${
    development ? 'http://localhost:8080' : 'https://dsgnr.news'
  }/b/${shortId}`;

  const buttons = [
    {
      text: 'Open project',
      url: project.url,
    },
  ];

  // TODO: add timeago

  const score = `(Score: ${project.stats.appreciations}+) `;
  let message = `<b>${project.name}</b> ${
    ignoreLimit ? '' : score
  }#Behance\n\n`;
  message += `<b>Link:</b> ${shortUrl}\n`;

  console.log('sending', project.id);

  const imageUrl = project.covers?.original;
  const markup = { inline_keyboard: [buttons] };
  const result = imageUrl
    ? await sendPhoto(TELEGRAM_CHANNEL, imageUrl, message, markup)
    : await sendMessage(TELEGRAM_CHANNEL, message, markup);

  console.log('Telegram response:', result);

  const delivery = messageDelivery(result);
  if (delivery === 'declined' || delivery === 'unknown') return delivery;
  await db.behanceProject.create({
    data: {
      id: project.id,
      title: project.name,
      url: project.url,
      score: project.stats.appreciations,
      shortUrl,
      message,
      telegramMessageId: delivery,
      imageUrl,
    },
  });
  cache.set(cacheKey, project.url);
}

export async function behanceCron() {
  const behanceProjects = await projects();
  if (!behanceProjects?.projects) return;
  const projectsList = behanceProjects.projects;
  console.log(
    'checking projects:',
    projectsList.map((project) => project.id)
  );
  const unknownDelivery = await settlePosts(
    projectsList.map((project) => addBehanceProject(project))
  );
  return { items: projectsList, unknownDelivery };
}

export async function getBehanceProjectUrl(id: number): Promise<string | null> {
  const cacheKey = `b/${id}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;

  const project = await db.behanceProject.findUnique({ where: { id } });
  if (project) {
    cache.set(cacheKey, project.url);
    return project.url;
  }
  return null;
}
