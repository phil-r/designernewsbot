import './environment';
import {
  getDatabase,
  closeDatabase,
  hasRecentChannelPost,
} from './persistence';
import * as behance from './services/behance';
import * as dribbble from './services/dribbble';

const FALLBACK_RATIO = 0.5;

export default async function cron() {
  try {
    const db = getDatabase(); // Validate before any feed lookup or Telegram delivery.
    const shots = await dribbble.dribbbleCron();
    const projects = await behance.behanceCron();
    if (
      shots?.unknownDelivery ||
      projects?.unknownDelivery ||
      hasRecentChannelPost(db)
    )
      return;

    const candidates = [
      ...(shots?.items ?? []).map((shot) => ({
        ratio: shot.likes / dribbble.MINIMUM_DRIBBBLE_LIKES,
        postedUrl: () => dribbble.getDribbleShotUrl(shot.id),
        send: () => dribbble.addDribbbleShot(shot, true),
      })),
      ...(projects?.items ?? []).map((project) => ({
        ratio:
          project.stats.appreciations / behance.MINIMUM_BEHANCE_APPRECIATIONS,
        postedUrl: () => behance.getBehanceProjectUrl(project.id),
        send: () =>
          behance.addBehanceProject(
            project,
            false,
            behance.MINIMUM_BEHANCE_APPRECIATIONS * FALLBACK_RATIO
          ),
      })),
    ];
    // Above-cutoff candidates already went through the normal posting pass.
    for (const candidate of candidates
      .filter(({ ratio }) => ratio >= FALLBACK_RATIO && ratio < 1)
      .sort((a, b) => b.ratio - a.ratio)) {
      if ((await candidate.postedUrl()) !== null) continue;
      // A failed or ambiguous delivery must not trigger a second fallback.
      await candidate.send();
      return;
    }
  } finally {
    closeDatabase();
  }
}

if (require.main === module) {
  cron().catch(() => {
    console.error('posting job failed');
    process.exitCode = 1;
  });
}
