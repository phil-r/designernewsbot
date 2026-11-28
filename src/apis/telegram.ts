const BASE_URL = 'https://api.telegram.org/bot';
const TOKEN = process.env.TELEGRAM_BOT_TOKEN;

async function call(method: string, data: any, timeout = 10000): Promise<any> {
  try {
    const result = await fetch(`${BASE_URL}${TOKEN}/${method}`, {
      method: 'POST',
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(timeout),
      headers: {
        'Content-Type': 'application/json',
      },
    });
    if (result.status === 200) return await result.json();
    if (!result.ok) {
      const body = (await result.json()) as { ok?: unknown } | null;
      console.error('Telegram request failed');
      if (body?.ok === false) return { ok: false };
    }
  } catch (error) {
    console.error('Telegram request failed');
  }
  return null;
}

// Telegram can accept a scheduled single message before assigning its final ID.
export function messageDelivery(
  response: any
): number | 'scheduled' | 'declined' | 'unknown' {
  if (response?.ok === false) return 'declined';
  const id = response?.result?.message_id;
  if (response?.ok === true && id === 0) return 'scheduled';
  return response?.ok === true && Number.isSafeInteger(id) && id > 0
    ? id
    : 'unknown';
}

export async function sendMessage(
  chatId: string,
  text: string,
  replyMarkup: any = undefined,
  parseMode = 'HTML',
  disableNotification = true
): Promise<any> {
  const message = {
    chat_id: chatId,
    text: text,
    parse_mode: parseMode,
    disable_notification: disableNotification,
    reply_markup: replyMarkup,
  };

  return call('sendMessage', message);
}

export async function sendPhoto(
  chatId: string,
  photo: any,
  text = '',
  replyMarkup: any = undefined,
  parseMode = 'HTML',
  disableNotification = true
): Promise<any> {
  const message = {
    chat_id: chatId,
    photo,
    caption: text,
    parse_mode: parseMode,
    disable_notification: disableNotification,
    reply_markup: replyMarkup,
  };

  return call('sendPhoto', message, 30000);
}

export async function sendVideo(
  chatId: string,
  video: any,
  text = '',
  replyMarkup: any = undefined,
  parseMode = 'HTML',
  disableNotification = true
): Promise<any> {
  const message = {
    chat_id: chatId,
    video,
    caption: text,
    parse_mode: parseMode,
    disable_notification: disableNotification,
    reply_markup: replyMarkup,
  };

  return call('sendVideo', message, 30000);
}

export async function sendMediaGroup(
  chatId: string,
  photos: any[],
  text = '',
  replyMarkup: any = undefined,
  parseMode = 'HTML',
  disableNotification = true
): Promise<any> {
  const media = photos.map((photo) => ({
    type: 'photo',
    media: photo,
    caption: text,
    parse_mode: parseMode,
  }));
  const message = {
    chat_id: chatId,
    media,
    disable_notification: disableNotification,
    reply_markup: replyMarkup,
  };

  return call('sendMediaGroup', message, 30000);
}
