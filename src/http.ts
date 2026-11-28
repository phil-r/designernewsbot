import { getBehanceProjectUrl } from './services/behance';
import { getDNStoryCommentsUrl, getDNStoryUrl } from './services/dn';
import { getDribbleShotUrl } from './services/dribbble';
import { decode } from './shortener';
import { getDatabase } from './persistence';
import { decodeGalleryCursor, readGallery } from './gallery';
import { renderGallery } from './gallery-html';

const unavailable = '<h1>Service Unavailable</h1><p>Try again later</p>';

function text(body: string, status = 200, headers?: Record<string, string>) {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', ...headers },
  });
}

function cacheableResponse(
  request: Request,
  bytes: Uint8Array<ArrayBuffer>,
  contentType: string,
  modified?: string
) {
  const size = bytes.byteLength;
  const etag = `"${Bun.hash(bytes).toString(16)}"`;
  const headers = new Headers({
    'Content-Type': contentType,
    'Cache-Control': 'public, max-age=0',
    'Accept-Ranges': 'bytes',
    ETag: etag,
  });
  if (modified) headers.set('Last-Modified', modified);
  const isFresh = (date: string | null) =>
    !!(modified && date && Date.parse(date) >= Date.parse(modified));
  const noneMatch = request.headers.get('if-none-match');
  if (
    noneMatch !== null
      ? noneMatch
          .split(',')
          .some((tag) => ['*', etag].includes(tag.trim().replace(/^W\//, '')))
      : isFresh(request.headers.get('if-modified-since'))
  ) {
    return new Response(null, { status: 304, headers });
  }

  // Multi-range/malformed requests are intentionally served in full.
  const range = request.headers.get('range');
  const ifRange = request.headers.get('if-range');
  const useRange = !ifRange || ifRange === etag || isFresh(ifRange);
  const match = useRange && range?.match(/^bytes=(\d*)-(\d*)$/);
  if (match && (match[1] || match[2])) {
    const start = match[1]
      ? Number(match[1])
      : Math.max(0, size - Number(match[2]));
    const end =
      match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
    if (start >= size || end < start || (!match[1] && Number(match[2]) === 0)) {
      headers.set('Content-Range', `bytes */${size}`);
      return new Response(null, { status: 416, headers });
    }
    headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
    headers.set('Content-Length', String(end - start + 1));
    return new Response(bytes.slice(start, end + 1), { status: 206, headers });
  }
  headers.set('Content-Length', String(size));
  return new Response(bytes, { headers });
}

async function robotsResponse(request: Request) {
  const file = Bun.file(new URL('../static/robots.txt', import.meta.url));
  if (!(await file.exists())) return text('Not Found', 404);
  const bytes = new Uint8Array(await file.arrayBuffer());
  return cacheableResponse(
    request,
    bytes,
    'text/plain; charset=utf-8',
    new Date(file.lastModified).toUTCString()
  );
}

async function galleryPageResponse(request: Request) {
  const file = Bun.file(new URL('../static/index.html', import.meta.url));
  if (!(await file.exists())) return text('Not Found', 404);
  const template = await file.text();
  let page;
  try {
    page = readGallery(getDatabase(), null);
  } catch (error) {
    logRequestFailure(error, 'gallery-page');
    return text(renderGallery(template, null), 503, {
      'Cache-Control': 'no-store',
    });
  }
  // The template mtime says nothing about SQLite contents. Validate only
  // against the complete rendered representation, including the cursor.
  const body = new TextEncoder().encode(renderGallery(template, page));
  return cacheableResponse(request, body, 'text/html; charset=utf-8');
}

function galleryResponse(url: URL): Response {
  const badCursor = () =>
    Response.json({ error: 'Invalid gallery query' }, { status: 400 });
  if (url.search.length > 512) return badCursor();
  const params = url.searchParams;
  if ([...params.keys()].some((key) => key !== 'cursor')) return badCursor();
  const [value, extra] = params.getAll('cursor');
  if (extra !== undefined) return badCursor();
  const cursor = value === undefined ? null : decodeGalleryCursor(value);
  if (value !== undefined && !cursor) return badCursor();
  const headers = { 'Cache-Control': 'no-store' };
  const page = readGallery(getDatabase(), cursor);
  return Response.json(page, { headers });
}

type RouteType =
  | 'other'
  | 'static'
  | 'gallery-page'
  | 'gallery'
  | 'short-story'
  | 'short-comments'
  | 'short-behance'
  | 'short-dribbble';

async function route(
  request: Request,
  diagnostic: { routeType: RouteType }
): Promise<Response> {
  // CONNECT uses an authority target, not an application URL. Keep /status's
  // existing support for arbitrary methods when filtering other requests below.
  if (request.method === 'CONNECT') return text('Not Found', 404);
  const requestUrl = request.url;
  let url: URL;
  try {
    url = new URL(requestUrl);
  } catch (error) {
    if (error instanceof TypeError) return text('Malformed request', 400);
    throw error;
  }
  const path = url.pathname;
  if (/^\/status\/?$/i.test(path)) return text('ok');
  if (!['GET', 'HEAD'].includes(request.method)) return text('Not Found', 404);
  if (path === '/api/gallery') {
    diagnostic.routeType = 'gallery';
    return galleryResponse(url);
  }
  if (path === '/' || path === '/index.html') {
    diagnostic.routeType = 'gallery-page';
    return galleryPageResponse(request);
  }
  if (path === '/robots.txt') {
    diagnostic.routeType = 'static';
    return robotsResponse(request);
  }
  if (/^\/yo\/?$/i.test(path)) return text('yo');
  const match = path.match(/^\/([sbcd])\/([^/]+)\/?$/i);
  if (!match) return text('Not Found', 404);
  let shortId: string;
  try {
    shortId = decodeURIComponent(match[2]);
  } catch {
    return text('Malformed request', 400);
  }
  const id = decode(shortId);
  if (!Number.isInteger(id) || id > 2147483647)
    return text('Malformed request', 400);
  const prefix = match[1].toLowerCase();
  switch (prefix) {
    case 's':
      diagnostic.routeType = 'short-story';
      break;
    case 'c':
      diagnostic.routeType = 'short-comments';
      break;
    case 'b':
      diagnostic.routeType = 'short-behance';
      break;
    default:
      diagnostic.routeType = 'short-dribbble';
  }
  const target =
    prefix === 'c'
      ? getDNStoryCommentsUrl(id)
      : await (
          prefix === 's'
            ? getDNStoryUrl
            : prefix === 'b'
              ? getBehanceProjectUrl
              : getDribbleShotUrl
        )(id);
  if (!target) return text(unavailable, 503, { 'Retry-After': '5' });
  // Encode only for HTTP transport (as the old redirect did), not with URL(),
  // which would normalize stored paths. Keep existing escapes and IPv6 brackets.
  const location = encodeURI(target)
    .replace(/%25([0-9a-f]{2})/gi, '%$1')
    .replace(/%5B/gi, '[')
    .replace(/%5D/gi, ']');
  return new Response(null, { status: 302, headers: { Location: location } });
}

function logRequestFailure(error: unknown, routeType: RouteType) {
  // Never read error names/messages: they and URLs can contain secrets.
  let category = 'unknown';
  if (error instanceof TypeError) category = 'type_error';
  else if (error instanceof RangeError) category = 'range_error';
  else if (error instanceof URIError) category = 'uri_error';
  else if (error instanceof Error) category = 'error';
  console.error('HTTP request failed', {
    timestamp: new Date().toISOString(),
    category,
    routeType,
  });
}

export async function handleRequest(request: Request): Promise<Response> {
  let response: Response;
  const diagnostic: { routeType: RouteType } = { routeType: 'other' };
  try {
    response = await route(request, diagnostic);
  } catch (error) {
    logRequestFailure(error, diagnostic.routeType);
    response =
      diagnostic.routeType === 'gallery'
        ? Response.json({ error: 'Gallery unavailable' }, { status: 500 })
        : text('Internal Server Error', 500);
  }
  return request.method === 'HEAD'
    ? new Response(null, { status: response.status, headers: response.headers })
    : response;
}
