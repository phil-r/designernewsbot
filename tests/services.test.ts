import './setup';
import { beforeEach, describe, expect, test } from 'bun:test';
import { db, outbound, resetDoubles, trace } from './setup';
import cache from '../src/cache';
const { getDNStoryUrl } = await import('../src/services/dn');
const { addBehanceProject, getBehanceProjectUrl } =
  await import('../src/services/behance');
const { addDribbbleShot, getDribbleShotUrl } =
  await import('../src/services/dribbble');
import { project, shot } from './fixtures/feeds';

beforeEach(() => {
  resetDoubles();
  cache.clear();
});
const cases = [
  {
    name: 'Behance',
    add: addBehanceProject,
    item: project,
    below: { ...project, stats: { ...project.stats, appreciations: 1499 } },
    table: db.behanceProject,
    lookup: getBehanceProjectUrl,
    method: 'sendPhoto',
    text: '<b>Synthetic project</b> (Score: 1500+) #Behance\n\n<b>Link:</b> http://localhost:8080/b/L\n',
    markup: [[{ text: 'Open project', url: project.url }]],
  },
  {
    name: 'Dribbble',
    add: addDribbbleShot,
    item: shot,
    below: { ...shot, likes: 249 },
    table: db.dribbbleShot,
    lookup: getDribbleShotUrl,
    method: 'sendPhoto',
    text: '<b>Synthetic shot</b> (Score: 250+) #dribbble\n\n<b>Link:</b> http://localhost:8080/d/L\n',
    markup: [[{ text: 'Open shot', url: shot.url }]],
  },
];
for (const c of cases)
  describe(c.name, () => {
    // The callable union intentionally accepts the per-service synthetic input here.
    const add = c.add as (item: any, ignoreLimit?: boolean) => Promise<void>;
    test('below threshold does not look up, send or insert', async () => {
      await add(c.below);
      expect(c.table.findUnique).not.toHaveBeenCalled();
      expect(outbound.posts).toEqual([]);
      expect(c.table.create).not.toHaveBeenCalled();
    });
    test('existing IDs send nothing and warm the cache', async () => {
      c.table.findUnique.mockResolvedValue({ url: c.item.url });
      await add(c.item);
      await add(c.item);
      expect(c.table.findUnique).toHaveBeenCalledTimes(1);
      expect(outbound.posts).toEqual([]);
      expect(c.table.create).not.toHaveBeenCalled();
    });
    test('threshold payload, buttons and send-before-persist; cache suppresses duplicates', async () => {
      await add(c.item);
      expect(trace[0]).toBe('send');
      expect(trace[1]).toStartWith('insert:');
      expect(outbound.posts).toHaveLength(1);
      const { url, data, options } = outbound.posts[0];
      expect(url).toEndWith('/' + c.method);
      expect(data).toEqual({
        chat_id: '@designer_news_st',
        parse_mode: 'HTML',
        disable_notification: true,
        reply_markup: { inline_keyboard: c.markup },
        caption: c.text,
        photo: c.name === 'Behance' ? project.covers.original : shot.img,
      });
      expect(options.signal).toBeInstanceOf(AbortSignal);
      expect(options.signal.aborted).toBe(false);
      expect(c.table.create.mock.calls[0][0].data).toMatchObject({
        id: 42,
        message: c.text,
        telegramMessageId: 123,
        imageUrl: c.name === 'Behance' ? project.covers.original : shot.img,
      });
      await add(c.item);
      expect(outbound.posts).toHaveLength(1);
    });
    test('failed send inserts nothing and remains retryable', async () => {
      outbound.result = { ok: false };
      await add(c.item);
      outbound.result = null;
      await add(c.item);
      expect(c.table.create).not.toHaveBeenCalled();
      expect(outbound.posts).toHaveLength(2);
    });
    test('database failure after delivery remains visible and does not warm cache', async () => {
      c.table.create.mockRejectedValue(new Error('synthetic write failure'));
      await expect(add(c.item)).rejects.toThrow('synthetic write failure');
      await expect(add(c.item)).rejects.toThrow('synthetic write failure');
      expect(outbound.posts).toHaveLength(2);
    });
    test('cold lookup returns stored URL, caches hits, and does not cache misses', async () => {
      expect(await c.lookup(42)).toBeNull();
      c.table.findUnique.mockResolvedValue({
        url: 'https://example.invalid/stored',
      });
      expect(await c.lookup(42)).toBe('https://example.invalid/stored');
      expect(await c.lookup(42)).toBe('https://example.invalid/stored');
      expect(c.table.findUnique).toHaveBeenCalledTimes(2);
      expect(outbound.posts).toEqual([]);
    });
    test('explicit ignoreLimit bypasses threshold', async () => {
      await add(c.below, true);
      expect(outbound.posts).toHaveLength(1);
    });
  });

test('legacy DN lookup returns stored URLs, caches hits, and does not cache misses', async () => {
  expect(await getDNStoryUrl(42)).toBeNull();
  db.designerNewsStory.findUnique.mockResolvedValue({
    url: 'https://example.invalid/stored',
  });
  expect(await getDNStoryUrl(42)).toBe('https://example.invalid/stored');
  expect(await getDNStoryUrl(42)).toBe('https://example.invalid/stored');
  expect(db.designerNewsStory.findUnique).toHaveBeenCalledTimes(2);
  expect(trace).toEqual([]);
});
test('Dribbble video uses sendVideo with the unchanged caption and timeout', async () => {
  await addDribbbleShot({
    ...shot,
    video: 'https://example.invalid/video.mp4',
  });
  expect(outbound.posts[0].url).toEndWith('/sendVideo');
  expect(outbound.posts[0].data.video).toBe(
    'https://example.invalid/video.mp4'
  );
  expect(outbound.posts[0].data.caption).toBe(cases[1].text);
  expect(outbound.posts[0].options.signal).toBeInstanceOf(AbortSignal);
  expect(db.dribbbleShot.create.mock.calls[0][0].data.imageUrl).toBe(shot.img);
});

test('a Dribbble video without a still preview still posts and persists', async () => {
  await addDribbbleShot({
    ...shot,
    img: undefined,
    video: 'https://example.invalid/video.mp4',
  });
  expect(outbound.posts[0].url).toEndWith('/sendVideo');
  expect(db.dribbbleShot.create.mock.calls[0][0].data).toMatchObject({
    imageUrl: undefined,
    telegramMessageId: 123,
  });
});

test('missing static media posts the existing caption as a link message', async () => {
  await addBehanceProject({ ...project, covers: undefined });
  await addDribbbleShot({ ...shot, img: undefined });
  for (const [i, { url, data }] of outbound.posts.entries()) {
    expect(url).toEndWith('/sendMessage');
    expect(data.text).toBe(cases[i].text);
    expect(data.reply_markup).toEqual({ inline_keyboard: cases[i].markup });
    expect(cases[i].table.create.mock.calls[0][0].data).toMatchObject({
      imageUrl: undefined,
      telegramMessageId: 123,
    });
  }
  expect(outbound.posts).toHaveLength(2);
});

test('upstream timeout/failure returns no work without writing or sending', async () => {
  outbound.getError = new Error('synthetic timeout');
  const { default: cron } = await import('../src/cron');
  await cron();
  expect(trace).toEqual(['feed:dribbble', 'feed:behance']);
  expect(outbound.posts).toEqual([]);
  for (const table of Object.values(db))
    expect(table.create).not.toHaveBeenCalled();
});

test('transport failure is swallowed by legacy Telegram client, inserts nothing', async () => {
  outbound.postError = new Error('synthetic Telegram timeout');
  await addDribbbleShot(shot);
  expect(db.dribbbleShot.create).not.toHaveBeenCalled();
  expect(outbound.posts).toHaveLength(1);
});

test.each([false, true])(
  'lost Dribbble response suppresses fallback (normal Behance item: %s)',
  async (withProject) => {
    outbound.feeds = {
      top: [shot, { ...shot, id: 43, likes: 249 }],
      projects: withProject ? [project] : [],
    };
    outbound.postError = new Error('synthetic response lost after send');
    const { default: cron } = await import('../src/cron');
    await cron();
    expect(trace).toEqual([
      'feed:dribbble',
      'send',
      'feed:behance',
      ...(withProject ? ['send'] : []),
    ]);
  }
);

test.each([undefined, null, '0', false, -1, 1.5])(
  'invalid Behance message ID (%s) leaves no row and suppresses fallback',
  async (id) => {
    outbound.feeds = { top: [{ ...shot, likes: 249 }], projects: [project] };
    outbound.result = { ok: true, result: { message_id: id } };
    const { default: cron } = await import('../src/cron');
    await cron();
    expect(trace).toEqual(['feed:dribbble', 'feed:behance', 'send']);
  }
);
