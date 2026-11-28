import type { GalleryItem, readGallery } from './gallery';
import { webUrl } from './gallery-image';

const entities: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (char) => entities[char]);

function renderPost(item: GalleryItem, lead: boolean): string {
  const link = webUrl(item.url);
  if (!link || typeof item.title !== 'string') return '';
  const image = webUrl(item.imageUrl);
  const src = image?.protocol === 'https:' ? image.href : null;
  const loading = lead
    ? 'loading="eager" fetchpriority="high"'
    : 'loading="lazy"';
  const preview = src
    ? `<img alt="" ${loading} decoding="async" src="${escapeHtml(src)}">`
    : '';
  return `<li><a class="post-link" href="${escapeHtml(link.href)}">
  <div class="frame">${preview}
    <span class="media-note"${src ? ' hidden' : ''}>Preview unavailable</span>
  </div>
  <div class="caption">
    <h3 dir="auto">${escapeHtml(item.title.trim() || 'Untitled')}</h3>
    <p class="source">${item.source === 'behance' ? 'Behance' : 'Dribbble'}</p>
  </div>
</a></li>`;
}

export function renderGallery(
  template: string,
  page: ReturnType<typeof readGallery> | null
): string {
  let posts = '';
  for (const item of page?.items ?? []) posts += renderPost(item, posts === '');

  const status = !page
    ? 'Couldn’t load the gallery. Try again or follow the posts on Telegram.'
    : page.nextCursor
      ? ''
      : posts
        ? 'You’ve reached the oldest post in this gallery.'
        : 'No project previews to show yet.';
  const slots: Record<string, string> = {
    posts,
    status,
    cursor: escapeHtml(page?.nextCursor ?? ''),
    button: page ? 'Load more' : 'Try again',
    retryAttr: page ? '' : ' data-retry',
  };
  // One pass: post text must not be interpreted as template syntax.
  return template.replace(
    /{{(posts|status|cursor|button|retryAttr)}}/g,
    (_, slot: string) => slots[slot]
  );
}
