import { expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { GALLERY_PAGE_SIZE } from '../src/gallery';
import { renderGallery } from '../src/gallery-html';
import { fixture, row } from './fixtures/database';

const index = new URL('../static/index.html', import.meta.url);

test('gallery markup omits invalid links and uses the fallback for an invalid preview', async () => {
  const item = {
    title: '  ',
    source: 'behance' as const,
    url: 'http://offline.invalid/work',
    imageUrl: 'http://offline.invalid/preview',
  };
  const html = renderGallery(await Bun.file(index).text(), {
    items: [
      { ...item, title: 'Skipped', url: 'javascript:void(0)' },
      { ...item, title: 'Skipped', url: 'https://username@offline.invalid' },
      item,
    ],
    nextCursor: null,
  });
  const wall = html.match(/<ol[^>]*>([\s\S]*?)<\/ol>/)![1];
  expect(wall).not.toContain('Skipped');
  expect(wall).toContain('href="http://offline.invalid/work"');
  expect(wall).toContain('<h3 dir="auto">Untitled</h3>');
  expect(wall).toContain('<span class="media-note">Preview unavailable</span>');
  expect(wall).not.toContain('<img');
});

test('gallery HTML renders SQLite page one, resumes with its API cursor, and revalidates changing data', () => {
  const f = fixture();
  try {
    const child = Bun.spawnSync(
      [
        process.execPath,
        '--no-env-file',
        '--preload',
        resolve(import.meta.dir, 'fixtures/block-network.ts'),
        '-e',
        String.raw`
          import assert from 'node:assert/strict';
          const { handleRequest } = await import(${JSON.stringify(resolve(import.meta.dir, '../src/http.ts'))});
          const { getDatabase } = await import(${JSON.stringify(resolve(import.meta.dir, '../src/persistence.ts'))});
          const { createRepositories } = await import(${JSON.stringify(resolve(import.meta.dir, '../src/db.ts'))});
          const request = (path = '/', init) => handleRequest(new Request('https://offline.invalid' + path, init));
          const empty = await request();
          assert.equal(empty.status, 200);
          const emptyTag = empty.headers.get('etag');
          const emptyHtml = await empty.text();
          assert.match(emptyHtml, /data-next-cursor=""><\/ol>/);
          assert.match(emptyHtml, /No project previews to show yet\./);
          assert.match(emptyHtml, /type="button" hidden>Load more<\/button>/);

          const db = getDatabase();
          const { behanceProject } = createRepositories(() => db);
          const size = ${GALLERY_PAGE_SIZE};
          for (let id = 1; id <= size + 1; id++) {
            behanceProject.create({ data: {
              ...${JSON.stringify(row())}, id,
              shortUrl: 'https://offline.invalid/b/' + id,
              createdAt: new Date(1700000000000 + id),
              telegramMessageId: id,
              title: id > size ? ' <Title> & "quote" \'apostrophe\' $& {{status}} ' : 'Post ' + id,
              url: "https://offline.invalid/a'b?size=1&view=2",
              imageUrl: 'https://offline.invalid/preview.jpg?size=1&view=2',
            }});
          }
          const first = await request('/', { headers: { 'If-None-Match': emptyTag } });
          assert.equal(first.status, 200);
          assert.match(first.headers.get('content-type'), /^text\/html/);
          assert.equal(first.headers.get('cache-control'), 'public, max-age=0');
          assert.equal(first.headers.get('last-modified'), null);
          const etag = first.headers.get('etag');
          assert.ok(etag && etag !== emptyTag);
          const html = await first.text();
          const [, cursor, wall] = html.match(/data-next-cursor="([A-Za-z0-9_-]+)">([\s\S]*?)<\/ol>/);
          assert.equal(wall.match(/<li>/g).length, size);
          assert.equal(wall.match(/loading="eager" fetchpriority="high"/g).length, 1);
          assert.equal(wall.match(/loading="lazy"/g).length, size - 1);
          assert.match(wall, /^<li>[\s\S]*?<img alt="" loading="eager"/);
          assert.ok(wall.includes('&lt;Title&gt; &amp; &quot;quote&quot; &#39;apostrophe&#39; $&amp; {{status}}'));
          assert.ok(wall.includes('href="https://offline.invalid/a&#39;b?size=1&amp;view=2"'));
          assert.ok(wall.includes('src="https://offline.invalid/preview.jpg?size=1&amp;view=2"'));
          assert.match(html, /type="button" hidden>Load more<\/button>/);
          assert.deepEqual(await (await request('/api/gallery?cursor=' + cursor)).json(), {
            items: [{ title: 'Post 1', url: "https://offline.invalid/a'b?size=1&view=2", imageUrl: 'https://offline.invalid/preview.jpg?size=1&view=2', source: 'behance' }],
            nextCursor: null,
          });
          assert.equal(await (await request('/index.html')).text(), html);
          const head = await request('/index.html', { method: 'HEAD' });
          assert.equal(head.headers.get('etag'), etag);
          assert.equal(head.headers.get('content-length'), first.headers.get('content-length'));
          assert.equal(await head.text(), '');
          const notModified = await request('/index.html', { headers: { 'If-None-Match': 'W/' + etag } });
          assert.equal(notModified.status, 304);
          assert.equal(await notModified.text(), '');
          const date = 'Thu, 01 Jan 2099 00:00:00 GMT';
          assert.equal((await request('/', { headers: { 'If-Modified-Since': date } })).status, 200);
          assert.equal((await request('/', { headers: { Range: 'bytes=0-9', 'If-Range': date } })).status, 200);

          // Changing only the continuation (the same 24 posts are visible) also invalidates the HTML.
          db.exec('DELETE FROM BehanceProject WHERE id = 1');
          const exhausted = await request('/', { headers: { 'If-None-Match': etag } });
          assert.equal(exhausted.status, 200);
          const exhaustedHtml = await exhausted.text();
          assert.ok(exhaustedHtml.includes('data-next-cursor="">' + wall));
          assert.match(exhaustedHtml, /You’ve reached the oldest post in this gallery\./);
          assert.match(exhaustedHtml, /type="button" hidden>Load more<\/button>/);

          db.exec('DROP INDEX BehanceProject_gallery_idx');
          const log = console.error;
          let diagnostic;
          console.error = (_, detail) => { diagnostic = detail; };
          try {
            const broken = await request('/', { headers: { 'If-None-Match': etag } });
            assert.equal(broken.status, 503);
            assert.equal(broken.headers.get('cache-control'), 'no-store');
            assert.equal(broken.headers.get('etag'), null);
            const fallback = await broken.text();
            assert.match(fallback, /Couldn’t load the gallery\./);
            assert.match(fallback, /type="button" hidden data-retry>Try again<\/button>/);
            assert.equal(diagnostic.routeType, 'gallery-page');
          } finally { console.error = log; }
        `,
      ],
      {
        cwd: f.directory,
        env: {
          PATH: process.env.PATH ?? '',
          DATABASE_URL: 'file:' + f.filename,
          NODE_ENV: 'development',
        },
        timeout: 5000,
      }
    );
    expect(child.stderr.toString()).toBe('');
    expect(child.exitCode).toBe(0);
  } finally {
    f.cleanup();
  }
});
