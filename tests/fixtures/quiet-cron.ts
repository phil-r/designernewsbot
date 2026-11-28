import assert from 'node:assert/strict';
import cron from '../../src/cron';
import cache from '../../src/cache';
import { closeDatabase, getDatabase } from '../../src/db';
import { readGallery } from '../../src/gallery';
import { project, shot } from './feeds';
import { setFetchFixture } from './network-policy';

const withLikes = (likes: number, id = 43) => ({ ...shot, likes, id });
const withAppreciations = (appreciations: number) => ({
  ...project,
  stats: { ...project.stats, appreciations },
});

// Record feed requests and Telegram message headings in the order they occur.
let messageId = 99;
async function runCron({
  shots = [],
  projects = [],
  telegramOk = true,
  scheduled = false,
}: {
  shots?: (typeof shot)[];
  projects?: (typeof project)[];
  telegramOk?: boolean;
  scheduled?: boolean;
}) {
  const trace: string[] = [];
  setFetchFixture((url, init) => {
    if (url.origin === 'https://dribbble-top.dsgnr.news') {
      trace.push('dribbble');
      return Promise.resolve(Response.json({ top: shots }));
    }
    if (url.origin === 'https://www.behance.net') {
      trace.push('behance');
      return Promise.resolve(Response.json({ projects }));
    }
    assert.equal(url.origin, 'https://api.telegram.org');
    assert.equal(init?.method, 'POST');
    assert(typeof init?.body === 'string');
    const data = JSON.parse(init.body);
    trace.push((data.caption ?? data.text).split('\n')[0]);
    return Promise.resolve(
      Response.json({
        ok: telegramOk,
        result: { message_id: scheduled ? 0 : messageId++ },
      })
    );
  });
  await cron();
  return trace;
}

const feeds = ['dribbble', 'behance'];

async function checkFallbackRanking() {
  assert.deepEqual(
    await runCron({
      shots: [withLikes(124)],
      projects: [withAppreciations(749)],
    }),
    feeds
  );

  // Skip persisted shot 42, prefer 220/250 to 1250/1500, and stop on decline.
  assert.deepEqual(
    await runCron({
      shots: [withLikes(249, 42), withLikes(220)],
      projects: [withAppreciations(1250)],
      telegramOk: false,
    }),
    [...feeds, '<b>Synthetic shot</b> (Score: 220+) #dribbble']
  );
  const count = getDatabase()
    .query<{ n: number }, []>('SELECT COUNT(*) AS n FROM DribbbleShot')
    .get();
  assert.equal(count?.n, 1);
  closeDatabase();
}

async function checkChannelHistory() {
  assert.deepEqual(await runCron({ shots: [withLikes(125)] }), [
    ...feeds,
    '<b>Synthetic shot</b> (Score: 125+) #dribbble',
  ]);
  cache.clear();
  // Even after reopening SQLite, the shot suppresses a fallback on the other feed.
  const behanceFeed = { projects: [withAppreciations(750)] };
  assert.deepEqual(await runCron(behanceFeed), feeds);
  getDatabase().exec('UPDATE DribbbleShot SET createdAt = 0');
  closeDatabase();
  assert.deepEqual(await runCron(behanceFeed), [
    ...feeds,
    '<b>Synthetic project</b> (Score: 750+) #Behance',
  ]);
}

async function checkNormalDelivery() {
  getDatabase().exec('UPDATE BehanceProject SET createdAt = 0');
  closeDatabase();
  // Neither an old duplicate nor an explicit normal decline blocks fallback.
  const normalPost = '<b>Synthetic shot</b> (Score: 250+) #dribbble';
  assert.deepEqual(
    await runCron({
      shots: [withLikes(250, 42), withLikes(250, 44), withLikes(249, 45)],
      telegramOk: false,
    }),
    [
      'dribbble',
      normalPost,
      'behance',
      '<b>Synthetic shot</b> (Score: 249+) #dribbble',
    ]
  );
  assert.deepEqual(
    await runCron({ shots: [withLikes(250, 44), withLikes(249, 45)] }),
    ['dribbble', normalPost, 'behance']
  );
}

async function checkScheduledVideo() {
  getDatabase().exec(
    'UPDATE DribbbleShot SET createdAt = 0; UPDATE BehanceProject SET createdAt = 0'
  );
  closeDatabase();
  const video = {
    ...withLikes(250, 46),
    video: 'https://example.invalid/video.mp4',
    url: 'https://example.invalid/scheduled',
  };
  const feed = {
    shots: [video, { ...withLikes(249, 47), url: video.url }],
    scheduled: true,
  };
  assert.deepEqual(await runCron(feed), [
    'dribbble',
    '<b>Synthetic shot</b> (Score: 250+) #dribbble',
    'behance',
  ]);
  cache.clear();
  assert.deepEqual(await runCron(feed), feeds);
  getDatabase().exec('UPDATE DribbbleShot SET createdAt = 0 WHERE id = 46');
  closeDatabase();
  cache.clear();
  assert.deepEqual(await runCron(feed), [
    ...feeds,
    '<b>Synthetic shot</b> (Score: 249+) #dribbble',
  ]);
  const db = getDatabase();
  assert.deepEqual(
    db
      .query('SELECT telegramMessageId FROM DribbbleShot WHERE id IN (46,47)')
      .all(),
    [{ telegramMessageId: null }, { telegramMessageId: null }]
  );
  assert(!readGallery(db, null).items.some((item) => item.url === video.url));
  closeDatabase();
}

await checkFallbackRanking();
await checkChannelHistory();
await checkNormalDelivery();
await checkScheduledVideo();
